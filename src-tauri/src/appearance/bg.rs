//! Project background and icon images, and uploaded signal sounds, stored as data URL text outside state.json.
//! A background video is stored as the file it is.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager};

/// `<app_config_dir>/<dir>/<project_id>.dataurl`, with the id validated
/// so it cannot escape the directory.
fn image_file(app: &AppHandle, dir: &str, project_id: &str) -> Result<PathBuf, String> {
    let valid = !project_id.is_empty()
        && project_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if !valid {
        return Err(format!("invalid project id: {project_id}"));
    }
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?.join(dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(format!("{project_id}.dataurl")))
}

fn save(path: PathBuf, data_url: String) -> Result<(), String> {
    let tmp = path.with_extension("dataurl.tmp");
    std::fs::write(&tmp, data_url).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

fn load(path: PathBuf) -> Result<Option<String>, String> {
    match std::fs::read_to_string(path) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn delete(path: PathBuf) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Largest uploaded background. Videos cross the IPC whole, as `read_media`'s do.
const BG_LIMIT: u64 = 500_000_000;

/// A file picked as a background, before it is taken: what to read, and what it is.
#[derive(Debug, Serialize, PartialEq)]
pub struct Picked {
    path: String,
    /// For people: the file's name, or a Wallpaper Engine wallpaper's title.
    name: String,
    mime: &'static str,
}

fn bg_mime(path: &Path) -> Option<&'static str> {
    Some(match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" | "apng" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        _ => return None,
    })
}

/// The video of a Wallpaper Engine wallpaper, from its project.json. Its other types (scene, web,
/// application) are programs only Wallpaper Engine runs.
fn engine_video(json: &Path) -> Result<Picked, String> {
    let not = || "That isn't a Wallpaper Engine project.json".to_string();
    let text = std::fs::read_to_string(json).map_err(|e| e.to_string())?;
    let v: serde_json::Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|_| not())?;
    let field = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
    let (kind, file, title) = (field("type").to_ascii_lowercase(), field("file"), field("title"));
    if kind.is_empty() || file.is_empty() {
        return Err(not());
    }
    if kind != "video" {
        return Err(format!("That is a {kind} wallpaper, which only runs in Wallpaper Engine. Its video wallpapers work here"));
    }
    // The file comes from someone else's JSON: only one inside the wallpaper's own folder.
    let dir = json.parent().ok_or_else(not)?;
    let path = dir.join(&file);
    let real = path.canonicalize().map_err(|_| format!("The wallpaper's video is missing: {file}"))?;
    if !real.starts_with(dir.canonicalize().map_err(|e| e.to_string())?) {
        return Err(not());
    }
    let mime = bg_mime(&path).filter(|m| m.starts_with("video/")).ok_or_else(|| format!("{file}: only MP4 and WebM videos play here"))?;
    Ok(Picked { path: path.to_string_lossy().into_owned(), name: if title.is_empty() { file } else { title }, mime })
}

fn pick(path: &Path) -> Result<Picked, String> {
    let picked = if path.extension().is_some_and(|e| e.eq_ignore_ascii_case("json")) {
        engine_video(path)?
    } else {
        let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let mime = bg_mime(path).ok_or_else(|| format!("{name} isn't an image, a GIF, an MP4 or a WebM"))?;
        Picked { path: path.to_string_lossy().into_owned(), name, mime }
    };
    let size = std::fs::metadata(&picked.path).map_err(|e| format!("{}: {e}", picked.name))?.len();
    if size > BG_LIMIT {
        return Err(format!("{} is too large ({} MB, up to {} MB)", picked.name, size / 1_000_000, BG_LIMIT / 1_000_000));
    }
    Ok(picked)
}

/// A project's background video, stored as it is beside where an image's `.dataurl` would be.
fn video_file(app: &AppHandle, project_id: &str) -> Result<PathBuf, String> {
    Ok(image_file(app, "backgrounds", project_id)?.with_extension("video"))
}

/// What a picked file is, or why it can't be a background. The page checks that it plays before `bg_import`.
#[tauri::command]
pub async fn bg_pick(path: String) -> Result<Picked, String> {
    pick(Path::new(&path))
}

/// Keep a copy of a picked file as the project's background, in place of the one it had.
#[tauri::command]
pub async fn bg_import(app: AppHandle, project_id: String, path: String) -> Result<(), String> {
    use base64::Engine as _;
    tauri::async_runtime::spawn_blocking(move || {
        let p = pick(Path::new(&path))?;
        let (image, video) = (image_file(&app, "backgrounds", &project_id)?, video_file(&app, &project_id)?);
        if p.mime.starts_with("video/") {
            let tmp = video.with_extension("video.tmp");
            std::fs::copy(&p.path, &tmp).and_then(|_| std::fs::rename(&tmp, &video)).map_err(|e| {
                let _ = std::fs::remove_file(&tmp);
                e.to_string()
            })?;
            delete(image)
        } else {
            let bytes = std::fs::read(&p.path).map_err(|e| e.to_string())?;
            save(image, format!("data:{};base64,{}", p.mime, base64::engine::general_purpose::STANDARD.encode(bytes)))?;
            delete(video)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The project's background video, for a blob URL.
#[tauri::command]
pub async fn bg_video(app: AppHandle, project_id: String) -> Result<tauri::ipc::Response, String> {
    let path = video_file(&app, &project_id)?;
    tauri::async_runtime::spawn_blocking(move || std::fs::read(path).map(tauri::ipc::Response::new).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

/// Whether tri-code is the app in front, a browser page in it included: the page can't tell that from
/// another app, as each takes the focus from it.
#[tauri::command]
pub fn app_front(app: AppHandle) -> bool {
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
        let _ = app;
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(GetForegroundWindow(), Some(&mut pid)) };
        pid == std::process::id()
    }
    #[cfg(not(windows))]
    app.windows().values().any(|w| w.is_focused().unwrap_or(false))
}

#[tauri::command]
pub async fn bg_save(app: AppHandle, project_id: String, data_url: String) -> Result<(), String> {
    save(image_file(&app, "backgrounds", &project_id)?, data_url)?;
    delete(video_file(&app, &project_id)?)
}

#[tauri::command]
pub async fn bg_load(app: AppHandle, project_id: String) -> Result<Option<String>, String> {
    load(image_file(&app, "backgrounds", &project_id)?)
}

#[tauri::command]
pub async fn bg_delete(app: AppHandle, project_id: String) -> Result<(), String> {
    delete(image_file(&app, "backgrounds", &project_id)?)?;
    delete(video_file(&app, &project_id)?)
}

/// The project's icon image: an uploaded file or a logo picked from the project.
#[tauri::command]
pub async fn icon_save(app: AppHandle, project_id: String, data_url: String) -> Result<(), String> {
    save(image_file(&app, "icons", &project_id)?, data_url)
}

#[tauri::command]
pub async fn icon_load(app: AppHandle, project_id: String) -> Result<Option<String>, String> {
    load(image_file(&app, "icons", &project_id)?)
}

#[tauri::command]
pub async fn icon_delete(app: AppHandle, project_id: String) -> Result<(), String> {
    delete(image_file(&app, "icons", &project_id)?)
}

/// An uploaded signal sound: a project's own (`<project_id>-<event>`) or one of My sounds (`my_<id>`, no dash, so it never meets a project key).
#[tauri::command]
pub async fn sound_save(app: AppHandle, key: String, data_url: String) -> Result<(), String> {
    save(image_file(&app, "sounds", &key)?, data_url)
}

#[tauri::command]
pub async fn sound_load(app: AppHandle, key: String) -> Result<Option<String>, String> {
    load(image_file(&app, "sounds", &key)?)
}

#[tauri::command]
pub async fn sound_delete(app: AppHandle, key: String) -> Result<(), String> {
    delete(image_file(&app, "sounds", &key)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A wallpaper's folder with a video in it, and `json` as its project.json.
    fn wallpaper(name: &str, json: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tricode-bg-{}-{name}", std::process::id())).join("123");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("rain.mp4"), b"video").unwrap();
        std::fs::write(dir.parent().unwrap().join("outside.mp4"), b"video").unwrap();
        std::fs::write(dir.join("project.json"), json).unwrap();
        dir.join("project.json")
    }

    #[test]
    fn a_wallpaper_engine_video_is_its_file_under_its_title() {
        let p = pick(&wallpaper("ok", "\u{feff}{\"type\":\"Video\",\"file\":\"rain.mp4\",\"title\":\"Night rain\"}")).unwrap();
        assert_eq!((p.name.as_str(), p.mime), ("Night rain", "video/mp4"));
        assert!(p.path.ends_with("rain.mp4"));
    }

    #[test]
    fn other_wallpapers_and_other_json_say_why_not() {
        let err = |name: &str, json: &str| pick(&wallpaper(name, json)).unwrap_err();
        assert!(err("scene", r#"{"type":"scene","file":"scene.json"}"#).contains("scene wallpaper"));
        assert!(err("json", r#"{"name":"package"}"#).contains("isn't a Wallpaper Engine"));
        assert!(err("gone", r#"{"type":"video","file":"gone.mp4"}"#).contains("missing"));
        assert!(err("out", r#"{"type":"video","file":"../outside.mp4"}"#).contains("isn't a Wallpaper Engine"));
    }

    #[test]
    fn plain_files_go_by_their_extension() {
        let mp4 = wallpaper("plain", "{}").with_file_name("rain.mp4");
        assert_eq!(pick(&mp4).unwrap().mime, "video/mp4");
        assert!(pick(Path::new("notes.txt")).unwrap_err().contains("notes.txt"));
    }
}