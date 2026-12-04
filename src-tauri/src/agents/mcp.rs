//! tri-code's own MCP server: `POST /mcp` on the agent-windows endpoint, as streamable HTTP with plain
//! JSON answers and no sessions, so an agent carries on after the app restarts. Claude connects to it
//! directly (resume.rs); other agents through `--mcp` (bridge.rs).
//!
//! The tools are the endpoint's own handlers (agent_windows.rs), with the same token and scope. A
//! caller the app doesn't know yet (its tab attaches a moment after a restart) still gets the tool
//! list, which is nothing secret: a 401 there would make Claude ask for a sign-in. Its calls fail.

use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use crate::agents::agent_windows::{self as windows, AgentWindows, Context, OutputQuery, Reply, WaitBody};

const INSTRUCTIONS: &str = "When the user asks to create or work in a worktree, call create_worktree here first, not EnterWorktree with a name or git worktree add, then do what its answer says. That keeps the worktree in tri-code's sidebar with the repo's setup, and this window with it.";

/// What the server tells an agent as it connects: how to make a worktree, and where it is.
fn instructions(c: Option<&Context>) -> String {
    let Some(c) = c else { return INSTRUCTIONS.into() };
    let mut out = String::new();
    if c.git {
        out.push_str(INSTRUCTIONS);
        out.push(' ');
    }
    if let Some((name, path)) = &c.project {
        out.push_str(&format!("This terminal is in the tri-code project \"{name}\" at {path}. "));
    }
    out.push_str(&commands(c));
    out
}

/// Agents read the tool list once, as they connect, so this says when it was true.
fn commands(c: &Context) -> String {
    if c.commands.is_empty() {
        return "No Command was allowed for agents when you connected; the user allows one with Agent in the Commands window.".into();
    }
    let names: Vec<String> = c.commands.iter().map(|n| format!("\"{n}\"")).collect();
    format!("Commands open_window could open when you connected: {}.", names.join(", "))
}

/// The tools, fitted to the caller's project. workflow_return is always here: a Workflow can start in
/// a window whose agent has already read the list.
fn tools(c: Option<&Context>) -> Vec<Value> {
    let window = json!({ "type": "string", "description": "The window id, from open_window or list_windows." });
    let allowed = c.map(|c| format!(" {}", commands(c))).unwrap_or_default();
    let mut tools = vec![
        json!({
            "name": "open_window",
            "description": format!("Open a terminal window in this project from one of its Commands that is allowed for agents, such as a dev server. Returns the window id. The window runs in the project folder.{allowed}"),
            "inputSchema": { "type": "object", "properties": { "command": { "type": "string", "description": "The Command's name, as the Commands window shows it." } }, "required": ["command"] },
        }),
        json!({
            "name": "list_windows",
            "description": "List the terminal windows of this project, including this one.",
            "inputSchema": { "type": "object", "properties": {} },
        }),
        json!({
            "name": "status",
            "description": "Show one window's name and who opened it.",
            "inputSchema": { "type": "object", "properties": { "window": window }, "required": ["window"] },
        }),
        json!({
            "name": "read",
            "description": "Read the last lines of a window's output.",
            "inputSchema": { "type": "object", "properties": { "window": window, "lines": { "type": "number", "description": "How many lines (default 40, max 2000)." } }, "required": ["window"] },
        }),
        json!({
            "name": "send",
            "description": "Type text into a window. Enter is pressed after it unless enter is false.",
            "inputSchema": { "type": "object", "properties": { "window": window, "text": { "type": "string" }, "enter": { "type": "boolean", "description": "Press Enter after the text (default true)." } }, "required": ["window", "text"] },
        }),
        json!({
            "name": "wait_for",
            "description": "Wait until a window prints text that contains the pattern, such as 'ready on', or until the timeout. Only output that arrives after the call counts.",
            "inputSchema": { "type": "object", "properties": { "window": window, "pattern": { "type": "string", "description": "Text to look for." }, "timeout_secs": { "type": "number", "description": "Seconds to wait (default 60, max 300)." } }, "required": ["window", "pattern"] },
        }),
        json!({
            "name": "close_window",
            "description": "Close a window that an agent opened. Windows the user opened are not closed by agents.",
            "inputSchema": { "type": "object", "properties": { "window": window }, "required": ["window"] },
        }),
    ];
    if c.is_none_or(|c| c.git) {
        tools.push(json!({
            "name": "create_worktree",
            "description": "Make a tri-code Worktree of this project (its folder, sidebar row and saved setup script) and move this window to it. Use it instead of EnterWorktree's name option or git worktree add when the user asks for a worktree. Afterwards, switch your working directory to the path it returns.",
            "inputSchema": { "type": "object", "properties": { "branch": { "type": "string", "description": "The branch name. A new branch gets the repo's branch prefix; an existing branch is checked out as it is." } }, "required": ["branch"] },
        }));
    }
    tools.push(json!({
        "name": "workflow_return",
        "description": "When a tri-code Workflow gave you a task, hand back your result when you are finished. Pass status \"done\" or \"blocked\" and the fields the task asked for.",
        "inputSchema": { "type": "object", "properties": { "result": { "type": "object", "description": "The JSON the task asked for, with a status.", "properties": { "status": { "type": "string", "enum": ["done", "blocked"] } }, "required": ["status"] } }, "required": ["result"] },
    }));
    tools
}

fn answer(r: Reply) -> Result<Value, String> {
    r.map(|j| j.0).map_err(|(_, j)| s(&j.0, "error").to_string())
}

fn body<T: DeserializeOwned>(args: &Value) -> Result<axum::Json<T>, String> {
    serde_json::from_value(args.clone()).map(axum::Json).map_err(|e| e.to_string())
}

fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or_default()
}

/// A whole number an agent may have written as 40 or 40.0.
fn num(args: &Value, key: &str) -> Option<u64> {
    args[key].as_f64().map(|n| n as u64)
}

fn window_id(args: &Value) -> Result<Path<String>, String> {
    args["window"].as_str().map(|w| Path(w.to_string())).ok_or_else(|| "window is missing".into())
}

fn worktree_text(r: &Value) -> String {
    let path = s(r, "path");
    let mut out = format!("Worktree on branch {} at {path}. This window has moved there in tri-code, but your working directory has not.\n", s(r, "branch"));
    if r["restart"] == json!(true) {
        out.push_str("tri-code restarts you in that folder, with this conversation, as soon as this turn ends. Don't call any more tools or edit anything: end your turn now with one short line.");
    } else {
        out.push_str(&format!("Claude: call EnterWorktree with path \"{path}\" now. If you already entered a worktree this session, call ExitWorktree with action \"keep\" first. Other agents: use that folder's full path for every file and command, because your process is still in the old folder."));
    }
    if let Some(setup) = r["setup"].as_str() {
        out.push_str(&format!("\nIts setup script is running in window {setup}. The window closes when it succeeds and stays open if it fails."));
    }
    out
}

async fn run(hub: Arc<AgentWindows>, headers: HeaderMap, name: &str, args: &Value) -> Result<String, String> {
    let hub = State(hub);
    match name {
        "open_window" => {
            let r = answer(windows::open(hub, headers, body(args)?).await)?;
            Ok(format!("opened {} as window {}", s(&r, "name"), s(&r, "window")))
        }
        "list_windows" => {
            let r = answer(windows::list(hub, headers).await)?;
            let lines: Vec<String> = r["windows"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|w| format!("{}  {}  (opened by {})", s(w, "window"), s(w, "name"), s(w, "by")))
                .collect();
            Ok(if lines.is_empty() { "no windows".into() } else { lines.join("\n") })
        }
        "status" => {
            let r = answer(windows::status(hub, headers, window_id(args)?).await)?;
            Ok(format!("{} · window {} · opened by {}", s(&r, "name"), s(&r, "window"), s(&r, "by")))
        }
        "read" => {
            let q = OutputQuery { lines: num(args, "lines").map(|n| n as usize) };
            let r = answer(windows::output(hub, headers, window_id(args)?, Query(q)).await)?;
            let out = s(&r, "output");
            Ok(if out.is_empty() { "(no output yet)".into() } else { out.into() })
        }
        "send" => {
            answer(windows::input(hub, headers, window_id(args)?, body(args)?).await)?;
            Ok("sent".into())
        }
        "wait_for" => {
            let b = WaitBody { pattern: s(args, "pattern").into(), timeout_secs: num(args, "timeout_secs") };
            let r = answer(windows::wait(hub, headers, window_id(args)?, axum::Json(b)).await)?;
            let matched = if r["matched"] == json!(true) { "matched" } else { "timed out without a match" };
            Ok(format!("{matched}\n{}", s(&r, "output")))
        }
        "close_window" => {
            answer(windows::close(hub, headers, window_id(args)?).await)?;
            Ok("closed".into())
        }
        "create_worktree" => answer(windows::worktree(hub, headers, body(args)?).await).map(|r| worktree_text(&r)),
        "workflow_return" => {
            answer(windows::workflow_return(hub, headers, body(args)?).await)?;
            Ok("tri-code has your result. End your turn now with one short line.".into())
        }
        other => Err(format!("unknown tool {other}")),
    }
}

/// A JSON-RPC answer.
pub fn result(id: &Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

pub fn error(id: &Value, code: i32, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

/// What a server answers to `initialize`, whether the app or the bridge outside a tri-code terminal.
pub fn initialized(params: &Value, instructions: &str) -> Value {
    json!({
        "protocolVersion": params["protocolVersion"].as_str().unwrap_or("2025-06-18"),
        "capabilities": { "tools": {} },
        "serverInfo": { "name": "tri-code", "version": env!("CARGO_PKG_VERSION") },
        "instructions": instructions,
    })
}

/// Everything but a tool call, which is the only part that does anything.
fn plain(msg: &Value, c: Option<&Context>) -> Value {
    let id = &msg["id"];
    match s(msg, "method") {
        "initialize" => result(id, initialized(&msg["params"], &instructions(c))),
        "ping" => result(id, json!({})),
        "tools/list" => result(id, json!({ "tools": tools(c) })),
        other => error(id, -32601, &format!("no method {other}")),
    }
}

pub async fn post(State(hub): State<Arc<AgentWindows>>, headers: HeaderMap, raw: Bytes) -> Response {
    let Ok(msg) = serde_json::from_slice::<Value>(&raw) else {
        return (StatusCode::BAD_REQUEST, axum::Json(error(&Value::Null, -32700, "parse error"))).into_response();
    };
    if !msg.is_object() {
        return (StatusCode::BAD_REQUEST, axum::Json(error(&Value::Null, -32600, "one message at a time"))).into_response();
    }
    // A notification, or an answer to a question this server never asks.
    if msg.get("id").is_none() || msg.get("method").is_none() {
        return StatusCode::ACCEPTED.into_response();
    }
    if s(&msg, "method") != "tools/call" {
        let c = hub.context(&headers);
        return axum::Json(plain(&msg, c.as_ref())).into_response();
    }
    let args = msg["params"].get("arguments").cloned().unwrap_or_else(|| json!({}));
    // A failed tool call is a result the agent can read, not a protocol error.
    let (text, failed) = match run(hub, headers, s(&msg["params"], "name"), &args).await {
        Ok(t) => (t, false),
        Err(e) => (e, true),
    };
    axum::Json(result(&msg["id"], json!({ "content": [{ "type": "text", "text": text }], "isError": failed }))).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn context(git: bool, commands: &[&str]) -> Context {
        Context { project: Some(("tri".into(), "C:/p/tri".into())), git, commands: commands.iter().map(|c| c.to_string()).collect() }
    }

    fn names(c: Option<&Context>) -> Vec<String> {
        tools(c).iter().map(|t| s(t, "name").to_string()).collect()
    }

    #[test]
    fn an_unknown_caller_still_gets_every_tool() {
        assert_eq!(names(None).len(), 9);
        let r = plain(&json!({ "id": 1, "method": "tools/list" }), None);
        assert_eq!(r["result"]["tools"].as_array().unwrap().len(), 9);
    }

    #[test]
    fn worktrees_are_only_offered_in_a_repo() {
        assert!(names(Some(&context(true, &[]))).contains(&"create_worktree".to_string()));
        let out = context(false, &[]);
        assert!(!names(Some(&out)).contains(&"create_worktree".to_string()));
        assert!(!instructions(Some(&out)).contains("create_worktree"));
    }

    #[test]
    fn the_project_and_its_commands_are_named() {
        let c = context(true, &["Dev server"]);
        let i = instructions(Some(&c));
        assert!(i.contains("\"tri\" at C:/p/tri") && i.contains("\"Dev server\"") && i.contains("create_worktree"));
        assert!(s(&tools(Some(&c))[0], "description").contains("\"Dev server\""));
    }

    #[test]
    fn initialize_speaks_the_callers_version_and_keeps_its_id() {
        let r = plain(&json!({ "id": "a", "method": "initialize", "params": { "protocolVersion": "2025-03-26" } }), None);
        assert_eq!((s(&r, "id"), s(&r["result"], "protocolVersion")), ("a", "2025-03-26"));
    }

    #[test]
    fn an_unknown_method_is_an_error() {
        assert_eq!(plain(&json!({ "id": 1, "method": "server/discover" }), None)["error"]["code"], -32601);
    }

    #[test]
    fn numbers_may_be_written_either_way() {
        assert_eq!(num(&json!({ "lines": 40 }), "lines"), Some(40));
        assert_eq!(num(&json!({ "lines": 40.0 }), "lines"), Some(40));
        assert_eq!(num(&json!({}), "lines"), None);
    }

    #[test]
    fn a_made_worktree_says_what_to_do_next() {
        let stay = worktree_text(&json!({ "path": "C:/w", "branch": "b", "setup": "t9", "restart": false }));
        assert!(stay.contains("EnterWorktree with path \"C:/w\"") && stay.contains("window t9"));
        assert!(worktree_text(&json!({ "path": "C:/w", "branch": "b", "setup": null, "restart": true })).contains("end your turn now"));
    }
}
