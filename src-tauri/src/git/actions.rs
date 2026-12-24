//! The git window's Actions tab: GitHub Actions runs, jobs and logs, read and changed through
//! `gh api` in the repo folder on the project's host. Reads pass the last ETag back, so an
//! unchanged answer is a 304: no body, and nothing off GitHub's rate limit. The JSON is cut down
//! by gh's own `--jq` before it leaves the host. The model is src/modules/git/runs.ts.

use serde::Serialize;
use serde_json::Value;

use super::{blocking, exec, multi};

#[derive(Debug, Serialize)]
pub struct Page {
    /// Sent back with the next read of the same page.
    pub etag: Option<String>,
    /// None: nothing changed since the ETag passed in.
    pub body: Option<Value>,
}

const RUNS_JQ: &str = "{runs:[.workflow_runs[]|{id,name,number:.run_number,attempt:.run_attempt,status,conclusion,event,\
branch:.head_branch,sha:.head_sha,title:.display_title,started:.run_started_at,updated:.updated_at,url:.html_url,path,workflow:.workflow_id}]}";

const JOBS_JQ: &str = "{jobs:[.jobs[]|{id,name,status,conclusion,started:.started_at,completed:.completed_at,url:.html_url,\
steps:[.steps[]?|{name,number,status,conclusion,started:.started_at,completed:.completed_at}]}]}";

const WORKFLOWS_JQ: &str = r#"[.workflows[]|select(.state=="active")|{id,name,path,url:.html_url}]"#;

/// Split `gh api -i` output into its ETag and body. A login shell may print above the headers.
fn parse_page(out: &str) -> Result<Page, String> {
    let start = out.find("HTTP/").ok_or("gh returned no response")?;
    let out = &out[start..];
    let (head, body) = out
        .split_once("\r\n\r\n")
        .or_else(|| out.split_once("\n\n"))
        .ok_or("gh returned no body")?;
    let etag = head.lines().find_map(|l| {
        let (k, v) = l.split_once(':')?;
        k.trim().eq_ignore_ascii_case("etag").then(|| v.trim().to_string())
    });
    let body = serde_json::from_str(body.trim()).map_err(|e| format!("gh returned something that isn't JSON: {e}"))?;
    Ok(Page { etag, body: Some(body) })
}

/// Whether gh failed on a 304. With `--jq` it says so only by finding no JSON in the empty body.
fn unchanged(err: &str) -> bool {
    err.contains("HTTP 304") || err.contains("unexpected end of JSON input")
}

/// GET `endpoint` with the last ETag; a 304 (gh exits 1 on it) is a page with no body.
fn get(host: &str, path: &str, endpoint: &str, jq: &str, etag: Option<String>) -> Result<Page, String> {
    let header = etag.as_ref().map(|e| format!("If-None-Match: {e}"));
    let mut args = vec!["api", "-i", endpoint, "--jq", jq];
    if let Some(h) = &header {
        args.extend(["-H", h.as_str()]);
    }
    match exec(host, path, "gh", &args, None) {
        Ok(out) => parse_page(&out),
        Err(e) if header.is_some() && unchanged(&e) => Ok(Page { etag, body: None }),
        Err(e) => Err(e),
    }
}

/// `s` as a query value: anything but unreserved characters is percent-encoded.
fn query(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// The repo's newest runs, all of them or one branch's.
#[tauri::command]
pub async fn gh_runs(host: String, path: String, branch: Option<String>, etag: Option<String>) -> Result<Page, String> {
    blocking(move || {
        let of = branch.map(|b| format!("&branch={}", query(&b))).unwrap_or_default();
        get(&host, &path, &format!("repos/{{owner}}/{{repo}}/actions/runs?per_page=30{of}"), RUNS_JQ, etag)
    })
    .await
}

/// The jobs and steps of a run's latest attempt.
#[tauri::command]
pub async fn gh_run_jobs(host: String, path: String, run: u64, etag: Option<String>) -> Result<Page, String> {
    blocking(move || get(&host, &path, &format!("repos/{{owner}}/{{repo}}/actions/runs/{run}/jobs?per_page=100"), JOBS_JQ, etag)).await
}

/// A finished job's log, as GitHub stores it (GitHub has none until the job ends).
#[tauri::command]
pub async fn gh_job_log(host: String, path: String, job: u64) -> Result<String, String> {
    blocking(move || exec(&host, &path, "gh", &["api", &format!("repos/{{owner}}/{{repo}}/actions/jobs/{job}/logs")], None)).await
}

/// Re-run a run (all of it, or its failed jobs), or cancel it.
#[tauri::command]
pub async fn gh_run_do(host: String, path: String, run: u64, action: String) -> Result<(), String> {
    let verb = match action.as_str() {
        "rerun" => "rerun",
        "rerun-failed" => "rerun-failed-jobs",
        "cancel" => "cancel",
        _ => return Err(format!("unknown run action {action}")),
    };
    blocking(move || exec(&host, &path, "gh", &["api", "-X", "POST", &format!("repos/{{owner}}/{{repo}}/actions/runs/{run}/{verb}")], None).map(|_| ())).await
}

#[derive(Debug, Serialize)]
pub struct WorkflowFile {
    pub id: u64,
    pub name: String,
    pub path: String,
    pub url: String,
    /// The file at `at`; None when that commit doesn't have it (or isn't fetched).
    pub text: Option<String>,
}

/// The repo's active workflows, each with its file as it is at `at` (a branch or commit).
#[tauri::command]
pub async fn gh_workflows(host: String, path: String, at: String) -> Result<Vec<WorkflowFile>, String> {
    blocking(move || {
        let out = exec(&host, &path, "gh", &["api", "repos/{owner}/{repo}/actions/workflows?per_page=100", "--jq", WORKFLOWS_JQ], None)?;
        // A login shell may print above the JSON.
        let list: Value = serde_json::from_str(out.find('[').map_or("[]", |i| &out[i..]).trim()).map_err(|e| e.to_string())?;
        let field = |w: &Value, k: &str| w.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
        let mut files: Vec<WorkflowFile> = list
            .as_array()
            .into_iter()
            .flatten()
            .map(|w| WorkflowFile { id: w.get("id").and_then(Value::as_u64).unwrap_or(0), name: field(w, "name"), path: field(w, "path"), url: field(w, "url"), text: None })
            .collect();
        let sets: Vec<Vec<String>> = files.iter().map(|f| show_args(&at, &f.path)).collect();
        let sets: Vec<Vec<&str>> = sets.iter().map(|s| s.iter().map(String::as_str).collect()).collect();
        let cmds: Vec<&[&str]> = sets.iter().map(Vec::as_slice).collect();
        if !cmds.is_empty() {
            for (f, text) in files.iter_mut().zip(multi(&host, &path, &cmds)?) {
                f.text = text.ok();
            }
        }
        Ok(files)
    })
    .await
}

fn show_args(at: &str, file: &str) -> Vec<String> {
    vec!["show".into(), "--end-of-options".into(), format!("{at}:{file}")]
}

/// A workflow file as it was at a run's commit, for the job graph; None when it isn't here.
#[tauri::command]
pub async fn git_file_at(host: String, path: String, at: String, file: String) -> Result<Option<String>, String> {
    blocking(move || {
        let args = show_args(&at, &file);
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        Ok(exec(&host, &path, "git", &args, None).ok())
    })
    .await
}

/// Start a workflow on a branch (`workflow_dispatch`).
#[tauri::command]
pub async fn gh_workflow_run(host: String, path: String, id: u64, branch: String) -> Result<(), String> {
    blocking(move || exec(&host, &path, "gh", &["workflow", "run", &id.to_string(), &format!("--ref={branch}")], None).map(|_| ())).await
}

/// The tracked files a path in a log can mean: a job runs a compiler in a subfolder, so
/// `src/main.rs` may be `src-tauri/src/main.rs`.
#[tauri::command]
pub async fn git_find_file(host: String, path: String, file: String) -> Result<Vec<String>, String> {
    blocking(move || {
        let out = exec(&host, &path, "git", &["ls-files", "-z", "--", &format!(":(glob)**/{file}")], None)?;
        Ok(out.split('\0').filter(|f| !f.is_empty()).map(String::from).collect())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_is_its_etag_and_body_under_any_login_noise() {
        let p = parse_page("Welcome!\nHTTP/2.0 200 OK\r\nEtag: W/\"ab\"\r\nServer: x\r\n\r\n{\"runs\":[]}\n").unwrap();
        assert_eq!(p.etag.as_deref(), Some("W/\"ab\""));
        assert_eq!(p.body, Some(serde_json::json!({ "runs": [] })));
        assert!(parse_page("nothing").is_err());
    }

    #[test]
    fn a_304_is_told_from_other_failures() {
        assert!(unchanged("gh: HTTP 304") && unchanged("unexpected end of JSON input"));
        assert!(!unchanged("gh: Not Found (HTTP 404)"));
    }

    #[test]
    fn a_branch_is_escaped_in_the_query() {
        assert_eq!(query("feat/a b&c"), "feat%2Fa%20b%26c");
    }
}
