//! Where browser history is kept: one JSON file per Browser Profile, in
//! `<app_local_data_dir>/history/<id>.json`. The frontend (browser/history.ts) owns what is in it.

use std::io::Write;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

fn file_in(dir: &Path, profile: &str) -> Result<PathBuf, String> {
    if profile.is_empty() || !profile.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err(format!("invalid profile id {profile}"));
    }
    Ok(dir.join(format!("{profile}.json")))
}

fn file(app: &AppHandle, profile: &str) -> Result<PathBuf, String> {
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    file_in(&dir.join("history"), profile)
}

/// A profile's history as it was saved, or None when it has none.
#[tauri::command]
pub fn history_load(app: AppHandle, profile: String) -> Result<Option<String>, String> {
    match std::fs::read_to_string(file(&app, &profile)?) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// Keep a profile's history. Written aside then renamed, so never torn.
#[tauri::command]
pub fn history_save(app: AppHandle, profile: String, json: String) -> Result<(), String> {
    let path = file(&app, &profile)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    let mut f = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
    f.write_all(json.as_bytes()).map_err(|e| e.to_string())?;
    drop(f);
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

/// Delete a profile's history. A missing file is not an error.
#[tauri::command]
pub fn history_erase(app: AppHandle, profile: String) -> Result<(), String> {
    match std::fs::remove_file(file(&app, &profile)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_profile_id_can_not_leave_the_folder() {
        let dir = Path::new("h");
        assert_eq!(file_in(dir, "default").unwrap(), dir.join("default.json"));
        for id in ["", "../x", "a/b", "a\\b", "c:"] {
            assert!(file_in(dir, id).is_err(), "{id}");
        }
    }
}
