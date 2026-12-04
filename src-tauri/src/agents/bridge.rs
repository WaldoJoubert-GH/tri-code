//! What agents run: this same executable, started by main.rs in one of two small modes.
//!
//! `--mcp` is an MCP server over stdio that passes each message to the app's own (mcp.rs), for agents
//! that can't be given a changing address, such as pi, or claude typed in a shell. `--session-hook` is
//! Claude's SessionStart hook: it reports the session id so the tab can reopen the conversation.
//! Both read the terminal's TRICODE_URL and TRICODE_TOKEN.
//!
//! On Windows a running exe can't be replaced, so agents run a copy (`agent_exe`), or every update
//! would fail while one is open. Its path never changes, since agents' configs hold it.

use std::io::{BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::agents::mcp;

/// The copy's name, without `.exe`.
const COPY: &str = "tri-code-agent";

/// Whether this process is the agents' copy, which is never the app itself.
pub fn is_agent_copy() -> bool {
    std::env::current_exe().is_ok_and(|p| p.file_stem().is_some_and(|s| s == COPY))
}

/// The terminal's address and token, when this runs in a tri-code terminal.
fn terminal() -> Option<(String, String)> {
    let get = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
    Some((get("TRICODE_URL")?, get("TRICODE_TOKEN")?))
}

/// Never through a proxy: the address is this machine's, and the token is not for anyone else.
fn http(timeout: Option<Duration>) -> ureq::Agent {
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .proxy(None)
        .timeout_connect(Some(Duration::from_secs(5)))
        .timeout_global(timeout)
        .build()
        .into()
}

fn post(agent: &ureq::Agent, url: &str, token: &str, body: &str) -> Result<String, String> {
    let mut res = agent
        .post(url)
        .header("authorization", &format!("Bearer {token}"))
        .header("content-type", "application/json")
        .send(body)
        .map_err(|e| format!("tri-code isn't answering: {e}"))?;
    res.body_mut().read_to_string().map_err(|e| e.to_string())
}

/// Outside a tri-code terminal: a working server with no tools, rather than one that failed to start.
fn no_tools(msg: &Value) -> Value {
    let id = &msg["id"];
    match msg["method"].as_str().unwrap_or_default() {
        "initialize" => mcp::result(id, mcp::initialized(&msg["params"], "Not in a tri-code terminal, so there are no tools here.")),
        "ping" => mcp::result(id, json!({})),
        "tools/list" => mcp::result(id, json!({ "tools": [] })),
        _ => mcp::error(id, -32601, "not in a tri-code terminal"),
    }
}

/// The answer to one line from the agent, or `None` for one that gets none.
fn reply(line: &str, send: impl Fn(&str) -> Result<String, String>, inside: bool) -> Option<String> {
    let Ok(msg) = serde_json::from_str::<Value>(line) else {
        return Some(mcp::error(&Value::Null, -32700, "parse error").to_string());
    };
    let id = msg.get("id")?;
    if !inside {
        return Some(no_tools(&msg).to_string());
    }
    match send(line) {
        // The answer must be one line; it is re-written from its JSON to be sure.
        Ok(body) => match serde_json::from_str::<Value>(&body) {
            Ok(v) => Some(v.to_string()),
            Err(_) if body.trim().is_empty() => None,
            Err(_) => Some(mcp::error(id, -32603, "tri-code's answer wasn't JSON").to_string()),
        },
        Err(e) => Some(mcp::error(id, -32603, &e).to_string()),
    }
}

/// `--mcp`. Each message gets a thread, so a long wait_for doesn't hold up the others.
pub fn run_mcp() {
    let at = terminal();
    let agent = http(None);
    std::thread::scope(|s| {
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            if line.trim().is_empty() {
                continue;
            }
            let (at, agent) = (&at, &agent);
            s.spawn(move || {
                let send = |body: &str| match at {
                    Some((url, token)) => post(agent, &format!("{url}/mcp"), token, body),
                    None => Err("not in a tri-code terminal".into()),
                };
                if let Some(out) = reply(&line, send, at.is_some()) {
                    let mut o = std::io::stdout().lock();
                    let _ = writeln!(o, "{out}").and_then(|()| o.flush());
                }
            });
        }
    });
}

/// `--session-hook`. A failure must never get in Claude's way, so it is quiet.
pub fn run_session_hook() {
    let mut input = String::new();
    let _ = std::io::stdin().read_to_string(&mut input);
    let id = serde_json::from_str::<Value>(&input).ok().and_then(|v| v["session_id"].as_str().map(str::to_string));
    if let (Some((url, token)), Some(id)) = (terminal(), id) {
        let body = json!({ "kind": "claude", "id": id }).to_string();
        let _ = post(&http(Some(Duration::from_secs(3))), &format!("{url}/v1/session"), &token, &body);
    }
}

/// Where the executable agents run is, whether or not it has been copied there yet.
pub fn agent_exe_path(app: &AppHandle) -> Result<PathBuf, String> {
    if cfg!(windows) {
        return app.path().app_local_data_dir().map(|d| d.join("agent").join(format!("{COPY}.exe"))).map_err(|e| e.to_string());
    }
    // An AppImage runs from a mount that is different each time; the file itself stays put.
    match std::env::var_os("APPIMAGE") {
        Some(p) if !p.is_empty() => Ok(PathBuf::from(p)),
        _ => std::env::current_exe().map_err(|e| format!("can't find tri-code's exe: {e}")),
    }
}

/// The executable agents run, copied from this build if it isn't there or is another build's.
pub fn agent_exe(app: &AppHandle) -> Result<PathBuf, String> {
    let target = agent_exe_path(app)?;
    if cfg!(windows) {
        static COPYING: Mutex<()> = Mutex::new(());
        let _one = COPYING.lock().unwrap_or_else(|e| e.into_inner());
        let current = std::env::current_exe().map_err(|e| e.to_string())?;
        refresh(&current, &target).map_err(|e| format!("{}: {e}", target.display()))?;
    }
    Ok(target)
}

/// A build's size and time, which a copy keeps.
fn stamp(p: &Path) -> Option<(u64, std::time::SystemTime)> {
    let m = std::fs::metadata(p).ok()?;
    Some((m.len(), m.modified().ok()?))
}

/// Copies `current` over `target`. A running copy can be renamed but not replaced, so it is moved
/// aside, and removed by a later refresh once nothing runs it.
fn refresh(current: &Path, target: &Path) -> std::io::Result<()> {
    if stamp(current).is_some() && stamp(current) == stamp(target) {
        return Ok(());
    }
    let dir = target.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(dir)?;
    for old in std::fs::read_dir(dir)?.flatten() {
        if old.path().extension().is_some_and(|e| e == "old") {
            let _ = std::fs::remove_file(old.path());
        }
    }
    let tmp = target.with_extension("tmp");
    std::fs::copy(current, &tmp)?;
    if target.exists() {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or_default();
        std::fs::rename(target, target.with_extension(format!("{now}.old")))?;
    }
    std::fs::rename(&tmp, target)
}

#[cfg(test)]
mod tests {
    use super::*;

    const CALL: &str = r#"{"jsonrpc":"2.0","id":7,"method":"tools/list"}"#;

    fn json_of(s: Option<String>) -> Value {
        serde_json::from_str(&s.unwrap()).unwrap()
    }

    #[test]
    fn outside_a_terminal_it_is_a_server_with_no_tools() {
        let r = json_of(reply(CALL, |_| panic!("nothing is sent"), false));
        assert_eq!((&r["id"], &r["result"]["tools"]), (&json!(7), &json!([])));
        let call = r#"{"id":8,"method":"tools/call","params":{"name":"read"}}"#;
        assert!(json_of(reply(call, |_| panic!("nothing is sent"), false))["error"].is_object());
    }

    #[test]
    fn an_answer_is_passed_back_on_one_line() {
        let out = reply(CALL, |_| Ok("{\n \"id\": 7,\n \"result\": {}\n}".into()), true).unwrap();
        assert!(!out.contains('\n'));
    }

    #[test]
    fn a_closed_app_is_an_error_for_that_call() {
        let r = json_of(reply(CALL, |_| Err("gone".into()), true));
        assert_eq!((&r["id"], &r["error"]["message"]), (&json!(7), &json!("gone")));
    }

    #[test]
    fn notifications_get_no_answer_and_noise_gets_a_parse_error() {
        assert!(reply(r#"{"method":"notifications/initialized"}"#, |_| Ok(String::new()), true).is_none());
        assert_eq!(json_of(reply("nope", |_| Ok(String::new()), true))["error"]["code"], -32700);
    }

    #[test]
    fn a_new_build_replaces_the_copy_at_the_same_path() {
        let dir = std::env::temp_dir().join(format!("tri-bridge-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (cur, target) = (dir.join("app.exe"), dir.join("agent").join("copy.exe"));
        std::fs::write(&cur, "one").unwrap();
        refresh(&cur, &target).unwrap();
        std::fs::write(&cur, "second").unwrap();
        refresh(&cur, &target).unwrap();
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "second");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
