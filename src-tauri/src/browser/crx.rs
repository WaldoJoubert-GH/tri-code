//! Extensions from the Chrome Web Store and Edge Add-ons. Their "Add" button makes a browser download
//! and install a `.crx`, which WebView2 won't do, so downloads.rs stops that download, the user is
//! asked, and the package is fetched and unpacked here.
//!
//! A CRX3 file is `Cr24`, a version, a header (protobuf: keys, signatures, the signed id) and a zip.
//! An extension's id is a hash of its key, so a package whose key gives the id asked for, and whose
//! signature that key made, is the extension's own, however it was fetched (Edge's is over http).

use std::io::{Cursor, Read};
use std::path::Path;
use std::time::Duration;

use base64::Engine;
use sha2::{Digest, Sha256};
use tauri::Url;

/// The largest package fetched, and the most it may unpack to.
const MAX_CRX: u64 = 200 * 1024 * 1024;
const MAX_FILES: u64 = 600 * 1024 * 1024;

/// The store a page is in, as `fetch` takes it.
pub fn store_of(page: &str) -> Option<&'static str> {
    let url = Url::parse(page).ok().filter(|u| u.scheme() == "https")?;
    match url.host_str()? {
        "chromewebstore.google.com" => Some("chrome"),
        "chrome.google.com" if url.path().starts_with("/webstore") => Some("chrome"),
        "microsoftedge.microsoft.com" if url.path().starts_with("/addons") => Some("edge"),
        _ => None,
    }
}

/// Extension ids are 32 letters from a to p.
pub fn valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| (b'a'..=b'p').contains(&b))
}

/// The extension id in a package's address or, failing that, in its store page's.
pub fn id_in(download: &str, page: &str) -> Option<String> {
    // The query of a store's download address is encoded once more (`x=id%3D…%26uc`).
    let find = |url: &str| {
        let url = url.replace("%3D", "=").replace("%3d", "=").replace("%26", "&").to_ascii_lowercase();
        url.split(|c: char| !c.is_ascii_alphanumeric()).find(|p| valid_id(p)).map(str::to_string)
    };
    find(download).or_else(|| find(page))
}

/// Downloads an extension's package from its store. `browser` is the browser's version: a store
/// answers with nothing when the extension needs a newer one.
pub fn fetch(store: &str, id: &str, browser: &str) -> Result<Vec<u8>, String> {
    if !valid_id(id) {
        return Err(format!("not an extension id: {id}"));
    }
    let url = match store {
        "chrome" => format!("https://clients2.google.com/service/update2/crx?response=redirect&prodversion={browser}&acceptformat=crx3&x=id%3D{id}%26uc"),
        "edge" => format!("https://edge.microsoft.com/extensionwebstorebase/v1/crx?response=redirect&prodversion={browser}&x=id%3D{id}%26installsource%3Dondemand%26uc"),
        _ => return Err(format!("unknown store {store}")),
    };
    let config = ureq::config::Config::builder().timeout_global(Some(Duration::from_secs(180))).build();
    let res = ureq::Agent::new_with_config(config).get(&url).call().map_err(|e| format!("the store didn't send it: {e}"))?;
    if res.status().as_u16() == 204 {
        return Err("the store has no version of it for this browser".into());
    }
    res.into_body().with_config().limit(MAX_CRX).read_to_vec().map_err(|e| format!("the download stopped: {e}"))
}

/// Protobuf's length-delimited fields, the only kind a CRX header has.
fn fields(mut b: &[u8]) -> Option<Vec<(u64, &[u8])>> {
    fn varint(b: &mut &[u8]) -> Option<u64> {
        let mut n = 0u64;
        for shift in (0..64).step_by(7) {
            let (first, rest) = b.split_first()?;
            *b = rest;
            n |= u64::from(first & 0x7f) << shift;
            if first & 0x80 == 0 {
                return Some(n);
            }
        }
        None
    }
    let mut out = Vec::new();
    while !b.is_empty() {
        let tag = varint(&mut b)?;
        if tag & 7 != 2 {
            return None;
        }
        let len = usize::try_from(varint(&mut b)?).ok()?;
        let value = b.get(..len)?;
        b = &b[len..];
        out.push((tag >> 3, value));
    }
    Some(out)
}

fn field<'a>(all: &[(u64, &'a [u8])], n: u64) -> Option<&'a [u8]> {
    all.iter().find(|(k, _)| *k == n).map(|(_, v)| *v)
}

/// One DER element: its tag, what is in it, and what follows it.
fn der(b: &[u8]) -> Option<(u8, &[u8], &[u8])> {
    let (tag, first) = (*b.first()?, *b.get(1)?);
    let (len, at) = if first < 0x80 {
        (usize::from(first), 2)
    } else {
        let n = usize::from(first & 0x7f);
        if n == 0 || n > 4 {
            return None;
        }
        (b.get(2..2 + n)?.iter().fold(0usize, |a, x| (a << 8) | usize::from(*x)), 2 + n)
    };
    let end = at.checked_add(len)?;
    Some((tag, b.get(at..end)?, &b[end..]))
}

/// The RSA key inside a SubjectPublicKeyInfo, which is what `ring` takes.
fn rsa_key(spki: &[u8]) -> Option<&[u8]> {
    let (0x30, inner, _) = der(spki)? else { return None };
    let (0x30, _, rest) = der(inner)? else { return None };
    let (0x03, bits, _) = der(rest)? else { return None };
    bits.strip_prefix(&[0])
}

/// Checks that a package is the extension `id`, and returns its key and its zip.
fn verified<'a>(crx: &'a [u8], id: &str) -> Result<(&'a [u8], &'a [u8]), String> {
    let bad = || "the store sent something that isn't an extension".to_string();
    let word = |at: usize| crx.get(at..at + 4).and_then(|b| b.try_into().ok()).map(u32::from_le_bytes);
    if crx.get(..4) != Some(b"Cr24") || word(4) != Some(3) {
        return Err(bad());
    }
    let end = usize::try_from(word(8).ok_or_else(bad)?).ok().and_then(|n| n.checked_add(12)).ok_or_else(bad)?;
    let header = fields(crx.get(12..end).ok_or_else(bad)?).ok_or_else(bad)?;
    let zip = &crx[end..];
    let signed = field(&header, 10000).ok_or_else(bad)?;
    let mut message = b"CRX3 SignedData\0".to_vec();
    message.extend(u32::try_from(signed.len()).map_err(|_| bad())?.to_le_bytes());
    message.extend(signed);
    message.extend(zip);
    // Field 2 is a proof with an RSA key; the store signs with keys of its own beside the extension's.
    for (_, proof) in header.iter().filter(|(n, _)| *n == 2) {
        let proof = fields(proof).ok_or_else(bad)?;
        let (Some(key), Some(signature)) = (field(&proof, 1), field(&proof, 2)) else { continue };
        let made: String = Sha256::digest(key)[..16].iter().flat_map(|b| [b >> 4, b & 15]).map(|n| char::from(b'a' + n)).collect();
        if made != id {
            continue;
        }
        // Old extensions still have 1024-bit keys.
        let rsa = ring::signature::UnparsedPublicKey::new(&ring::signature::RSA_PKCS1_1024_8192_SHA256_FOR_LEGACY_USE_ONLY, rsa_key(key).ok_or_else(bad)?);
        return match rsa.verify(&message, signature) {
            Ok(()) => Ok((key, zip)),
            Err(_) => Err("its signature is wrong, so it may have been changed on the way".into()),
        };
    }
    Err("the store sent a different extension".into())
}

/// Unpacks a package that is the extension `id` into the empty folder `to`. Its key goes in the
/// manifest, so it keeps the id it has in the store.
pub fn unpack(crx: &[u8], id: &str, to: &Path) -> Result<(), String> {
    let (key, zip) = verified(crx, id)?;
    let mut zip = zip::ZipArchive::new(Cursor::new(zip)).map_err(|e| format!("couldn't unpack it: {e}"))?;
    let mut left = MAX_FILES;
    for i in 0..zip.len() {
        let mut file = zip.by_index(i).map_err(|e| format!("couldn't unpack it: {e}"))?;
        let Some(name) = file.enclosed_name() else { return Err("it has a file that would land outside its folder".into()) };
        // The store's own hashes: Chromium keeps that name for itself.
        if file.is_dir() || name.starts_with("_metadata") {
            continue;
        }
        let path = to.join(&name);
        let mut write = || -> std::io::Result<u64> {
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::io::copy(&mut (&mut file).take(left + 1), &mut std::fs::File::create(&path)?)
        };
        let n = write().map_err(|e| format!("{}: {e}", name.display()))?;
        left = left.checked_sub(n).ok_or("it is too large")?;
    }
    let path = to.join("manifest.json");
    let mut manifest = super::extensions::json_file(&path)?;
    manifest.as_object_mut().ok_or("its manifest.json isn't an object")?.insert("key".into(), base64::engine::general_purpose::STANDARD.encode(key).into());
    std::fs::write(&path, manifest.to_string()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "ddkjiahejlhfcafbddmgiahcphecmpfh";

    #[test]
    fn only_the_stores_own_pages_count() {
        assert_eq!(store_of("https://chromewebstore.google.com/detail/x/abc"), Some("chrome"));
        assert_eq!(store_of("https://microsoftedge.microsoft.com/addons/detail/x/abc"), Some("edge"));
        assert_eq!(store_of("https://chromewebstore.google.com.evil.test/detail/x"), None);
        assert_eq!(store_of("http://chromewebstore.google.com/detail/x"), None);
    }

    #[test]
    fn the_id_comes_from_the_download_or_the_page() {
        let page = format!("https://chromewebstore.google.com/detail/ublock-origin-lite/{ID}?hl=en");
        assert_eq!(id_in("https://x.test/files/cf98f19b", &page).as_deref(), Some(ID));
        assert_eq!(id_in(&format!("https://clients2.google.com/service/update2/crx?x=id%3D{ID}%26uc"), "").as_deref(), Some(ID));
        assert_eq!(id_in("https://x.test/DDKJIAHEJLHFCAFBDDMGIAHCPHECMPFH_1_0.crx", "").as_deref(), Some(ID));
        assert_eq!(id_in("https://x.test/a.crx", "https://x.test/"), None);
    }

    #[test]
    fn rubbish_is_refused() {
        assert!(verified(b"", ID).is_err());
        assert!(verified(b"PK\x03\x04", ID).is_err());
        assert!(verified(b"Cr24\x03\0\0\0\xff\xff\xff\xff", ID).is_err());
    }

    /// With real packages: `TRICODE_CRX=<id>=<file>;…`, then `cargo test -- --ignored crx`.
    #[test]
    #[ignore = "needs downloaded packages"]
    fn real_packages_verify_and_unpack() {
        for (n, one) in std::env::var("TRICODE_CRX").unwrap().split(';').enumerate() {
            let (id, file) = one.split_once('=').unwrap();
            let mut crx = std::fs::read(file).unwrap();
            let to = std::env::temp_dir().join(format!("tricode-crx-{n}-{}", std::process::id()));
            unpack(&crx, id, &to).unwrap();
            assert!(super::super::extensions::json_file(&to.join("manifest.json")).unwrap()["key"].is_string());
            assert!(!to.join("_metadata").exists());
            std::fs::remove_dir_all(&to).unwrap();
            assert!(verified(&crx, &"a".repeat(32)).unwrap_err().contains("different"));
            let last = crx.len() - 1;
            crx[last] ^= 1;
            assert!(verified(&crx, id).unwrap_err().contains("signature"));
        }
    }

    /// The live stores: `cargo test -- --ignored stores`.
    #[test]
    #[ignore = "uses the network"]
    fn both_stores_send_a_package() {
        for (store, id) in [("chrome", ID), ("edge", "cimighlppcgcoapaliogpjjdehbnofhn")] {
            verified(&fetch(store, id, "140.0.0.0").unwrap(), id).unwrap();
        }
    }
}
