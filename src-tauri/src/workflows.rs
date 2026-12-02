//! Workflows, beside state.json: templates in `<app_config_dir>/workflows/<name>.json`, and each
//! project's own copies in `workflows/projects/<repo-id>/<name>.json`. The shape is owned by the
//! frontend (workflow.ts); Rust lists, loads, saves and deletes the text by name.

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

use crate::shared::spawn::{expand_home, remote_path, sq};
use crate::shared::store::write_durably;
use crate::shared::{envssh, remote};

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

/// A program name Check setup may ask about. It goes into a command line, so nothing a shell reads.
fn program_ok(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 80
        && name.starts_with(|c: char| c.is_ascii_alphanumeric())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || "._+-".contains(c))
}

const MISSING: &str = "tri-missing:";
const CHECKED: &str = "tri-checked";

fn sh_script(programs: &[String]) -> String {
    let mut s: String = programs.iter().map(|p| format!("command -v {p} >/dev/null 2>&1 || echo {MISSING}{p}; ")).collect();
    s.push_str(&format!("echo {CHECKED}"));
    s
}

#[cfg_attr(not(windows), allow(dead_code))]
fn ps_script(programs: &[String]) -> String {
    let mut s: String = programs
        .iter()
        .map(|p| format!("if (-not (Get-Command '{p}' -ErrorAction SilentlyContinue)) {{ Write-Output '{MISSING}{p}' }}; "))
        .collect();
    s.push_str(&format!("Write-Output '{CHECKED}'"));
    s
}

/// The missing ones in a check's output. Without its last line the check didn't finish, so "none
/// missing" can't be believed. A shell's startup files may print around it.
fn parse_missing(out: &str) -> Result<Vec<String>, String> {
    if !out.lines().any(|l| l.trim() == CHECKED) {
        return Err("the check didn't finish".into());
    }
    Ok(out.lines().filter_map(|l| l.trim().strip_prefix(MISSING)).map(str::to_owned).collect())
}

fn missing_programs(host: &str, path: &str, programs: &[String]) -> Result<Vec<String>, String> {
    if let Some(bad) = programs.iter().find(|p| !program_ok(p)) {
        return Err(format!("invalid program name: {bad}"));
    }
    let mut cmd = if matches!(host, "" | "local") {
        let dir = expand_home(path);
        if !Path::new(&dir).is_dir() {
            return Err(format!("the folder {path} doesn't exist"));
        }
        // The same shell a shell node runs in, with its startup files, so PATH is the same.
        #[cfg(windows)]
        let mut c = {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            let mut c = std::process::Command::new("powershell");
            c.args(["-NoLogo", "-NonInteractive", "-Command", &ps_script(programs)]).creation_flags(CREATE_NO_WINDOW);
            c
        };
        #[cfg(not(windows))]
        let mut c = {
            let mut c = std::process::Command::new(std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into()));
            c.args(["-lc", &sh_script(programs)]);
            c
        };
        c.current_dir(dir).stdin(std::process::Stdio::null());
        c
    } else {
        envssh::check(host)?;
        let inner = format!("cd {} && {{ {}; }}", remote_path(path), sh_script(programs));
        remote::command(host, &format!("exec \"${{SHELL:-/bin/sh}}\" -lc {}", sq(&inner)))
    };
    let out = cmd.output().map_err(|e| e.to_string())?;
    parse_missing(&String::from_utf8_lossy(&out.stdout)).map_err(|e| {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        if err.is_empty() { e } else { err }
    })
}

/// Which of `programs` a shell in the project can't find. Starts none of them.
#[tauri::command]
pub async fn workflow_programs(host: String, path: String, programs: Vec<String>) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || missing_programs(&host, &path, &programs)).await.map_err(|e| e.to_string())?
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

    #[test]
    fn finds_missing_programs_and_refuses_anything_else() {
        let here = std::env::temp_dir();
        let got = missing_programs("local", &here.to_string_lossy(), &["git".into(), "tri-no-such-program".into()]).unwrap();
        assert_eq!(got, ["tri-no-such-program"]);
        for bad in ["", "-x", "a b", "a;b", "a'b", "$x", "a/b"] {
            assert!(missing_programs("local", &here.to_string_lossy(), &[bad.to_string()]).is_err(), "{bad:?} should be refused");
        }
    }

    #[test]
    fn a_check_that_stopped_early_is_an_error() {
        assert_eq!(parse_missing("hello\r\ntri-missing:jq\r\ntri-checked\r\n").unwrap(), ["jq"]);
        assert!(parse_missing("hello\n").is_err());
        assert!(sh_script(&["jq".into()]).ends_with("echo tri-checked"));
    }
}
