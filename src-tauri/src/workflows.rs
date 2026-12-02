//! Workflows, beside state.json: templates in `<app_config_dir>/workflows/<name>.json`, and each
//! project's own copies in `workflows/projects/<repo-id>/<name>.json`. The shape is owned by the
//! frontend (workflow.ts); Rust lists, loads, saves and deletes the text by name.

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

use crate::shared::store::write_durably;

/// A name or project id becomes part of a path, so it may only hold letters, digits, `-` and `_`.
fn valid(name: &str) -> bool {
    !name.is_empty() && name.len() <= 80 && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// The templates folder (`project` unset) or a project's folder under `projects/`.
fn dir_in(root: &Path, project: Option<&str>) -> Result<PathBuf, String> {
    let d = match project {
        None => root.to_path_buf(),
        Some(p) if valid(p) => root.join("projects").join(p),
        Some(p) => return Err(format!("invalid project id: {p}")),
    };
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d)
}

fn dir(app: &AppHandle, project: Option<&str>) -> Result<PathBuf, String> {
    dir_in(&app.path().app_config_dir().map_err(|e| e.to_string())?.join("workflows"), project)
}

fn file_in(dir: &Path, name: &str) -> Result<PathBuf, String> {
    if !valid(name) {
        return Err(format!("invalid workflow name: {name}"));
    }
    Ok(dir.join(format!("{name}.json")))
}

fn list_in(dir: &Path) -> Result<Vec<String>, String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .map_err(|e| e.to_string())?
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|e| e.file_name().to_str()?.strip_suffix(".json").map(str::to_owned))
        .filter(|n| valid(n))
        .collect();
    names.sort_by_key(|n| n.to_lowercase());
    Ok(names)
}

fn load_in(dir: &Path, name: &str) -> Result<Option<String>, String> {
    match std::fs::read_to_string(file_in(dir, name)?) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn delete_in(dir: &Path, name: &str) -> Result<(), String> {
    match std::fs::remove_file(file_in(dir, name)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// Every workflow's name, A to Z: the templates, or one project's.
#[tauri::command]
pub fn workflows_list(app: AppHandle, project: Option<String>) -> Result<Vec<String>, String> {
    list_in(&dir(&app, project.as_deref())?)
}

#[tauri::command]
pub fn workflow_load(app: AppHandle, project: Option<String>, name: String) -> Result<Option<String>, String> {
    load_in(&dir(&app, project.as_deref())?, &name)
}

#[tauri::command]
pub fn workflow_save(app: AppHandle, project: Option<String>, name: String, json: String) -> Result<(), String> {
    write_durably(&file_in(&dir(&app, project.as_deref())?, &name)?, &json)
}

#[tauri::command]
pub fn workflow_delete(app: AppHandle, project: Option<String>, name: String) -> Result<(), String> {
    delete_in(&dir(&app, project.as_deref())?, &name)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("tri-workflows-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn saves_lists_loads_and_deletes() {
        let d = tmp("round");
        write_durably(&file_in(&d, "fix-tests").unwrap(), r#"{"name":"fix-tests"}"#).unwrap();
        write_durably(&file_in(&d, "Alpha").unwrap(), "{}").unwrap();
        std::fs::write(d.join("notes.txt"), "").unwrap();
        assert_eq!(list_in(&d).unwrap(), ["Alpha", "fix-tests"]);
        assert_eq!(load_in(&d, "fix-tests").unwrap().as_deref(), Some(r#"{"name":"fix-tests"}"#));
        delete_in(&d, "fix-tests").unwrap();
        delete_in(&d, "fix-tests").unwrap();
        assert_eq!(load_in(&d, "fix-tests").unwrap(), None);
    }

    #[test]
    fn a_project_keeps_its_own_beside_the_templates() {
        let root = tmp("scoped");
        let templates = dir_in(&root, None).unwrap();
        let mine = dir_in(&root, Some("p1")).unwrap();
        write_durably(&file_in(&templates, "t").unwrap(), "{}").unwrap();
        write_durably(&file_in(&mine, "t").unwrap(), r#"{"mine":1}"#).unwrap();
        // The projects/ folder isn't listed as a template.
        assert_eq!(list_in(&templates).unwrap(), ["t"]);
        assert_eq!(load_in(&mine, "t").unwrap().as_deref(), Some(r#"{"mine":1}"#));
        assert_eq!(load_in(&templates, "t").unwrap().as_deref(), Some("{}"));
    }

    #[test]
    fn a_name_or_project_cannot_leave_the_folder() {
        let d = tmp("names");
        for bad in ["", "../state", "a/b", "a\\b", "a.b", "con:"] {
            assert!(file_in(&d, bad).is_err(), "{bad:?} should be refused");
            assert!(bad.is_empty() || dir_in(&d, Some(bad)).is_err(), "project {bad:?} should be refused");
        }
        assert!(file_in(&d, "issue_to-merge2").is_ok());
    }
}
