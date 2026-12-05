//! Custom themes (Settings › Appearance › Customize): one JSON file each in `~/.tri-code/themes/`,
//! so a theme can be shared by copying its file, and a file dropped in shows up the next time the
//! list is read. themes.ts parses and validates them; this only lists, writes and removes files.

use serde::Serialize;
use std::path::PathBuf;

/// A theme file is small; anything bigger isn't one.
const MAX_BYTES: u64 = 256 * 1024;

#[derive(Serialize)]
pub struct ThemeFile {
    file: String,
    text: String,
}

fn dir() -> Result<PathBuf, String> {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).ok_or("no home folder")?;
    Ok(PathBuf::from(home).join(".tri-code").join("themes"))
}

/// A bare file name the UI made: lowercase letters, digits and dashes, then `.json`.
fn valid(file: &str) -> bool {
    let Some(stem) = file.strip_suffix(".json") else { return false };
    !stem.is_empty() && stem.len() <= 80 && stem.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// The folder, made if it isn't there yet.
#[tauri::command]
pub fn themes_folder() -> Result<String, String> {
    let d = dir()?;
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d.to_string_lossy().into_owned())
}

/// Every `.json` file in the folder, by name, with its text. Unreadable or oversized files are skipped.
#[tauri::command]
pub fn themes_list() -> Result<Vec<ThemeFile>, String> {
    let d = dir()?;
    let Ok(entries) = std::fs::read_dir(&d) else { return Ok(vec![]) };
    let mut out = vec![];
    for e in entries.flatten() {
        let path = e.path();
        if path.extension().and_then(|x| x.to_str()).map(|x| x.eq_ignore_ascii_case("json")) != Some(true) {
            continue;
        }
        if e.metadata().map(|m| m.len() > MAX_BYTES).unwrap_or(true) {
            continue;
        }
        if let (Some(file), Ok(text)) = (path.file_name().and_then(|f| f.to_str()), std::fs::read_to_string(&path)) {
            out.push(ThemeFile { file: file.to_string(), text });
        }
    }
    out.sort_by(|a, b| a.file.cmp(&b.file));
    Ok(out)
}

#[tauri::command]
pub fn theme_write(file: String, text: String) -> Result<(), String> {
    if !valid(&file) {
        return Err(format!("not a theme file name: {file}"));
    }
    let d = dir()?;
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    let tmp = d.join(format!("{file}.tmp"));
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, d.join(&file)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn theme_remove(file: String) -> Result<(), String> {
    if !valid(&file) {
        return Err(format!("not a theme file name: {file}"));
    }
    match std::fs::remove_file(dir()?.join(&file)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::valid;

    #[test]
    fn names() {
        assert!(valid("tokyo-night-mine.json"));
        assert!(!valid("../x.json"));
        assert!(!valid("a/b.json"));
        assert!(!valid("Nord.json"));
        assert!(!valid(".json"));
        assert!(!valid("x.txt"));
    }
}
