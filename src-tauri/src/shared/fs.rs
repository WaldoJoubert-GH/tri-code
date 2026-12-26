//! File listing and reading for the files window, local or over ssh.
//! Mirrors `environments/dirs.rs`: local paths via `std::fs`, remote paths over one `ssh` call.

use std::io::Read;

use serde::Serialize;

use crate::shared::remote;
use crate::shared::spawn::{expand_home, remote_path, sq};

/// Largest file read into a pane. Bigger files are truncated.
const LIMIT: u64 = 1_000_000;
/// Largest image inlined into a Markdown preview.
const IMAGE_LIMIT: u64 = 10_000_000;
/// Largest image or video shown in a file window.
const MEDIA_LIMIT: u64 = 500_000_000;

#[derive(Debug, Serialize)]
pub struct Entry {
    pub name: String,
    pub dir: bool,
    /// Bytes for files; 0 for directories and for remote entries.
    pub size: u64,
}

#[derive(Debug, Serialize)]
pub struct FileList {
    /// Absolute, normalized path that was listed.
    pub path: String,
    pub entries: Vec<Entry>,
}

#[derive(Debug, Serialize)]
pub struct FileText {
    pub path: String,
    pub size: u64,
    /// The first `LIMIT` bytes are not valid text (a NUL byte was found).
    pub binary: bool,
    /// Only the first `LIMIT` bytes are present in `text`.
    pub truncated: bool,
    /// `None` for a binary file.
    pub text: Option<String>,
    /// Modification time and size, as an opaque token. `write_file` compares it to refuse
    /// overwriting a file that changed since it was read (an agent wrote to it).
    pub stamp: String,
}

#[tauri::command]
pub async fn list_files(host: String, path: String) -> Result<FileList, String> {
    tauri::async_runtime::spawn_blocking(move || match host.as_str() {
        "" | "local" => list_local(&path),
        _ => list_remote(&host, &path),
    })
    .await
    .map_err(|e| e.to_string())?
}

/// One folder of `list_files_many`: its listing, or why it can't be listed.
#[derive(Debug, Serialize)]
pub struct Listed {
    pub list: Option<FileList>,
    pub error: Option<String>,
}

/// `list_files` for several folders of one host, over ssh in a single call: revealing a file deep in
/// the tree, or a refresh, asks for many at once.
#[tauri::command]
pub async fn list_files_many(host: String, paths: Vec<String>) -> Result<Vec<Listed>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let listed = |r: Result<FileList, String>| match r {
            Ok(list) => Listed { list: Some(list), error: None },
            Err(e) => Listed { list: None, error: Some(e) },
        };
        match host.as_str() {
            "" | "local" => Ok(paths.iter().map(|p| listed(list_local(p))).collect()),
            _ => {
                // On stdin: many long paths would not fit in a Windows command line.
                let out = remote::run_stdin(&host, "sh -s", remote_list_many_script(&paths).as_bytes())?;
                let got = parse_many(&out);
                if got.len() != paths.len() {
                    return Err(format!("list_files_many: {} listings for {} folders", got.len(), paths.len()));
                }
                Ok(got.into_iter().map(listed).collect())
            }
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn read_file(host: String, path: String) -> Result<FileText, String> {
    tauri::async_runtime::spawn_blocking(move || match host.as_str() {
        "" | "local" => read_local(&path),
        _ => read_remote(&host, &path),
    })
    .await
    .map_err(|e| e.to_string())?
}

/// An image as a `data:` URL, for a Markdown preview's relative `<img>`s. The webview
/// cannot load the project's files itself (and a remote project's not at all).
#[tauri::command]
pub async fn read_image(host: String, path: String) -> Result<String, String> {
    use base64::Engine as _;
    tauri::async_runtime::spawn_blocking(move || {
        let b64 = match host.as_str() {
            "" | "local" => {
                let p = expand_home(&path);
                let meta = std::fs::metadata(&p).map_err(|e| format!("{path}: {e}"))?;
                if meta.len() > IMAGE_LIMIT {
                    return Err(format!("{path}: image too large"));
                }
                base64::engine::general_purpose::STANDARD.encode(std::fs::read(&p).map_err(|e| format!("{path}: {e}"))?)
            }
            _ => {
                let inner = format!(
                    "p={}; [ -f \"$p\" ] || exit 2; [ $(wc -c < \"$p\") -le {IMAGE_LIMIT} ] || exit 3; base64 < \"$p\"",
                    remote_path(&path)
                );
                remote::run(&host, &format!("sh -c {}", sq(&inner)))?.split_whitespace().collect()
            }
        };
        Ok(format!("data:{};base64,{b64}", image_mime(&path)))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// An image, video or audio file's raw bytes for the file window, which plays them from a
/// blob URL. Bytes cross the IPC as-is: a base64 `data:` URL of a video would be huge.
#[tauri::command]
pub async fn read_media(host: String, path: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = match host.as_str() {
            "" | "local" => {
                let p = expand_home(&path);
                let meta = std::fs::metadata(&p).map_err(|e| format!("{path}: {e}"))?;
                if meta.len() > MEDIA_LIMIT {
                    return Err(format!("{path}: too large to show ({} MB)", meta.len() / 1_000_000));
                }
                std::fs::read(&p).map_err(|e| format!("{path}: {e}"))?
            }
            _ => {
                let inner = format!(
                    "p={}; [ -f \"$p\" ] || exit 2; [ $(wc -c < \"$p\") -le {MEDIA_LIMIT} ] || exit 3; cat \"$p\"",
                    remote_path(&path)
                );
                remote::run_bytes(&host, &format!("sh -c {}", sq(&inner)))?
            }
        };
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// What `write_file` refuses with when the file is not the one that was read.
pub const CHANGED: &str = "changed on disk";

/// Overwrite a text file from the editor and return its new stamp. Written in place, not via a
/// temp file and rename, so the file keeps its permissions and a symlink stays a link. With
/// `stamp` (from `read_file`), a file that changed since it was read is left alone and the
/// error is `CHANGED`.
#[tauri::command]
pub async fn write_file(host: String, path: String, contents: String, stamp: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || write_checked(&host, &path, contents.as_bytes(), stamp.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

/// `write_file`'s body, for callers on a blocking thread (the Database Window saving a CSV).
pub(crate) fn write_checked(host: &str, path: &str, contents: &[u8], stamp: Option<&str>) -> Result<String, String> {
    match host {
        "" | "local" => {
            let p = expand_home(path);
            if let Some(want) = stamp {
                let meta = std::fs::metadata(&p).map_err(|e| format!("{path}: {e}"))?;
                if local_stamp(&meta) != want {
                    return Err(CHANGED.into());
                }
            }
            std::fs::write(&p, contents).map_err(|e| format!("{path}: {e}"))?;
            let meta = std::fs::metadata(&p).map_err(|e| format!("{path}: {e}"))?;
            Ok(local_stamp(&meta))
        }
        _ => {
            // On a mismatch stdin is still drained, so ssh is not left writing into a closed pipe.
            let check = match stamp {
                Some(want) => format!("[ \"$(st)\" = {} ] || {{ cat > /dev/null; echo {} >&2; exit 4; }}; ", sq(want), sq(CHANGED)),
                None => String::new(),
            };
            let inner = format!("{REMOTE_STAMP} p={}; [ -f \"$p\" ] || exit 2; {check}cat > \"$p\"; st", remote_path(path));
            remote::run_stdin(host, &format!("sh -c {}", sq(&inner)), contents).map(|s| s.trim().to_string())
        }
    }
}

/// A whole file's bytes and its stamp, refusing one over `limit` bytes. Blocking.
pub(crate) fn read_bytes(host: &str, path: &str, limit: u64) -> Result<(Vec<u8>, String), String> {
    let too_big = |n: u64| format!("{path} is {} MB: too large to open as a table (the limit is {} MB)", n / 1_000_000, limit / 1_000_000);
    match host {
        "" | "local" => {
            let p = expand_home(path);
            let meta = std::fs::metadata(&p).map_err(|e| format!("{path}: {e}"))?;
            if meta.len() > limit {
                return Err(too_big(meta.len()));
            }
            let bytes = std::fs::read(&p).map_err(|e| format!("{path}: {e}"))?;
            Ok((bytes, local_stamp(&meta)))
        }
        _ => {
            let inner = format!("{REMOTE_STAMP} p={}; [ -f \"$p\" ] || exit 2; st; [ $(wc -c < \"$p\") -le {limit} ] || exit 0; cat \"$p\"", remote_path(path));
            let out = remote::run_bytes(host, &format!("sh -c {}", sq(&inner)))?;
            let nl = out.iter().position(|&b| b == b'\n').ok_or("unexpected output from ssh")?;
            let stamp = String::from_utf8_lossy(&out[..nl]).trim().to_string();
            let size: u64 = stamp.split_whitespace().nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
            if size > limit {
                return Err(too_big(size));
            }
            Ok((out[nl + 1..].to_vec(), stamp))
        }
    }
}

/// One file's stamp, or None when it is gone. Blocking.
pub(crate) fn stamp_of(host: &str, path: &str) -> Result<Option<String>, String> {
    match host {
        "" | "local" => Ok(std::fs::metadata(expand_home(path)).ok().map(|m| local_stamp(&m))),
        _ => {
            let inner = format!("{REMOTE_STAMP} p={}; st || echo -", remote_path(path));
            let out = remote::run(host, &format!("sh -c {}", sq(&inner)))?;
            let s = out.trim();
            Ok((s != "-" && !s.is_empty()).then(|| s.to_string()))
        }
    }
}

/// Create an empty file, and the folders above it. Fails when something is already at `path`.
#[tauri::command]
pub async fn create_file(host: String, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || match host.as_str() {
        "" | "local" => {
            let p = expand_home(&path);
            if let Some(dir) = std::path::Path::new(&p).parent() {
                std::fs::create_dir_all(dir).map_err(|e| format!("{path}: {e}"))?;
            }
            std::fs::OpenOptions::new().write(true).create_new(true).open(&p).map_err(|e| match e.kind() {
                std::io::ErrorKind::AlreadyExists => format!("{path} already exists"),
                _ => format!("{path}: {e}"),
            })?;
            Ok(())
        }
        _ => {
            let inner = format!(
                "p={}; [ -e \"$p\" ] && {{ echo {} >&2; exit 3; }}; mkdir -p \"$(dirname \"$p\")\" && : > \"$p\"",
                remote_path(&path),
                sq(&format!("{path} already exists")),
            );
            remote::run(&host, &format!("sh -c {}", sq(&inner))).map(|_| ())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Delete a file or folder (and what it holds): locally to the Recycle Bin / Trash, over ssh for good.
#[tauri::command]
pub async fn delete_path(host: String, path: String) -> Result<(), String> {
    if path.trim_end_matches(['/', '\\']).is_empty() || path == "~" {
        return Err(format!("won't delete {path:?}"));
    }
    tauri::async_runtime::spawn_blocking(move || match host.as_str() {
        "" | "local" => trash::delete(expand_home(&path)).map_err(|e| format!("{path}: {e}")),
        _ => {
            let inner = format!("p={}; [ -e \"$p\" ] || [ -L \"$p\" ] || {{ echo 'no such file' >&2; exit 2; }}; rm -rf -- \"$p\"", remote_path(&path));
            remote::run(&host, &format!("sh -c {}", sq(&inner))).map(|_| ())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Rename or move a file or folder. Fails when something is already at `to`.
#[tauri::command]
pub async fn rename_path(host: String, from: String, to: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || match host.as_str() {
        "" | "local" => {
            let (f, t) = (expand_home(&from), expand_home(&to));
            // A case-only rename (a.ts → A.ts) is the same file on Windows and macOS, not a clash.
            if std::path::Path::new(&t).exists() && !f.eq_ignore_ascii_case(&t) {
                return Err(format!("{to} already exists"));
            }
            std::fs::rename(&f, &t).map_err(|e| format!("{from}: {e}"))
        }
        _ => {
            let inner = format!(
                "f={}; t={}; [ -e \"$t\" ] && {{ echo {} >&2; exit 3; }}; mv -- \"$f\" \"$t\"",
                remote_path(&from),
                remote_path(&to),
                sq(&format!("{to} already exists")),
            );
            remote::run(&host, &format!("sh -c {}", sq(&inner))).map(|_| ())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The stamp of each path (as `read_file` gives a file's), or None where nothing is there. The
/// editor polls its listed folders and open files with this: a folder's stamp moves when an entry
/// is added, removed or renamed in it. One ssh call for all of them.
#[tauri::command]
pub async fn stamps(host: String, paths: Vec<String>) -> Result<Vec<Option<String>>, String> {
    tauri::async_runtime::spawn_blocking(move || match host.as_str() {
        "" | "local" => Ok(paths.iter().map(|p| std::fs::metadata(expand_home(p)).ok().map(|m| local_stamp(&m))).collect()),
        _ => {
            if paths.is_empty() {
                return Ok(vec![]);
            }
            let list: Vec<String> = paths.iter().map(|p| remote_path(p)).collect();
            let inner = format!("{REMOTE_STAMP} for p in {}; do st || echo -; done", list.join(" "));
            let out = remote::run(&host, &format!("sh -c {}", sq(&inner)))?;
            let lines: Vec<&str> = out.lines().map(str::trim).collect();
            if lines.len() != paths.len() {
                return Err(format!("stamps: {} lines for {} paths", lines.len(), paths.len()));
            }
            Ok(lines.into_iter().map(|l| (l != "-").then(|| l.to_string())).collect())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A local file's stamp: modification time in nanoseconds, and size.
fn local_stamp(meta: &std::fs::Metadata) -> String {
    let ns = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos());
    format!("{ns} {}", meta.len())
}

/// Defines `st`, which prints `$p`'s stamp: seconds and size from GNU stat, else BSD stat.
const REMOTE_STAMP: &str = "st() { stat -c '%Y %s' \"$p\" 2>/dev/null || stat -f '%m %z' \"$p\"; };";

fn image_mime(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "svg" => "image/svg+xml",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        _ => "image/png",
    }
}

fn sort_entries(entries: &mut [Entry]) {
    entries.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
}

/// Strip the verbatim `\\?\` prefix that canonicalize adds on Windows.
fn strip_verbatim(path: &std::path::Path) -> String {
    let s = path.to_string_lossy();
    s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
}

fn list_local(path: &str) -> Result<FileList, String> {
    let dir = std::fs::canonicalize(expand_home(path)).map_err(|e| format!("{path}: {e}"))?;
    let mut entries = Vec::new();
    for e in std::fs::read_dir(&dir).map_err(|e| e.to_string())?.filter_map(Result::ok) {
        let name = match e.file_name().into_string() {
            Ok(n) => n,
            Err(_) => continue, // skip non-UTF-8 names
        };
        let meta = e.metadata().ok();
        let dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
        let size = match (dir, meta) {
            (false, Some(m)) => m.len(),
            _ => 0,
        };
        entries.push(Entry { name, dir, size });
    }
    sort_entries(&mut entries);
    Ok(FileList { path: strip_verbatim(&dir), entries })
}

/// One `d\tname` / `f\tname` line per entry of the current folder.
/// `* .[!.]* ..?*` includes dotfiles, matching the local listing.
const REMOTE_ENTRIES: &str = "for e in * .[!.]* ..?*; do [ -e \"$e\" ] || continue; \
           if [ -d \"$e\" ]; then printf 'd\\t%s\\n' \"$e\"; else printf 'f\\t%s\\n' \"$e\"; fi; \
         done";

/// Print the resolved directory, then its entries.
fn remote_list_script(path: &str) -> String {
    let inner = format!("cd {} || exit 1; pwd; {REMOTE_ENTRIES}; true", remote_path(path));
    format!("sh -c {}", sq(&inner))
}

/// Each folder in turn: `D\t` and its resolved path, then its entries; or `E\t` and why not.
fn remote_list_many_script(paths: &[String]) -> String {
    let mut s = format!(
        "l() {{ if m=$(cd \"$1\" 2>&1); then (cd \"$1\"; printf 'D\\t%s\\n' \"$PWD\"; {REMOTE_ENTRIES}); \
         else printf 'E\\t%s\\n' \"$(printf %s \"$m\" | tr '\\n' ' ')\"; fi; }}\n"
    );
    for p in paths {
        s.push_str(&format!("l {}\n", remote_path(p)));
    }
    s
}

fn parse_many(out: &str) -> Vec<Result<FileList, String>> {
    let mut all: Vec<Result<FileList, String>> = Vec::new();
    for line in out.lines() {
        match line.split_once('\t') {
            Some(("D", path)) => all.push(Ok(FileList { path: path.into(), entries: Vec::new() })),
            Some(("E", why)) => all.push(Err(why.trim().into())),
            Some((kind @ ("d" | "f"), name)) => {
                if let Some(Ok(l)) = all.last_mut() {
                    l.entries.push(Entry { name: name.into(), dir: kind == "d", size: 0 });
                }
            }
            _ => {}
        }
    }
    all.iter_mut().flatten().for_each(|l| sort_entries(&mut l.entries));
    all
}

fn list_remote(host: &str, path: &str) -> Result<FileList, String> {
    let text = remote::run(host, &remote_list_script(path))?;
    let mut lines = text.lines();
    let path = lines.next().unwrap_or("/").to_string();
    let mut entries: Vec<Entry> = lines
        .filter_map(|l| l.split_once('\t'))
        .map(|(kind, name)| Entry { name: name.to_string(), dir: kind == "d", size: 0 })
        .collect();
    sort_entries(&mut entries);
    Ok(FileList { path, entries })
}

fn read_local(path: &str) -> Result<FileText, String> {
    let p = std::fs::canonicalize(expand_home(path)).map_err(|e| format!("{path}: {e}"))?;
    let meta = std::fs::metadata(&p).map_err(|e| e.to_string())?;
    if meta.is_dir() {
        return Err(format!("{path} is a directory"));
    }
    let size = meta.len();
    let mut buf = Vec::new();
    std::fs::File::open(&p)
        .map_err(|e| e.to_string())?
        .take(LIMIT)
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    let binary = buf.contains(&0);
    Ok(FileText {
        path: strip_verbatim(&p),
        size,
        binary,
        truncated: size > LIMIT,
        text: if binary { None } else { Some(String::from_utf8_lossy(&buf).into_owned()) },
        stamp: local_stamp(&meta),
    })
}

fn read_remote(host: &str, path: &str) -> Result<FileText, String> {
    // Print the stamp ("mtime size") on the first line, then the first LIMIT bytes.
    let inner = format!("{REMOTE_STAMP} p={}; [ -f \"$p\" ] || exit 2; st; head -c {LIMIT} \"$p\"", remote_path(path));
    let out = remote::run_bytes(host, &format!("sh -c {}", sq(&inner)))?;
    let nl = out.iter().position(|&b| b == b'\n').ok_or("unexpected output from ssh")?;
    let stamp = String::from_utf8_lossy(&out[..nl]).trim().to_string();
    let size: u64 = stamp.split_whitespace().nth(1).and_then(|s| s.parse().ok()).ok_or("unexpected size from ssh")?;
    let body = &out[nl + 1..];
    let binary = body.contains(&0);
    Ok(FileText {
        path: path.to_string(),
        size,
        binary,
        truncated: size > LIMIT,
        text: if binary { None } else { Some(String::from_utf8_lossy(body).into_owned()) },
        stamp,
    })
}

/// Folders a walk does not enter by default: build output and dependencies, which dwarf the
/// source. Settings › Files can change the list (`skipFolders`, same default in state.ts).
pub(crate) const SKIP: &[&str] = &["node_modules", "target", "dist", "build", ".venv", "venv", "__pycache__", ".next", ".cache"];

/// Whether a walk leaves out a folder called `name`. `.git` is always left out.
pub(crate) fn skipped(skip: &[String], name: &str) -> bool {
    name == ".git" || skip.iter().any(|s| s == name)
}

/// Whether the relative, `/`-separated file `rel` sits inside a folder that `skipped` leaves out,
/// at any depth.
pub(crate) fn under_skipped(skip: &[String], rel: &str) -> bool {
    let mut dirs = rel.split('/');
    dirs.next_back();
    dirs.any(|d| skipped(skip, d))
}

/// Every file under `path` (relative, `/`-separated) for a project that is not a git repo, up to
/// `limit`, not entering folders named in `skip`. The second value is true when the limit cut
/// the walk short.
pub fn walk(host: &str, path: &str, skip: &[String], limit: usize) -> Result<(Vec<String>, bool), String> {
    walk_under(host, path, &[String::new()], skip, limit)
}

/// `walk`, but only inside `dirs` (relative, `/`-separated; "" is the root). Paths stay
/// relative to `path`.
pub fn walk_under(host: &str, path: &str, dirs: &[String], skip: &[String], limit: usize) -> Result<(Vec<String>, bool), String> {
    if !matches!(host, "" | "local") {
        let out = remote::run(host, &remote_walk_script(path, dirs, skip, limit + 1))?;
        let mut files: Vec<String> = out.lines().map(|l| l.strip_prefix("./").unwrap_or(l).to_string()).filter(|l| !l.is_empty()).collect();
        let cut = files.len() > limit;
        files.truncate(limit);
        return Ok((files, cut));
    }
    let root = std::fs::canonicalize(expand_home(path)).map_err(|e| format!("{path}: {e}"))?;
    let mut files = Vec::new();
    let mut stack: Vec<_> = dirs.iter().map(|d| (if d.is_empty() { root.clone() } else { root.join(d) }, d.clone())).collect();
    while let Some((dir, rel)) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.filter_map(Result::ok) {
            let Ok(name) = e.file_name().into_string() else { continue };
            let child = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
            // file_type does not follow symlinks, so a linked folder is listed, not entered
            match e.file_type() {
                Ok(t) if t.is_dir() => {
                    if !skipped(skip, &name) {
                        stack.push((e.path(), child));
                    }
                }
                Ok(_) => {
                    if files.len() == limit {
                        return Ok((files, true));
                    }
                    files.push(child);
                }
                Err(_) => {}
            }
        }
    }
    Ok((files, false))
}

fn remote_walk_script(path: &str, dirs: &[String], skip: &[String], limit: usize) -> String {
    let prune = std::iter::once(".git").chain(skip.iter().map(String::as_str)).map(|n| format!("-name {}", sq(n))).collect::<Vec<_>>().join(" -o ");
    let starts = dirs.iter().map(|d| if d.is_empty() { ".".to_string() } else { sq(&format!("./{d}")) }).collect::<Vec<_>>().join(" ");
    let inner = format!("cd {} || exit 1; find {starts} \\( {prune} \\) -prune -o \\( -type f -o -type l \\) -print 2>/dev/null | head -n {limit}", remote_path(path));
    format!("sh -c {}", sq(&inner))
}

#[cfg(test)]
mod skip_tests {
    use super::under_skipped;

    #[test]
    fn a_file_under_a_skipped_folder_at_any_depth_is_left_out() {
        let skip = vec!["docs".to_string(), "node_modules".to_string()];
        assert!(under_skipped(&skip, "docs/a.md"));
        assert!(under_skipped(&skip, "web/node_modules/x/i.js"));
        assert!(under_skipped(&skip, "docs/"));
        assert!(under_skipped(&skip, ".git/config"));
        assert!(!under_skipped(&skip, "docs"));
        assert!(!under_skipped(&skip, "src/docs.rs"));
        assert!(!under_skipped(&skip, "README.md"));
    }
}

#[cfg(test)]
mod many_tests {
    use super::parse_many;

    #[test]
    fn listings_and_errors_come_back_in_order() {
        let got = parse_many("D\t/srv/app\nf\tb.ts\nd\tsrc\nf\ta.ts\nE\tsh: cd: no such folder \nD\t/srv/empty\n");
        assert_eq!(got.len(), 3);
        let names: Vec<_> = got[0].as_ref().unwrap().entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, ["src", "a.ts", "b.ts"]);
        assert_eq!(got[1].as_ref().unwrap_err(), "sh: cd: no such folder");
        assert!(got[2].as_ref().unwrap().entries.is_empty());
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn tmp(name: &str) -> std::path::PathBuf {
        let p = std::env::temp_dir().join(format!("tri-fs-{}-{}", name, std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn local_list_is_dirs_first_and_includes_dotfiles() {
        let root = tmp("list");
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::write(root.join(".env"), "x").unwrap();
        std::fs::write(root.join("a.txt"), "hello").unwrap();
        let l = list_local(root.to_str().unwrap()).unwrap();
        std::fs::remove_dir_all(&root).ok();
        let names: Vec<&str> = l.entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, ["sub", ".env", "a.txt"]);
        assert!(l.entries[0].dir);
        assert_eq!(l.entries[1].size, 1);
    }

    #[test]
    fn local_read_reports_text_and_binary() {
        let root = tmp("read");
        std::fs::write(root.join("t.txt"), "hi there").unwrap();
        std::fs::write(root.join("b.bin"), [0u8, 1, 2, 3]).unwrap();
        let t = read_local(root.join("t.txt").to_str().unwrap()).unwrap();
        let b = read_local(root.join("b.bin").to_str().unwrap()).unwrap();
        std::fs::remove_dir_all(&root).ok();
        assert_eq!(t.text.as_deref(), Some("hi there"));
        assert!(!t.binary);
        assert!(b.binary);
        assert_eq!(b.text, None);
        assert_eq!(b.size, 4);
    }

    #[test]
    fn local_write_keeps_the_file_and_images_read_as_data_urls() {
        let root = tmp("write");
        let f = root.join("a.md");
        std::fs::write(&f, "old").unwrap();
        std::fs::write(root.join("i.svg"), "<svg/>").unwrap();
        let p = f.to_string_lossy().to_string();
        tauri::async_runtime::block_on(write_file("local".into(), p.clone(), "new".into(), None)).unwrap();
        let img = tauri::async_runtime::block_on(read_image("local".into(), root.join("i.svg").to_string_lossy().into())).unwrap();
        let text = std::fs::read_to_string(&f).unwrap();
        std::fs::remove_dir_all(&root).ok();
        assert_eq!(text, "new");
        assert_eq!(img, "data:image/svg+xml;base64,PHN2Zy8+");
    }

    #[test]
    fn local_write_refuses_a_file_that_changed_since_it_was_read() {
        let root = tmp("stamp");
        let f = root.join("a.txt");
        std::fs::write(&f, "one").unwrap();
        let p = f.to_string_lossy().to_string();
        let read = read_local(&p).unwrap();
        // the stamp a save returns is the one the next save expects
        let next = tauri::async_runtime::block_on(write_file("local".into(), p.clone(), "two".into(), Some(read.stamp.clone()))).unwrap();
        // someone else writes (a different size, so the stamp differs even on a coarse clock)
        std::fs::write(&f, "three!").unwrap();
        let err = tauri::async_runtime::block_on(write_file("local".into(), p.clone(), "four".into(), Some(next))).unwrap_err();
        let text = std::fs::read_to_string(&f).unwrap();
        std::fs::remove_dir_all(&root).ok();
        assert_eq!(err, CHANGED);
        assert_eq!(text, "three!");
    }

    #[test]
    fn walk_skips_dependency_folders_and_stops_at_the_limit() {
        let root = tmp("walk");
        std::fs::create_dir_all(root.join("src/deep")).unwrap();
        std::fs::create_dir_all(root.join("node_modules/x")).unwrap();
        std::fs::write(root.join("src/deep/a.rs"), "").unwrap();
        std::fs::write(root.join("node_modules/x/i.js"), "").unwrap();
        std::fs::write(root.join(".env"), "").unwrap();
        let p = root.to_string_lossy().to_string();
        let skip: Vec<String> = SKIP.iter().map(|s| s.to_string()).collect();
        let (mut files, cut) = walk("local", &p, &skip, 100).unwrap();
        files.sort();
        assert_eq!(files, [".env", "src/deep/a.rs"]);
        assert!(!cut);
        assert_eq!(walk("local", &p, &skip, 1).unwrap().1, true);

        // the script a remote project runs over ssh, run here by a real shell
        let out = std::process::Command::new("/bin/sh").arg("-c").arg(remote_walk_script(&p, &[String::new()], &skip, 100)).output().unwrap();
        let mut got: Vec<String> = String::from_utf8_lossy(&out.stdout).lines().map(String::from).collect();
        got.sort();
        assert_eq!(got, ["./.env", "./src/deep/a.rs"]);

        // only inside the given folders, paths still relative to the root
        assert_eq!(walk_under("local", &p, &["src/deep".into()], &skip, 100).unwrap().0, ["src/deep/a.rs"]);
        let out = std::process::Command::new("/bin/sh").arg("-c").arg(remote_walk_script(&p, &["src/deep".into()], &skip, 100)).output().unwrap();
        std::fs::remove_dir_all(&root).ok();
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "./src/deep/a.rs");
    }

    #[test]
    fn remote_list_script_runs_in_a_real_shell_and_keeps_dotfiles() {
        let root = tmp("rlist");
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::write(root.join(".env"), "x").unwrap();
        std::fs::write(root.join("it's here"), "").unwrap();
        let out = std::process::Command::new("/bin/sh").arg("-c").arg(remote_list_script(&root.to_string_lossy())).output().unwrap();
        std::fs::remove_dir_all(&root).ok();
        let text = String::from_utf8_lossy(&out.stdout);
        let mut lines = text.lines();
        assert!(lines.next().is_some(), "resolved path line");
        let mut got: Vec<&str> = lines.collect();
        got.sort();
        assert_eq!(got, ["d\tsub", "f\t.env", "f\tit's here"]);
    }
}
