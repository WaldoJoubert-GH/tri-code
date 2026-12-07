//! Agent windows: an agent in a tri-code terminal opens, reads, types into and closes terminal
//! windows of its own project or worktree, through tri-code's MCP server (mcp.rs). The `/v1` routes are
//! the same calls as plain HTTP; agents started by an older tri-code still use them.
//!
//! A loopback endpoint on 127.0.0.1 serves the calls. Every terminal gets its own token in
//! `TRICODE_TOKEN` when it starts, and the token names the window it belongs to. So a caller
//! sees the windows of its own project and nothing else; the request can't widen that.
//!
//! Which Commands an agent may open is the Agent toggle in the Commands Window. The webview
//! pushes that list here (`agent_allowed`) and checks it again when the window is made. Opening
//! and closing tabs is the webview's job: this module emits an event, and the webview's own spawn
//! of the PTY completes an open.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::Router;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::routing::get;
use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter};
use tokio::sync::oneshot;

use crate::terminal::pty::Ptys;

/// The endpoint's first choice of port.
const PORT: u16 = 7521;
/// Tried in order when PORT is taken, such as by another tri-code running beside this one.
const SPARE_PORTS: std::ops::RangeInclusive<u16> = 7531..=7539;
/// The port this app really listens on, set once by `serve`. Unset: it has none.
static BOUND: OnceLock<u16> = OnceLock::new();

/// A debug build can take another port with `TRICODE_AGENT_PORT`, to run beside the installed app.
fn port() -> u16 {
    let chosen = if cfg!(debug_assertions) { std::env::var("TRICODE_AGENT_PORT").ok().and_then(|p| p.parse().ok()) } else { None };
    chosen.unwrap_or(PORT)
}

/// The address every terminal is told in `TRICODE_URL`: this app's own, or "" when it has none. Never
/// a port it failed to get, since whatever has that one would be sent the terminal's token.
pub fn url() -> String {
    BOUND.get().map(|p| format!("http://127.0.0.1:{p}")).unwrap_or_default()
}

/// Listens on the first of `ports` that is free.
fn listen_on(ports: impl IntoIterator<Item = u16>) -> std::io::Result<std::net::TcpListener> {
    let mut last = std::io::Error::other("no port to try");
    for p in ports {
        match std::net::TcpListener::bind(("127.0.0.1", p)) {
            Ok(l) => return Ok(l),
            Err(e) => last = e,
        }
    }
    Err(last)
}

const OPEN_TIMEOUT: Duration = Duration::from_secs(10);
/// `git worktree add` checks out the whole tree, which takes a while in a big repo.
const WORKTREE_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_WAIT: Duration = Duration::from_secs(300);
/// A tool the webview runs (agenttools.ts): an issue it creates on Plane or GitHub takes the longest.
const UI_TIMEOUT: Duration = Duration::from_secs(60);
const POLL: Duration = Duration::from_millis(200);
/// Lines of output a read or a wait returns.
const LINES: usize = 40;

/// The terminal that asked for a window, sent with its spawn. `by` is "agent" for a window an
/// agent opened, `req` the open request that waits for this spawn.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Owner {
    pub project: String,
    pub tab: String,
    pub name: String,
    #[serde(default)]
    pub by: Option<String>,
    #[serde(default)]
    pub req: Option<String>,
}

/// A Command an agent may open in a project: what the webview pushes.
#[derive(Clone, Deserialize)]
pub struct Allowed {
    pub id: String,
    pub name: String,
}

#[derive(Clone)]
pub struct Window {
    pub project: String,
    pub tab: String,
    pub pty: u32,
    pub name: String,
    pub token: String,
    pub by_agent: bool,
}

/// A project agents can be in: what the webview pushes.
#[derive(Clone, Deserialize)]
pub struct ProjectInfo {
    pub name: String,
    pub path: String,
}

/// What an agent is told about where it is (mcp.rs).
pub struct Context {
    /// Its project's name and folder.
    pub project: Option<(String, String)>,
    /// The folder is in a git repo, or can't be looked at from here.
    pub git: bool,
    /// The Commands it may open.
    pub commands: Vec<String>,
}

/// The tools on offer beyond the built-in ones, and what the user switched off.
#[derive(Default)]
pub struct Catalog {
    pub ui: Vec<Value>,
    pub off: HashSet<String>,
}

/// Who a request comes from: the project and window its token belongs to.
pub struct Caller {
    pub project: String,
    pub tab: String,
}

/// The pure state: tokens, windows, the allowed Commands and the opens waiting to start.
#[derive(Default)]
pub struct Registry {
    /// token -> tab
    tokens: HashMap<String, String>,
    /// tab -> window
    windows: HashMap<String, Window>,
    /// project -> the Commands its agents may open
    allowed: HashMap<String, Vec<Allowed>>,
    projects: HashMap<String, ProjectInfo>,
    /// open requests waiting for their window to start
    pending: HashMap<String, oneshot::Sender<Result<String, String>>>,
    /// The tools the webview runs, as MCP tool specs (agenttools.ts pushes them).
    ui_tools: Vec<Value>,
    /// Tools the user switched off in Settings › Agents, by name, and switches such as "risky_commands".
    off: HashSet<String>,
}

impl Registry {
    pub fn set_allowed(&mut self, allowed: HashMap<String, Vec<Allowed>>) {
        self.allowed = allowed;
    }

    /// The names of the Commands agents may open in `project`.
    fn names(&self, project: &str) -> Vec<String> {
        self.allowed.get(project).into_iter().flatten().map(|a| a.name.clone()).collect()
    }

    /// The Command named `command` in `project`, matched by name without case.
    pub fn allowed(&self, project: &str, command: &str) -> Option<&Allowed> {
        let want = command.trim().to_lowercase();
        if want.is_empty() {
            return None;
        }
        self.allowed.get(project)?.iter().find(|a| a.name.trim().to_lowercase() == want)
    }

    pub fn issue(&mut self, o: &Owner, pty: u32, token: String) {
        if let Some(old) = self.windows.remove(&o.tab) {
            self.tokens.remove(&old.token);
        }
        self.tokens.insert(token.clone(), o.tab.clone());
        let window = Window {
            project: o.project.clone(),
            tab: o.tab.clone(),
            pty,
            name: o.name.clone(),
            token,
            by_agent: o.by.as_deref() == Some("agent"),
        };
        self.windows.insert(o.tab.clone(), window);
    }

    /// Forgets a window when its PTY exits. A tab that has since respawned keeps its new window.
    pub fn forget(&mut self, tab: &str, pty: u32) {
        if self.windows.get(tab).is_some_and(|w| w.pty == pty)
            && let Some(w) = self.windows.remove(tab)
        {
            self.tokens.remove(&w.token);
        }
    }

    pub fn set_tools(&mut self, tools: Vec<Value>, off: Vec<String>) {
        self.ui_tools = tools;
        self.off = off.into_iter().collect();
    }

    /// Whether the user has `tool` switched on. Anything not switched off is on.
    pub fn on(&self, tool: &str) -> bool {
        !self.off.contains(tool)
    }

    /// A tool the webview runs, by name.
    pub fn ui_tool(&self, name: &str) -> bool {
        self.ui_tools.iter().any(|t| t["name"] == name)
    }

    pub fn caller(&self, token: &str) -> Option<Caller> {
        let tab = self.tokens.get(token)?;
        let w = self.windows.get(tab)?;
        Some(Caller { project: w.project.clone(), tab: w.tab.clone() })
    }

    /// A window's tab moved to another project: its token now sees that project's windows.
    pub fn move_window(&mut self, tab: &str, project: &str) {
        if let Some(w) = self.windows.get_mut(tab) {
            w.project = project.to_string();
        }
    }

    /// A window the caller may see: one in its own project.
    pub fn window(&self, caller: &Caller, id: &str) -> Option<&Window> {
        self.windows.get(id).filter(|w| w.project == caller.project)
    }

    pub fn windows_of<'a>(&'a self, project: &'a str) -> impl Iterator<Item = &'a Window> + 'a {
        self.windows.values().filter(move |w| w.project == project)
    }

    pub fn park(&mut self, req: String, tx: oneshot::Sender<Result<String, String>>) {
        self.pending.insert(req, tx);
    }

    pub fn unpark(&mut self, req: &str) {
        self.pending.remove(req);
    }

    pub fn resolve(&mut self, req: &str, result: Result<String, String>) {
        if let Some(tx) = self.pending.remove(req) {
            let _ = tx.send(result);
        }
    }
}

pub struct AgentWindows {
    app: AppHandle,
    ptys: Arc<Ptys>,
    reg: Mutex<Registry>,
}

impl AgentWindows {
    pub fn new(app: AppHandle, ptys: Arc<Ptys>) -> Arc<Self> {
        Arc::new(Self { app, ptys, reg: Mutex::new(Registry::default()) })
    }

    pub fn issue(&self, o: &Owner, pty: u32, token: String) {
        self.reg.lock().unwrap().issue(o, pty, token);
    }

    pub fn forget(&self, tab: &str, pty: u32) {
        self.reg.lock().unwrap().forget(tab, pty);
    }

    pub fn resolve(&self, req: &str, result: Result<String, String>) {
        self.reg.lock().unwrap().resolve(req, result);
    }

    /// The tools the webview runs and the ones switched off, for the tool list (mcp.rs).
    pub fn catalog(&self) -> Catalog {
        let reg = self.reg.lock().unwrap();
        Catalog { ui: reg.ui_tools.clone(), off: reg.off.clone() }
    }

    pub fn is_ui_tool(&self, name: &str) -> bool {
        self.reg.lock().unwrap().ui_tool(name)
    }

    /// Where the caller is, or `None` for a token this app doesn't know.
    pub fn context(&self, headers: &HeaderMap) -> Option<Context> {
        let c = caller(self, headers).ok()?;
        let (project, commands) = {
            let reg = self.reg.lock().unwrap();
            (reg.projects.get(&c.project).map(|p| (p.name.clone(), p.path.clone())), reg.names(&c.project))
        };
        let git = project.as_ref().is_none_or(|(_, path)| in_repo(std::path::Path::new(path)));
        Some(Context { project, git, commands })
    }
}

/// A folder written from home (`~/x`) isn't looked at, and counts as one.
fn in_repo(path: &std::path::Path) -> bool {
    !path.is_absolute() || path.ancestors().any(|d| d.join(".git").exists())
}

/// 24 random bytes as hex: a window's token, or an open request's id.
pub fn new_token() -> String {
    let mut b = [0u8; 24];
    getrandom::getrandom(&mut b).expect("os random");
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// Plain text from PTY bytes: CSI, OSC and two-character escapes removed, carriage returns dropped.
pub fn plain(bytes: &[u8]) -> String {
    let s = String::from_utf8_lossy(bytes);
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\x1b' {
            out.push(c);
            continue;
        }
        match chars.peek() {
            // CSI: parameters, then a final byte from @ to ~.
            Some('[') => {
                chars.next();
                for n in chars.by_ref() {
                    if ('@'..='~').contains(&n) {
                        break;
                    }
                }
            }
            // OSC: up to BEL or ESC \.
            Some(']') => {
                chars.next();
                while let Some(n) = chars.next() {
                    if n == '\x07' {
                        break;
                    }
                    if n == '\x1b' {
                        chars.next();
                        break;
                    }
                }
            }
            Some(_) => {
                chars.next();
            }
            None => {}
        }
    }
    out.retain(|c| c != '\r');
    out
}

/// The last `n` lines of `text`, without trailing blank lines.
pub fn last_lines(text: &str, n: usize) -> String {
    let lines: Vec<&str> = text.trim_end().split('\n').collect();
    lines[lines.len().saturating_sub(n)..].join("\n")
}

/// The newest `fresh` bytes of `bytes`: what came after a point `fresh` bytes ago.
pub fn fresh(bytes: &[u8], fresh: u64) -> &[u8] {
    let n = usize::try_from(fresh).unwrap_or(usize::MAX).min(bytes.len());
    &bytes[bytes.len() - n..]
}

pub(super) type Reply = Result<axum::Json<Value>, (StatusCode, axum::Json<Value>)>;

fn fail(code: StatusCode, msg: impl Into<String>) -> (StatusCode, axum::Json<Value>) {
    (code, axum::Json(json!({ "error": msg.into() })))
}

fn caller(hub: &AgentWindows, headers: &HeaderMap) -> Result<Caller, (StatusCode, axum::Json<Value>)> {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .and_then(|t| hub.reg.lock().unwrap().caller(t))
        .ok_or_else(|| fail(StatusCode::UNAUTHORIZED, "not a tri-code terminal: TRICODE_TOKEN is missing or unknown"))
}

/// The caller, if `tool` is switched on in Settings › Agents. The tool list leaves out a tool that is off,
/// but an agent reads the list once, as it connects, so a call still has to be refused.
fn caller_for(hub: &AgentWindows, headers: &HeaderMap, tool: &str) -> Result<Caller, (StatusCode, axum::Json<Value>)> {
    let c = caller(hub, headers)?;
    if !hub.reg.lock().unwrap().on(tool) {
        return Err(fail(StatusCode::FORBIDDEN, off_message(tool)));
    }
    Ok(c)
}

pub fn off_message(tool: &str) -> String {
    format!("the user has switched off {tool} for agents in tri-code (Settings › Agents › Agent tools)")
}

fn window_of(hub: &AgentWindows, c: &Caller, id: &str) -> Result<Window, (StatusCode, axum::Json<Value>)> {
    hub.reg
        .lock()
        .unwrap()
        .window(c, id)
        .cloned()
        .ok_or_else(|| fail(StatusCode::NOT_FOUND, format!("no window {id} in this project")))
}

fn gone(_: String) -> (StatusCode, axum::Json<Value>) {
    fail(StatusCode::NOT_FOUND, "that window has closed")
}

#[derive(Deserialize)]
pub(super) struct OpenBody {
    command: String,
}

#[derive(Deserialize)]
pub(super) struct OutputQuery {
    pub lines: Option<usize>,
}

#[derive(Deserialize)]
pub(super) struct InputBody {
    text: String,
    #[serde(default = "yes")]
    enter: bool,
}

fn yes() -> bool {
    true
}

#[derive(Deserialize)]
pub(super) struct WaitBody {
    pub pattern: String,
    pub timeout_secs: Option<u64>,
}

pub(super) async fn list(State(hub): State<Arc<AgentWindows>>, headers: HeaderMap) -> Reply {
    let c = caller_for(&hub, &headers, "list_windows")?;
    let reg = hub.reg.lock().unwrap();
    let windows: Vec<Value> = reg
        .windows_of(&c.project)
        .map(|w| json!({ "window": w.tab, "name": w.name, "by": if w.by_agent { "agent" } else { "you" } }))
        .collect();
    Ok(axum::Json(json!({ "windows": windows })))
}

pub(super) async fn open(State(hub): State<Arc<AgentWindows>>, headers: HeaderMap, axum::Json(body): axum::Json<OpenBody>) -> Reply {
    let c = caller_for(&hub, &headers, "open_window")?;
    let (allowed, names) = {
        let reg = hub.reg.lock().unwrap();
        (reg.allowed(&c.project, &body.command).cloned(), reg.names(&c.project))
    };
    let Some(allowed) = allowed else {
        return Err(fail(
            StatusCode::FORBIDDEN,
            format!(
                "agents may not open “{}” here: the user can turn on Agent for it in the Commands window. Allowed now: {}",
                body.command.trim(),
                if names.is_empty() { "none".into() } else { names.join(", ") }
            ),
        ));
    };

    let req = new_token();
    let (tx, rx) = oneshot::channel();
    hub.reg.lock().unwrap().park(req.clone(), tx);
    let sent = hub.app.emit("agent-open", json!({ "req": req, "project": c.project, "agent": allowed.id }));
    if let Err(e) = sent {
        hub.reg.lock().unwrap().unpark(&req);
        return Err(fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()));
    }

    match tokio::time::timeout(OPEN_TIMEOUT, rx).await {
        Ok(Ok(Ok(tab))) => Ok(axum::Json(json!({ "window": tab, "name": allowed.name }))),
        Ok(Ok(Err(e))) => Err(fail(StatusCode::INTERNAL_SERVER_ERROR, e)),
        _ => {
            hub.reg.lock().unwrap().unpark(&req);
            Err(fail(StatusCode::GATEWAY_TIMEOUT, "the window did not start in time"))
        }
    }
}

pub(super) async fn status(State(hub): State<Arc<AgentWindows>>, headers: HeaderMap, Path(id): Path<String>) -> Reply {
    let c = caller_for(&hub, &headers, "status")?;
    let w = window_of(&hub, &c, &id)?;
    Ok(axum::Json(json!({ "window": w.tab, "name": w.name, "by": if w.by_agent { "agent" } else { "you" } })))
}

pub(super) async fn output(State(hub): State<Arc<AgentWindows>>, headers: HeaderMap, Path(id): Path<String>, Query(q): Query<OutputQuery>) -> Reply {
    let c = caller_for(&hub, &headers, "read")?;
    let w = window_of(&hub, &c, &id)?;
    let (bytes, _) = hub.ptys.snapshot(w.pty).map_err(gone)?;
    let n = q.lines.unwrap_or(LINES).clamp(1, 2000);
    Ok(axum::Json(json!({ "output": last_lines(&plain(&bytes), n) })))
}

pub(super) async fn input(State(hub): State<Arc<AgentWindows>>, headers: HeaderMap, Path(id): Path<String>, axum::Json(body): axum::Json<InputBody>) -> Reply {
    let c = caller_for(&hub, &headers, "send")?;
    let w = window_of(&hub, &c, &id)?;
    let mut data = body.text;
    if body.enter {
        data.push('\r');
    }
    hub.ptys.write(w.pty, data.as_bytes()).map_err(gone)?;
    Ok(axum::Json(json!({ "sent": true })))
}

pub(super) async fn wait(State(hub): State<Arc<AgentWindows>>, headers: HeaderMap, Path(id): Path<String>, axum::Json(body): axum::Json<WaitBody>) -> Reply {
    let c = caller_for(&hub, &headers, "wait_for")?;
    let w = window_of(&hub, &c, &id)?;
    if body.pattern.is_empty() {
        return Err(fail(StatusCode::BAD_REQUEST, "pattern is empty"));
    }
    let limit = Duration::from_secs(body.timeout_secs.unwrap_or(60)).min(MAX_WAIT);
    // Only output that arrives after the call counts, so an old "ready" doesn't match.
    let (_, start) = hub.ptys.snapshot(w.pty).map_err(gone)?;
    let deadline = Instant::now() + limit;
    loop {
        let (bytes, total) = hub.ptys.snapshot(w.pty).map_err(gone)?;
        let matched = plain(fresh(&bytes, total.saturating_sub(start))).contains(&body.pattern);
        if matched || Instant::now() >= deadline {
            return Ok(axum::Json(json!({ "matched": matched, "output": last_lines(&plain(&bytes), LINES) })));
        }
        tokio::time::sleep(POLL).await;
    }
}

pub(super) async fn close(State(hub): State<Arc<AgentWindows>>, headers: HeaderMap, Path(id): Path<String>) -> Reply {
    let c = caller_for(&hub, &headers, "close_window")?;
    let w = window_of(&hub, &c, &id)?;
    if !w.by_agent {
        return Err(fail(StatusCode::FORBIDDEN, "you opened this window; an agent can only close windows it opened"));
    }
    hub.app
        .emit("agent-close", json!({ "project": w.project, "tab": w.tab }))
        .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(axum::Json(json!({ "closed": true })))
}

#[derive(Deserialize)]
pub(super) struct WorktreeBody {
    branch: String,
}

/// Make a Worktree and move the calling window to it. The webview does both (agentworktree.ts) and
/// answers with `agent_worktree_made`, or `agent_open_failed` with the reason.
pub(super) async fn worktree(State(hub): State<Arc<AgentWindows>>, headers: HeaderMap, axum::Json(body): axum::Json<WorktreeBody>) -> Reply {
    let c = caller_for(&hub, &headers, "create_worktree")?;
    if body.branch.trim().is_empty() {
        return Err(fail(StatusCode::BAD_REQUEST, "branch is empty"));
    }
    let req = new_token();
    let (tx, rx) = oneshot::channel();
    hub.reg.lock().unwrap().park(req.clone(), tx);
    let sent = hub.app.emit("agent-worktree", json!({ "req": req, "project": c.project, "tab": c.tab, "branch": body.branch }));
    if let Err(e) = sent {
        hub.reg.lock().unwrap().unpark(&req);
        return Err(fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()));
    }
    match tokio::time::timeout(WORKTREE_TIMEOUT, rx).await {
        Ok(Ok(Ok(made))) => serde_json::from_str(&made).map(axum::Json).map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string())),
        Ok(Ok(Err(e))) => Err(fail(StatusCode::CONFLICT, e)),
        _ => {
            hub.reg.lock().unwrap().unpark(&req);
            Err(fail(StatusCode::GATEWAY_TIMEOUT, "the worktree wasn't ready in time; check the sidebar before trying again"))
        }
    }
}

#[derive(Deserialize)]
pub(super) struct ReturnBody {
    result: Value,
}

/// An agent node of a Workflow run handing back its result (`workflow_return`). The webview's
/// runner (wfrun.ts) takes it if a run is waiting on this window; otherwise it is dropped.
pub(super) async fn workflow_return(State(hub): State<Arc<AgentWindows>>, headers: HeaderMap, axum::Json(body): axum::Json<ReturnBody>) -> Reply {
    let c = caller(&hub, &headers)?;
    if !body.result.is_object() || !body.result.get("status").is_some_and(Value::is_string) {
        return Err(fail(StatusCode::BAD_REQUEST, "result must be an object with a status, such as {\"status\": \"done\"}"));
    }
    hub.app
        .emit("workflow-return", json!({ "tab": c.tab, "result": body.result }))
        .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(axum::Json(json!({ "received": true })))
}

/// A tool the webview runs (agenttools.ts): the call goes to it as `agent-ui`, and its answer comes back
/// with `agent_ui_done` as `{ text, image? }`, or `agent_open_failed` with the reason.
pub(super) async fn ui(hub: &AgentWindows, headers: &HeaderMap, tool: &str, args: &Value) -> Reply {
    let c = caller_for(hub, headers, tool)?;
    let req = new_token();
    let (tx, rx) = oneshot::channel();
    hub.reg.lock().unwrap().park(req.clone(), tx);
    let sent = hub.app.emit("agent-ui", json!({ "req": req, "project": c.project, "tab": c.tab, "tool": tool, "args": args }));
    if let Err(e) = sent {
        hub.reg.lock().unwrap().unpark(&req);
        return Err(fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()));
    }
    match tokio::time::timeout(UI_TIMEOUT, rx).await {
        Ok(Ok(Ok(done))) => serde_json::from_str(&done).map(axum::Json).map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string())),
        Ok(Ok(Err(e))) => Err(fail(StatusCode::CONFLICT, e)),
        _ => {
            hub.reg.lock().unwrap().unpark(&req);
            Err(fail(StatusCode::GATEWAY_TIMEOUT, format!("tri-code didn't finish {tool} in time")))
        }
    }
}

#[derive(Deserialize)]
struct SessionBody {
    kind: String,
    id: String,
}

/// An agent's hook reporting its session id (bridge.rs), which the tab keeps so a new
/// process can reopen the conversation. The token says which tab; the id goes on a command line
/// later, so anything but a plain id is refused here as well as at launch.
async fn session(State(hub): State<Arc<AgentWindows>>, headers: HeaderMap, axum::Json(body): axum::Json<SessionBody>) -> Reply {
    let tab = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .and_then(|t| hub.reg.lock().unwrap().tokens.get(t).cloned())
        .ok_or_else(|| fail(StatusCode::UNAUTHORIZED, "not a tri-code terminal: TRICODE_TOKEN is missing or unknown"))?;
    if !crate::agents::resume::valid_id(&body.id) || body.kind != "claude" {
        return Err(fail(StatusCode::BAD_REQUEST, "not a session id"));
    }
    hub.app
        .emit("agent-session", json!({ "tab": tab, "kind": body.kind, "id": body.id }))
        .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(axum::Json(json!({ "saved": true })))
}

fn router(hub: Arc<AgentWindows>) -> Router {
    Router::new()
        .route("/mcp", axum::routing::post(crate::agents::mcp::post))
        .route("/v1/session", axum::routing::post(session))
        .route("/v1/worktrees", axum::routing::post(worktree))
        .route("/v1/workflow-return", axum::routing::post(workflow_return))
        .route("/v1/windows", get(list).post(open))
        .route("/v1/windows/{id}", get(status).delete(close))
        .route("/v1/windows/{id}/output", get(output))
        .route("/v1/windows/{id}/input", axum::routing::post(input))
        .route("/v1/windows/{id}/wait", axum::routing::post(wait))
        .with_state(hub)
}

/// Starts the endpoint on 127.0.0.1. Its port is taken before this returns, so every terminal started
/// after is told the right one. With no free port, agent windows are off and the app runs on.
pub fn serve(hub: Arc<AgentWindows>) {
    let bound = listen_on(std::iter::once(port()).chain(SPARE_PORTS)).and_then(|l| {
        l.set_nonblocking(true)?;
        let p = l.local_addr()?.port();
        Ok((l, p))
    });
    let (listener, got) = match bound {
        Ok(b) => b,
        Err(e) => return eprintln!("agent windows: couldn't listen on a port: {e}"),
    };
    let _ = BOUND.set(got);
    if got != port() {
        eprintln!("agent windows: port {} is taken, using {got}", port());
    }
    tauri::async_runtime::spawn(async move {
        match tokio::net::TcpListener::from_std(listener) {
            Ok(l) => drop(axum::serve(l, router(hub)).await),
            Err(e) => eprintln!("agent windows: {e}"),
        }
    });
}

/// The Commands an agent may open, per project, and the projects, from the Commands Window.
#[tauri::command]
pub fn agent_allowed(hub: tauri::State<'_, Arc<AgentWindows>>, allowed: HashMap<String, Vec<Allowed>>, projects: HashMap<String, ProjectInfo>) {
    let mut reg = hub.reg.lock().unwrap();
    reg.set_allowed(allowed);
    reg.projects = projects;
}

/// The tools the webview runs and the ones the user switched off, from Settings › Agents (agenttools.ts).
#[tauri::command]
pub fn agent_tools(hub: tauri::State<'_, Arc<AgentWindows>>, tools: Vec<Value>, off: Vec<String>) {
    hub.reg.lock().unwrap().set_tools(tools, off);
}

/// The tools built into the server, for Settings › Agents to list with their switches.
#[tauri::command]
pub fn agent_builtin_tools() -> Vec<Value> {
    crate::agents::mcp::builtin_tools()
}

/// A tool the webview ran: `{ text, image? }` goes back to the agent.
#[tauri::command]
pub fn agent_ui_done(hub: tauri::State<'_, Arc<AgentWindows>>, req: String, result: Value) {
    hub.resolve(&req, Ok(result.to_string()));
}

/// An open the webview refused (the Command is no longer allowed): the agent gets the reason.
#[tauri::command]
pub fn agent_open_failed(hub: tauri::State<'_, Arc<AgentWindows>>, req: String, error: String) {
    hub.resolve(&req, Err(error));
}

/// The Worktree an agent asked for is made and its window has moved there. The move comes first, so
/// the agent's next call already sees the new project.
#[tauri::command]
pub fn agent_worktree_made(hub: tauri::State<'_, Arc<AgentWindows>>, req: String, tab: String, project: String, made: Value) {
    let mut reg = hub.reg.lock().unwrap();
    reg.move_window(&tab, &project);
    reg.resolve(&req, Ok(made.to_string()));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn owner(project: &str, tab: &str) -> Owner {
        Owner { project: project.into(), tab: tab.into(), name: "shell".into(), by: None, req: None }
    }

    #[test]
    fn a_folder_outside_any_repo_is_not_git() {
        let dir = std::env::temp_dir().join(format!("tri-inrepo-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("r/.git")).unwrap();
        std::fs::create_dir_all(dir.join("r/src")).unwrap();
        assert!(in_repo(&dir.join("r/src")));
        assert!(!in_repo(&dir));
        assert!(in_repo(std::path::Path::new("~/x")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_taken_port_is_passed_over_and_never_given_out() {
        let other = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let taken = other.local_addr().unwrap().port();
        let got = listen_on([taken, 0]).unwrap().local_addr().unwrap().port();
        assert_ne!(got, taken);
        assert!(listen_on([taken]).is_err());
        assert_eq!(url(), "", "no address before this app has a port");
    }

    #[test]
    fn strips_escapes_and_carriage_returns() {
        assert_eq!(plain(b"\x1b[31mhello\x1b[0m\r\nworld"), "hello\nworld");
        assert_eq!(plain(b"\x1b]0;title\x07done"), "done");
        assert_eq!(plain(b"\x1b]8;;http://x\x1b\\link\x1b]8;;\x1b\\"), "link");
        assert_eq!(plain(b"\x1b7saved\x1b8"), "saved");
    }

    #[test]
    fn last_lines_drops_trailing_newlines() {
        assert_eq!(last_lines("a\nb\nc\n\n", 2), "b\nc");
        assert_eq!(last_lines("a", 5), "a");
    }

    #[test]
    fn fresh_takes_the_newest_bytes() {
        assert_eq!(fresh(b"abcdef", 2), b"ef");
        assert_eq!(fresh(b"abc", 0), b"");
        assert_eq!(fresh(b"abc", 9), b"abc");
    }

    #[test]
    fn windows_are_visible_only_within_their_project() {
        let mut r = Registry::default();
        r.issue(&owner("tri", "t1"), 1, "tok-a".into());
        r.issue(&owner("tri-wt", "t2"), 2, "tok-b".into());
        let a = r.caller("tok-a").unwrap();
        assert!(r.window(&a, "t1").is_some());
        assert!(r.window(&a, "t2").is_none());
        assert_eq!(r.windows_of("tri").count(), 1);
        assert!(r.caller("nope").is_none());
    }

    #[test]
    fn a_moved_window_sees_its_new_project_with_the_same_token() {
        let mut r = Registry::default();
        r.issue(&owner("tri", "t1"), 1, "tok-a".into());
        r.issue(&owner("tri-wt", "t2"), 2, "tok-b".into());
        r.move_window("t1", "tri-wt");
        let a = r.caller("tok-a").unwrap();
        assert_eq!(a.project, "tri-wt");
        assert_eq!(a.tab, "t1");
        assert!(r.window(&a, "t2").is_some());
        assert_eq!(r.windows_of("tri").count(), 0);
    }

    #[test]
    fn an_exit_forgets_only_its_own_pty() {
        let mut r = Registry::default();
        r.issue(&owner("tri", "t1"), 1, "tok-a".into());
        // The tab respawned before the old PTY's exit arrived.
        r.issue(&owner("tri", "t1"), 3, "tok-c".into());
        r.forget("t1", 1);
        assert!(r.caller("tok-a").is_none());
        assert!(r.caller("tok-c").is_some());
        r.forget("t1", 3);
        assert!(r.caller("tok-c").is_none());
    }

    #[test]
    fn tools_are_on_until_switched_off() {
        let mut r = Registry::default();
        assert!(r.on("send"));
        r.set_tools(vec![json!({ "name": "open_file" })], vec!["send".into()]);
        assert!(!r.on("send") && r.on("read"));
        assert!(r.ui_tool("open_file") && !r.ui_tool("send"));
    }

    #[test]
    fn allowed_commands_are_matched_by_name_within_the_project() {
        let mut r = Registry::default();
        let mut map = HashMap::new();
        map.insert("tri".to_string(), vec![Allowed { id: "dev".into(), name: "Dev server".into() }]);
        r.set_allowed(map);
        assert_eq!(r.allowed("tri", "dev server").map(|a| a.id.as_str()), Some("dev"));
        assert!(r.allowed("tri-wt", "Dev server").is_none());
        assert!(r.allowed("tri", "  ").is_none());
    }
}
