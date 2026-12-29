//! Extensions in browser windows: unpacked Chromium extensions, per Browser Profile. WebView2 only.
//! The app's own webviews never have them: they use another data folder (`super::ui_data`).
//!
//! An installed extension is copied to `<profile dir>/tricode-extensions/<folder>`, so it outlives
//! the folder it was picked from and goes when the profile is erased. `index.json` beside the copies
//! says what is installed; WebView2 keeps extensions in the profile itself, and `load` puts back any
//! it has dropped. WebView2 has no extension toolbar either: the frontend draws one, and a popup is a
//! webview of its own over the page (extpopup.js).

use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager};

use super::profile_dir;

const DIR: &str = "tricode-extensions";
const INDEX: &str = "index.json";
/// Popup webviews' labels start with this; each popup has a number of its own.
#[cfg_attr(not(windows), allow(dead_code))]
pub const POPUP: &str = "extension-popup-";

/// What `index.json` keeps of an extension.
#[derive(Clone, Serialize, Deserialize)]
struct Entry {
    /// Chromium's id, from the extension's key or its folder's path.
    id: String,
    name: String,
    version: String,
    folder: String,
    enabled: bool,
    /// Its icon is in the toolbar, not only in the menu.
    pinned: bool,
}

/// An extension as the toolbar shows it.
#[derive(Clone, Serialize)]
pub struct Extension {
    id: String,
    name: String,
    version: String,
    enabled: bool,
    pinned: bool,
    /// It has a popup to open.
    popup: bool,
    /// Its options page's address.
    options: Option<String>,
    /// A data URL.
    icon: Option<String>,
}

/// One change to a profile's extensions at a time: pages open, and buttons are clicked, together.
static BUSY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn root(app: &AppHandle, profile: &str) -> Result<PathBuf, String> {
    let dir = match profile_dir(app, profile)? {
        Some(dir) => dir,
        // The default profile's data is Tauri's default folder.
        None => app.path().app_local_data_dir().map_err(|e| e.to_string())?,
    };
    Ok(dir.join(DIR))
}

fn read_index(root: &Path) -> Result<Vec<Entry>, String> {
    match std::fs::read(root.join(INDEX)) {
        Ok(b) => serde_json::from_slice(&b).map_err(|e| format!("{INDEX}: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(format!("{INDEX}: {e}")),
    }
}

/// Written beside and renamed over, so a crash never leaves half an index.
fn write_index(root: &Path, list: &[Entry]) -> Result<(), String> {
    let tmp = root.join("index.json.tmp");
    let json = serde_json::to_vec_pretty(list).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, json).and_then(|()| std::fs::rename(&tmp, root.join(INDEX))).map_err(|e| format!("{INDEX}: {e}"))
}

pub(super) fn json_file(path: &Path) -> Result<Value, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|e| format!("{}: {e}", path.display()))
}

/// The folder with the manifest: the one picked, or the only one in it (an unzipped release often
/// has one more level).
fn find_manifest(picked: &Path) -> Result<PathBuf, String> {
    if picked.join("manifest.json").is_file() {
        return Ok(picked.to_path_buf());
    }
    let inside = std::fs::read_dir(picked).map_err(|e| e.to_string())?;
    let mut with = inside.flatten().map(|e| e.path()).filter(|p| p.join("manifest.json").is_file());
    match (with.next(), with.next()) {
        (Some(one), None) => Ok(one),
        _ => Err("no manifest.json in that folder: pick the unpacked extension's own folder".into()),
    }
}

/// The manifest's name, with a `__MSG_key__` looked up in its default language.
fn name_of(dir: &Path, manifest: &Value) -> String {
    let raw = manifest["name"].as_str().unwrap_or("Extension");
    let Some(key) = raw.strip_prefix("__MSG_").and_then(|r| r.strip_suffix("__")) else { return raw.to_string() };
    let locale = manifest["default_locale"].as_str().unwrap_or("en");
    within(dir, &format!("_locales/{locale}/messages.json"))
        .and_then(|p| json_file(&p).ok())
        .and_then(|m| m.as_object()?.iter().find(|(k, _)| k.eq_ignore_ascii_case(key))?.1["message"].as_str().map(str::to_string))
        .unwrap_or_else(|| key.to_string())
}

/// A folder name for an extension: its name in lower case, letters and digits only.
fn slug(name: &str) -> String {
    let s: String = name.chars().map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' }).collect();
    let s = s.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-");
    let s: String = s.chars().take(48).collect();
    if s.is_empty() { "extension".into() } else { s }
}

/// A path from a manifest, only when it stays inside the extension's folder.
fn within(dir: &Path, path: &str) -> Option<PathBuf> {
    let rel = Path::new(path.trim_start_matches('/'));
    rel.components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir)).then(|| dir.join(rel))
}

fn action(manifest: &Value) -> &Value {
    ["action", "browser_action", "page_action"].iter().map(|k| &manifest[*k]).find(|v| v.is_object()).unwrap_or(&Value::Null)
}

fn popup_of(manifest: &Value) -> Option<&str> {
    action(manifest)["default_popup"].as_str().filter(|p| !p.is_empty())
}

fn options_of(manifest: &Value) -> Option<&str> {
    manifest["options_ui"]["page"].as_str().or_else(|| manifest["options_page"].as_str()).filter(|p| !p.is_empty())
}

/// The icon nearest 32 px (sharp at the toolbar's 16 on a scaled screen), as a data URL.
fn icon_of(dir: &Path, manifest: &Value) -> Option<String> {
    use base64::Engine;
    let near = |v: &Value| match v {
        Value::String(s) => Some(s.clone()),
        Value::Object(m) => m
            .iter()
            .filter_map(|(k, v)| Some(((k.parse::<i64>().ok()? - 32).abs(), v.as_str()?)))
            .min_by_key(|(d, _)| *d)
            .map(|(_, p)| p.to_string()),
        _ => None,
    };
    let path = within(dir, &near(&action(manifest)["default_icon"]).or_else(|| near(&manifest["icons"]))?)?;
    let mime = match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "svg" => "image/svg+xml",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        _ => return None,
    };
    let bytes = std::fs::read(path).ok().filter(|b| b.len() <= 512 * 1024)?;
    Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

fn shown(root: &Path, e: &Entry) -> Extension {
    let dir = root.join(&e.folder);
    let manifest = json_file(&dir.join("manifest.json")).unwrap_or(Value::Null);
    Extension {
        id: e.id.clone(),
        name: e.name.clone(),
        version: e.version.clone(),
        enabled: e.enabled,
        pinned: e.pinned,
        popup: popup_of(&manifest).is_some(),
        options: options_of(&manifest).map(|p| format!("chrome-extension://{}/{}", e.id, p.trim_start_matches('/'))),
        icon: icon_of(&dir, &manifest),
    }
}

fn list(root: &Path) -> Result<Vec<Extension>, String> {
    Ok(read_index(root)?.iter().map(|e| shown(root, e)).collect())
}

/// Copies a folder's files; links are left out, since they could lead anywhere.
#[cfg_attr(not(windows), allow(dead_code))]
fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let dest = to.join(entry.file_name());
        if kind.is_dir() {
            copy_dir(&entry.path(), &dest)?;
        } else if kind.is_file() {
            std::fs::copy(entry.path(), dest)?;
        }
    }
    Ok(())
}

/// A profile's extensions, from the index: no page has to be open.
#[tauri::command]
pub async fn extension_list(app: AppHandle, profile: String) -> Result<Vec<Extension>, String> {
    list(&root(&app, &profile)?)
}

/// Shows an extension's icon in the toolbar, or only in the menu.
#[tauri::command]
pub async fn extension_pin(app: AppHandle, profile: String, id: String, pinned: bool) -> Result<Vec<Extension>, String> {
    let _busy = BUSY.lock().await;
    let root = root(&app, &profile)?;
    let mut all = read_index(&root)?;
    all.iter_mut().find(|e| e.id == id).ok_or("that extension isn't installed")?.pinned = pinned;
    write_index(&root, &all)?;
    list(&root)
}

/// Installs the unpacked extension in a folder, or replaces the one of the same name (an update).
/// `label` is an open page of the profile: WebView2 reaches a profile only through one.
#[tauri::command]
pub async fn extension_install(app: AppHandle, label: String, profile: String, path: String) -> Result<Vec<Extension>, String> {
    install(&app, &label, &profile, find_manifest(Path::new(&path))?).await
}

/// Installs an extension from the Chrome Web Store (`store` "chrome") or Edge Add-ons ("edge").
#[tauri::command]
pub async fn extension_install_store(app: AppHandle, label: String, profile: String, store: String, id: String) -> Result<Vec<Extension>, String> {
    #[cfg(windows)]
    {
        use super::crx;
        if !crx::valid_id(&id) {
            return Err(format!("not an extension id: {id}"));
        }
        let to = root(&app, &profile)?.join(format!(".store-{id}"));
        let browser = tauri::webview_version().map_err(|e| e.to_string())?;
        let dir = to.clone();
        let unpacked = tauri::async_runtime::spawn_blocking(move || {
            let crx = crx::fetch(&store, &id, &browser)?;
            let _ = std::fs::remove_dir_all(&dir); // what a crash left
            std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
            crx::unpack(&crx, &id, &dir)
        })
        .await
        .map_err(|e| e.to_string())
        .and_then(|r| r);
        let done = match unpacked {
            Ok(()) => install(&app, &label, &profile, to.clone()).await,
            Err(e) => Err(e),
        };
        let _ = std::fs::remove_dir_all(&to);
        done
    }
    #[cfg(not(windows))]
    {
        let _ = (app, label, profile, store, id);
        Err("extensions are only on Windows".into())
    }
}

async fn install(app: &AppHandle, label: &str, profile: &str, from: PathBuf) -> Result<Vec<Extension>, String> {
    let root = root(app, profile)?;
    let manifest = json_file(&from.join("manifest.json"))?;
    let name = name_of(&from, &manifest);
    #[cfg(windows)]
    {
        let _busy = BUSY.lock().await;
        let webview = super::find(app, label)?;
        let folder = slug(&name);
        let (dest, staged) = (root.join(&folder), root.join(format!("{folder}.new")));
        let clear = |p: &Path| match std::fs::remove_dir_all(p) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("{}: {e}", p.display())),
            _ => Ok(()),
        };
        clear(&staged)?;
        // All of it copied before the installed one is touched.
        copy_dir(&from, &staged).map_err(|e| format!("couldn't copy the extension: {e}"))?;
        let mut all = read_index(&root)?;
        let old = all.iter().position(|e| e.folder == folder).map(|i| all.remove(i));
        if let Some(old) = &old {
            win::remove(&webview, old.id.clone()).await?;
        }
        clear(&dest)?;
        std::fs::rename(&staged, &dest).map_err(|e| format!("{}: {e}", dest.display()))?;
        match win::add(&webview, &dest).await {
            Ok(id) => all.push(Entry {
                id,
                name,
                version: manifest["version"].as_str().unwrap_or_default().to_string(),
                folder,
                enabled: true,
                pinned: old.is_none_or(|o| o.pinned),
            }),
            Err(e) => {
                // The one it replaced went with its files, so the index mustn't name it either.
                write_index(&root, &all)?;
                let _ = clear(&dest);
                return Err(e);
            }
        }
        write_index(&root, &all)?;
        list(&root)
    }
    #[cfg(not(windows))]
    {
        let _ = (label, root, name);
        Err("extensions are only on Windows".into())
    }
}

/// Turns an extension on or off.
#[tauri::command]
pub async fn extension_enable(app: AppHandle, label: String, profile: String, id: String, on: bool) -> Result<Vec<Extension>, String> {
    let root = root(&app, &profile)?;
    #[cfg(windows)]
    {
        let _busy = BUSY.lock().await;
        let mut all = read_index(&root)?;
        let entry = all.iter_mut().find(|e| e.id == id).ok_or("that extension isn't installed")?;
        win::enable(&super::find(&app, &label)?, id, on).await?;
        entry.enabled = on;
        write_index(&root, &all)?;
        list(&root)
    }
    #[cfg(not(windows))]
    {
        let _ = (label, root, id, on);
        Err("extensions are only on Windows".into())
    }
}

/// Removes an extension, with its settings and its copy.
#[tauri::command]
pub async fn extension_remove(app: AppHandle, label: String, profile: String, id: String) -> Result<Vec<Extension>, String> {
    let root = root(&app, &profile)?;
    #[cfg(windows)]
    {
        let _busy = BUSY.lock().await;
        let mut all = read_index(&root)?;
        let at = all.iter().position(|e| e.id == id).ok_or("that extension isn't installed")?;
        win::remove(&super::find(&app, &label)?, id).await?;
        let gone = all.remove(at);
        write_index(&root, &all)?;
        if let Err(e) = std::fs::remove_dir_all(root.join(&gone.folder)) {
            eprintln!("{}'s files are still there: {e}", gone.name);
        }
        list(&root)
    }
    #[cfg(not(windows))]
    {
        let _ = (label, root, id);
        Err("extensions are only on Windows".into())
    }
}

/// Opens an extension's popup for the page `label`, its right edge at `right` and its top at `top`
/// (logical pixels in the page's window). It closes itself when it loses the keyboard, and says so
/// with an `extension-popup-closed` event.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn extension_popup(app: AppHandle, label: String, profile: String, id: String, right: f64, top: f64, debug_port: Option<u16>) -> Result<(), String> {
    let root = root(&app, &profile)?;
    #[cfg(windows)]
    {
        let entry = read_index(&root)?.into_iter().find(|e| e.id == id).ok_or("that extension isn't installed")?;
        let manifest = json_file(&root.join(&entry.folder).join("manifest.json"))?;
        let popup = popup_of(&manifest).ok_or_else(|| format!("{} has no popup", entry.name))?;
        win::popup(&app, &label, &profile, &entry.id, popup, options_of(&manifest), (right, top), debug_port).await
    }
    #[cfg(not(windows))]
    {
        let _ = (label, root, id, right, top, debug_port);
        Err("extensions are only on Windows".into())
    }
}

/// Closes the popup that is open, if one is.
#[tauri::command]
pub async fn extension_popup_close(app: AppHandle) -> Result<(), String> {
    #[cfg(windows)]
    win::close_popups(&app);
    #[cfg(not(windows))]
    let _ = app;
    Ok(())
}

#[cfg(windows)]
pub use win::load;

#[cfg(windows)]
mod win {
    use std::path::Path;
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
    use std::sync::{Arc, Mutex};

    use serde_json::Value;
    use tauri::webview::NewWindowResponse;
    use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewBuilder, WebviewUrl};
    use tokio::sync::oneshot;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_13, ICoreWebView2BrowserExtension, ICoreWebView2BrowserExtensionList, ICoreWebView2Profile7,
    };
    use webview2_com::{
        BrowserExtensionEnableCompletedHandler, BrowserExtensionRemoveCompletedHandler, DevToolsProtocolEventReceivedEventHandler,
        FocusChangedEventHandler, ProfileAddBrowserExtensionCompletedHandler, ProfileGetBrowserExtensionsCompletedHandler, take_pwstr,
    };
    use windows_core::{HSTRING, Interface, PWSTR};

    use super::super::{OpenPayload, debug, find, is_web, set_bounds};
    use super::{BUSY, POPUP, read_index, root, write_index};

    /// The answer to a WebView2 call, sent once from whichever callback gets it.
    struct Reply<T>(Arc<Mutex<Option<oneshot::Sender<Result<T, String>>>>>);

    impl<T> Clone for Reply<T> {
        fn clone(&self) -> Self {
            Self(self.0.clone())
        }
    }

    impl<T> Reply<T> {
        fn send(&self, r: Result<T, String>) {
            if let Some(tx) = self.0.lock().unwrap_or_else(|e| e.into_inner()).take() {
                let _ = tx.send(r);
            }
        }
    }

    /// Runs `f` with a page's WebView2 profile and waits for its reply.
    async fn on_profile<T: Send + 'static>(
        webview: &Webview,
        f: impl FnOnce(ICoreWebView2Profile7, Reply<T>) -> windows_core::Result<()> + Send + 'static,
    ) -> Result<T, String> {
        let (tx, rx) = oneshot::channel();
        let reply = Reply(Arc::new(Mutex::new(Some(tx))));
        webview
            .with_webview(move |pw| {
                // SAFETY: COM calls on the webview's own controller, on the thread with_webview runs us on.
                let profile = unsafe {
                    pw.controller().CoreWebView2().and_then(|c| c.cast::<ICoreWebView2_13>()).and_then(|c| c.Profile()).and_then(|p| p.cast::<ICoreWebView2Profile7>())
                };
                if let Err(e) = profile.and_then(|p| f(p, reply.clone())) {
                    reply.send(Err(e.message()));
                }
            })
            .map_err(|e| e.to_string())?;
        rx.await.map_err(|_| "the page closed first".to_string())?
    }

    fn id_of(ext: &ICoreWebView2BrowserExtension) -> windows_core::Result<String> {
        let mut id = PWSTR::null();
        unsafe { ext.Id(&mut id)? };
        Ok(take_pwstr(id))
    }

    fn each(list: Option<ICoreWebView2BrowserExtensionList>) -> windows_core::Result<Vec<ICoreWebView2BrowserExtension>> {
        let Some(list) = list else { return Ok(Vec::new()) };
        let mut n = 0u32;
        unsafe { list.Count(&mut n)? };
        (0..n).map(|i| unsafe { list.GetValueAtIndex(i) }).collect()
    }

    async fn ids(webview: &Webview) -> Result<Vec<String>, String> {
        on_profile(webview, |profile, reply| {
            let handler = ProfileGetBrowserExtensionsCompletedHandler::create(Box::new(move |done, list| {
                let ids = done.and_then(|()| each(list)).and_then(|l| l.iter().map(id_of).collect::<windows_core::Result<Vec<_>>>());
                reply.send(ids.map_err(|e| e.message()));
                Ok(())
            }));
            unsafe { profile.GetBrowserExtensions(&handler) }
        })
        .await
    }

    /// Adds the extension in `dir` to the page's profile and returns its id.
    pub async fn add(webview: &Webview, dir: &Path) -> Result<String, String> {
        let path = HSTRING::from(dir);
        on_profile(webview, move |profile, reply| {
            let handler = ProfileAddBrowserExtensionCompletedHandler::create(Box::new(move |done, ext| {
                let id = done.map_err(|e| format!("WebView2 refused it: {}", e.message()));
                reply.send(id.and_then(|()| ext.ok_or_else(|| "WebView2 refused it".to_string())).and_then(|e| id_of(&e).map_err(|e| e.message())));
                Ok(())
            }));
            unsafe { profile.AddBrowserExtension(&path, &handler) }
        })
        .await
    }

    /// Finds an extension and runs `f` on it; `missing` is the reply when WebView2 doesn't have it.
    async fn on_extension(
        webview: &Webview,
        id: String,
        missing: Result<(), String>,
        f: impl FnOnce(&ICoreWebView2BrowserExtension, Reply<()>) -> windows_core::Result<()> + Send + 'static,
    ) -> Result<(), String> {
        on_profile(webview, move |profile, reply| {
            let handler = ProfileGetBrowserExtensionsCompletedHandler::create(Box::new(move |done, list| {
                let found = done.and_then(|()| each(list)).map(|l| l.into_iter().find(|e| id_of(e).is_ok_and(|i| i == id)));
                match found {
                    Ok(Some(ext)) => {
                        if let Err(e) = f(&ext, reply.clone()) {
                            reply.send(Err(e.message()));
                        }
                    }
                    Ok(None) => reply.send(missing),
                    Err(e) => reply.send(Err(e.message())),
                }
                Ok(())
            }));
            unsafe { profile.GetBrowserExtensions(&handler) }
        })
        .await
    }

    pub async fn enable(webview: &Webview, id: String, on: bool) -> Result<(), String> {
        on_extension(webview, id, Err("WebView2 doesn't have that extension: reload the page and try again".into()), move |ext, reply| {
            let handler = BrowserExtensionEnableCompletedHandler::create(Box::new(move |done| {
                reply.send(done.map_err(|e| e.message()));
                Ok(())
            }));
            unsafe { ext.Enable(on, &handler) }
        })
        .await
    }

    pub async fn remove(webview: &Webview, id: String) -> Result<(), String> {
        on_extension(webview, id, Ok(()), |ext, reply| {
            let handler = BrowserExtensionRemoveCompletedHandler::create(Box::new(move |done| {
                reply.send(done.map_err(|e| e.message()));
                Ok(())
            }));
            unsafe { ext.Remove(&handler) }
        })
        .await
    }

    /// A page of `profile` opened: puts back the extensions the index has and WebView2 doesn't.
    pub fn load(app: &AppHandle, webview: &Webview, profile: &str) {
        let Ok(root) = root(app, profile) else { return };
        let webview = webview.clone();
        tauri::async_runtime::spawn(async move {
            let _busy = BUSY.lock().await;
            let restore = async {
                let mut all = read_index(&root)?;
                if all.is_empty() {
                    return Ok(());
                }
                let have = ids(&webview).await?;
                let mut changed = false;
                for e in all.iter_mut().filter(|e| !have.contains(&e.id)) {
                    match add(&webview, &root.join(&e.folder)).await {
                        Ok(id) => {
                            if !e.enabled {
                                enable(&webview, id.clone(), false).await?;
                            }
                            changed |= e.id != id;
                            e.id = id;
                        }
                        Err(err) => eprintln!("{} didn't load: {err}", e.name),
                    }
                }
                if changed { write_index(&root, &all) } else { Ok::<(), String>(()) }
            };
            if let Err(e) = restore.await {
                eprintln!("extensions didn't load: {e}");
            }
        });
    }

    /// A popup's largest size, as in a browser.
    const MAX: (f64, f64) = (800.0, 600.0);
    /// How long the keyboard may be away from a popup, in ms, before that closes it.
    const FOCUS_MOVES: u64 = 120;
    /// How far a popup stays from its window's edges.
    const EDGE: f64 = 8.0;

    pub fn close_popups(app: &AppHandle) {
        for (label, webview) in app.webviews() {
            if label.starts_with(POPUP) {
                close(app, &webview);
            }
        }
    }

    fn close(app: &AppHandle, webview: &Webview) {
        // Once: closing takes the keyboard away, which asks for a close again.
        if webview.close().is_ok() {
            let _ = app.emit("extension-popup-closed", ());
        }
    }

    /// Puts a popup of `size` at its button, inside its window.
    fn place(webview: &Webview, (right, top): (f64, f64), size: (f64, f64)) -> Result<(), String> {
        let window = webview.window();
        let scale = window.scale_factor().map_err(|e| e.to_string())?;
        let room = window.inner_size().map_err(|e| e.to_string())?.to_logical::<f64>(scale);
        let w = size.0.clamp(25.0, MAX.0).min(room.width - 2.0 * EDGE);
        let h = size.1.clamp(25.0, MAX.1).min(room.height - top - EDGE).max(25.0);
        let x = (right - w).min(room.width - w - EDGE).max(EDGE);
        set_bounds(webview, x, top, w, h)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn popup(
        app: &AppHandle,
        opener: &str,
        profile: &str,
        id: &str,
        popup: &str,
        options: Option<&str>,
        at: (f64, f64),
        debug_port: Option<u16>,
    ) -> Result<(), String> {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        close_popups(app);
        let page = find(app, opener)?;
        let cfg = serde_json::json!({ "page": page.url().map_err(|e| e.to_string())?.as_str(), "popup": popup, "options": options });
        let script = include_str!("extpopup.js").replace("__CFG__", &cfg.to_string());
        let label = format!("{POPUP}{}", NEXT.fetch_add(1, Ordering::Relaxed));
        let start = Url::parse(&format!("chrome-extension://{id}/manifest.json")).map_err(|e| e.to_string())?;

        // A link out of the popup opens as a page beside the one it is for, and the popup closes.
        let open = {
            let (app, label, opener, id) = (app.clone(), label.clone(), opener.to_string(), id.to_string());
            move |url: &Url| {
                if is_web(url) || (url.scheme() == "chrome-extension" && url.host_str() == Some(&id)) {
                    let _ = app.emit("browser-open", OpenPayload { label: opener.clone(), url: url.to_string(), background: false });
                }
                let (app, label) = (app.clone(), label.clone());
                // Not from inside the webview's own callback.
                tauri::async_runtime::spawn(async move {
                    if let Some(w) = app.get_webview(&label) {
                        close(&app, &w);
                    }
                });
            }
        };
        let (nav_open, new_open, nav_id) = (open.clone(), open.clone(), id.to_string());
        let builder = WebviewBuilder::new(&label, WebviewUrl::External(start))
            .initialization_script(script)
            .on_navigation(move |url| {
                let own = url.as_str() == "about:blank" || (url.scheme() == "chrome-extension" && url.host_str() == Some(&nav_id));
                if !own {
                    nav_open(url);
                }
                own
            })
            .on_new_window(move |url, _| {
                new_open(&url);
                NewWindowResponse::Deny
            })
            .devtools(true);
        let builder = super::super::in_profile(builder, app, profile, debug_port)?;
        // Out of sight until it says how big it is; hidden, it wouldn't be laid out.
        let making = crate::second::MAKING.lock().await;
        let webview = page.window().add_child(builder, LogicalPosition::new(-5000.0, 0.0), LogicalSize::new(MAX.0, MAX.1)).map_err(|e| e.to_string())?;
        drop(making);

        let placed = Arc::new(AtomicBool::new(false));
        let show = {
            let (webview, placed) = (webview.clone(), placed.clone());
            move |size: (f64, f64)| {
                if let Err(e) = place(&webview, at, size) {
                    eprintln!("an extension's popup couldn't be placed: {e}");
                }
                if !placed.swap(true, Ordering::Relaxed) {
                    let _ = webview.set_focus();
                }
            }
        };
        let said = {
            let show = show.clone();
            let (app, webview) = (app.clone(), webview.clone());
            move |msg: Value| {
                if let (Some(w), Some(h)) = (msg["size"][0].as_f64(), msg["size"][1].as_f64()) {
                    show((w, h));
                } else if let Some(url) = msg["open"].as_str().and_then(|u| Url::parse(u).ok()) {
                    open(&url);
                } else if msg["close"] == true {
                    close(&app, &webview);
                }
            }
        };
        hook(app, &webview, placed.clone(), said)?;
        debug::cdp_call(&webview, "Runtime.enable".into(), "{}".into()).await?;
        debug::cdp_call(&webview, "Runtime.addBinding".into(), r#"{"name":"tricodeExt"}"#.into()).await?;
        // A popup that never says its size is shown anyway.
        tauri::async_runtime::spawn(async move {
            super::super::pause(2500).await;
            if !placed.load(Ordering::Relaxed) {
                show((380.0, 520.0));
            }
        });
        Ok(())
    }

    /// Hands a popup's messages to `said`, and closes it once it loses the keyboard it was given.
    fn hook(app: &AppHandle, webview: &Webview, placed: Arc<AtomicBool>, said: impl Fn(Value) + Clone + Send + 'static) -> Result<(), String> {
        let (app, popup) = (app.clone(), webview.clone());
        webview
            .with_webview(move |pw| {
                let hook = || -> windows_core::Result<()> {
                    let controller = pw.controller();
                    // SAFETY: COM calls on the webview's own controller, on the thread with_webview runs us on.
                    let receiver = unsafe { controller.CoreWebView2()?.GetDevToolsProtocolEventReceiver(&HSTRING::from("Runtime.bindingCalled"))? };
                    let handler = DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
                        let Some(args) = args else { return Ok(()) };
                        let mut json = PWSTR::null();
                        unsafe { args.ParameterObjectAsJson(&mut json)? };
                        let msg = serde_json::from_str::<Value>(&take_pwstr(json))
                            .ok()
                            .filter(|v| v["name"] == "tricodeExt")
                            .and_then(|v| serde_json::from_str::<Value>(v["payload"].as_str()?).ok());
                        if let Some(msg) = msg {
                            let said = said.clone();
                            tauri::async_runtime::spawn(async move { said(msg) });
                        }
                        Ok(())
                    }));
                    let mut token = 0i64;
                    unsafe { receiver.add_DevToolsProtocolEventReceived(&handler, &mut token)? };
                    let focused = Arc::new(AtomicBool::new(false));
                    let has = focused.clone();
                    let got = FocusChangedEventHandler::create(Box::new(move |_, _| {
                        has.store(true, Ordering::Relaxed);
                        Ok(())
                    }));
                    unsafe { controller.add_GotFocus(&got, &mut token)? };
                    let lost = FocusChangedEventHandler::create(Box::new(move |_, _| {
                        focused.store(false, Ordering::Relaxed);
                        if placed.load(Ordering::Relaxed) {
                            let (app, popup, focused) = (app.clone(), popup.clone(), focused.clone());
                            tauri::async_runtime::spawn(async move {
                                // Focusing a webview that has the keyboard takes it away and gives it back.
                                super::super::pause(FOCUS_MOVES).await;
                                if !focused.load(Ordering::Relaxed) {
                                    close(&app, &popup);
                                }
                            });
                        }
                        Ok(())
                    }));
                    unsafe { controller.add_LostFocus(&lost, &mut token) }
                };
                if let Err(e) = hook() {
                    eprintln!("an extension's popup can't be followed: {e}");
                }
            })
            .map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("tricode-ext-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn names_come_from_the_default_language() {
        let d = temp("name");
        std::fs::create_dir_all(d.join("_locales/en")).unwrap();
        std::fs::write(d.join("_locales/en/messages.json"), r#"{"extName":{"message":"uBlock Origin Lite"}}"#).unwrap();
        assert_eq!(name_of(&d, &serde_json::json!({ "name": "__MSG_extname__", "default_locale": "en" })), "uBlock Origin Lite");
        assert_eq!(name_of(&d, &serde_json::json!({ "name": "Plain" })), "Plain");
        assert_eq!(name_of(&d, &serde_json::json!({ "name": "__MSG_gone__", "default_locale": "../.." })), "gone");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn slugs_are_plain_folder_names() {
        assert_eq!(slug("uBlock Origin"), "ublock-origin");
        assert_eq!(slug("../..\\x: Proton  Pass!"), "x-proton-pass");
        assert_eq!(slug("日本"), "extension");
    }

    #[test]
    fn manifest_paths_stay_inside() {
        let d = Path::new("ext");
        assert_eq!(within(d, "/img/a.png"), Some(d.join("img/a.png")));
        assert_eq!(within(d, "../secret.png"), None);
        assert_eq!(within(d, "img/../../x"), None);
    }

    #[test]
    fn the_manifest_may_be_one_folder_down() {
        let d = temp("find");
        assert!(find_manifest(&d).is_err());
        std::fs::create_dir_all(d.join("uBlock0.chromium")).unwrap();
        std::fs::write(d.join("uBlock0.chromium/manifest.json"), "{}").unwrap();
        assert_eq!(find_manifest(&d).unwrap(), d.join("uBlock0.chromium"));
        std::fs::create_dir_all(d.join("other")).unwrap();
        std::fs::write(d.join("other/manifest.json"), "{}").unwrap();
        assert!(find_manifest(&d).is_err());
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn popups_and_icons_from_either_manifest_version() {
        let d = temp("icon");
        std::fs::write(d.join("32.png"), b"x").unwrap();
        let v2 = serde_json::json!({ "browser_action": { "default_popup": "p.html", "default_icon": { "16": "16.png", "32": "32.png" } } });
        assert_eq!(popup_of(&v2), Some("p.html"));
        assert_eq!(icon_of(&d, &v2).as_deref(), Some("data:image/png;base64,eA=="));
        let v3 = serde_json::json!({ "action": {}, "icons": { "128": "32.png" }, "options_ui": { "page": "o.html" } });
        assert_eq!(popup_of(&v3), None);
        assert_eq!(options_of(&v3), Some("o.html"));
        assert!(icon_of(&d, &v3).is_some());
        std::fs::remove_dir_all(d).unwrap();
    }
}
