//! Divblox Delivery tickets for the issues panel, read-only, through Divblox's MCP server.
//!
//! Divblox has no REST API for Delivery; its MCP server is the API. That server only takes
//! OAuth access tokens that live ten minutes and rotate their refresh token on every use, so
//! tri-code holds no token at all: it speaks MCP (JSON-RPC over HTTP) to the bearer proxy
//! already running on this machine (`~/.dsh/mcp/proxy.js`, `127.0.0.1:8770/mcp` by default),
//! which adds a fresh token and forwards to `mcp.divblox.app`. Two clients refreshing one grant
//! would each kill the other's, which is why this never talks to Divblox directly.
//!
//! The server is stateless (no `Mcp-Session-Id`), so each call is one `tools/call` POST. Like
//! `plane.rs` and `github.rs`, these commands return data; TypeScript writes `.dev/`. Nothing
//! here changes Divblox.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};

use super::plane::now_iso;
use crate::git::blocking;

pub const DEFAULT_ENDPOINT: &str = "http://127.0.0.1:8770/mcp";
const WEB_BASE: &str = "https://web.divblox.app";

/// The tools the panel reads with; `dbx_check` reports any the endpoint lacks.
const REQUIRED_TOOLS: &[&str] = &[
    "divblox_list_projects",
    "divblox_list_delivery_lists",
    "divblox_list_tickets",
    "divblox_list_project_tags",
    "divblox_get_ticket",
    "divblox_inspect_ticket_workflow",
    "divblox_inspect_ticket_tags",
    "divblox_inspect_ticket_checklists",
    "divblox_list_ticket_events",
];

/// Most pages a list walk follows before it stops and says so.
const MAX_PAGES: usize = 200;
/// Tickets a sync reads in full; past this, the rest stay summaries until opened.
const DETAIL_CAP: usize = 200;
/// Tickets read in full at once.
const WORKERS: usize = 6;
const TAG_COLORS: &[&str] = &["#7aa2f7", "#f7768e", "#9ece6a", "#bb9af7", "#ff9e64", "#73daca", "#e0af68", "#2ac3de"];

// ── wire types ──────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
pub struct DbxCheck {
    /// The server's `serverInfo.title` (or name), e.g. "Divblox MCP".
    pub server: String,
    /// Required tools the endpoint doesn't offer; empty when everything is there.
    pub missing: Vec<String>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct DbxProject {
    pub id: u64,
    pub name: String,
}

/// A Delivery list: tri-code's State for a Divblox ticket.
#[derive(Debug, Serialize, PartialEq)]
pub struct DbxList {
    pub id: u64,
    pub name: String,
    /// The board section it sits in ("Planning", "Execution", …).
    pub section: String,
    pub in_progress: bool,
    pub work_done: bool,
    pub work_released: bool,
    pub testing_failed: bool,
    pub testing_passed: bool,
}

/// A project tag: tri-code's Label. Divblox tags have no colour, so each gets one from its name.
#[derive(Debug, Serialize)]
pub struct DbxTag {
    pub id: String,
    pub name: String,
    pub color: String,
}

#[derive(Debug, Serialize, Clone)]
pub struct DbxMember {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Serialize, Clone)]
pub struct DbxItem {
    pub text: String,
    pub checked: bool,
}

#[derive(Debug, Serialize, Clone)]
pub struct DbxChecklist {
    pub name: String,
    pub items: Vec<DbxItem>,
}

/// One Delivery ticket as `issues.json` stores it. `detailed` is false for a bare summary (the
/// list call carries only id, guid, list and name); the rest is filled from the ticket's own reads.
#[derive(Debug, Serialize, Clone)]
pub struct DbxIssue {
    pub source: &'static str,
    pub id: u64,
    pub guid: String,
    pub title: String,
    pub list_id: u64,
    pub link: String,
    pub detailed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// Estimated effort: the ticket's points.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub points: Option<f64>,
    /// Actual effort consumed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actual: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub done_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tested_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub released_at: Option<String>,
    /// Tag ids.
    pub labels: Vec<String>,
    pub assignees: Vec<DbxMember>,
    pub checklists: Vec<DbxChecklist>,
}

#[derive(Debug, Serialize)]
pub struct DbxSync {
    pub last_synced: String,
    pub lists: Vec<DbxList>,
    pub tags: Vec<DbxTag>,
    pub issues: Vec<DbxIssue>,
    /// Tickets whose full read failed this time; they keep only their summary.
    pub partial: usize,
    /// The first of those failures, to show.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub partial_error: Option<String>,
}

/// One entry of a ticket's history: a comment, a move, an edit.
#[derive(Debug, Serialize)]
pub struct DbxEvent {
    pub id: String,
    /// Divblox's event type (`comment`, `moveTicket`, `addTicketTag`, …).
    pub kind: String,
    pub at: String,
    pub actor: String,
    /// The comment's text, or the event's one-line description.
    pub text: String,
}

/// What opening a ticket reads: the ticket in full and its history, newest first.
#[derive(Debug, Serialize)]
pub struct DbxTicket {
    pub issue: DbxIssue,
    pub events: Vec<DbxEvent>,
}

// ── MCP transport ───────────────────────────────────────────────────

struct Mcp {
    agent: ureq::Agent,
    endpoint: String,
}

impl Mcp {
    fn new(endpoint: &str) -> Result<Self, String> {
        let endpoint = endpoint.trim();
        let endpoint = if endpoint.is_empty() { DEFAULT_ENDPOINT } else { endpoint };
        if !(endpoint.starts_with("http://") || endpoint.starts_with("https://")) {
            return Err(format!("Divblox endpoint must be an http(s) URL, got {endpoint}"));
        }
        let config = ureq::config::Config::builder()
            .timeout_global(Some(Duration::from_secs(60)))
            .http_status_as_error(false)
            .build();
        Ok(Self { agent: ureq::Agent::new_with_config(config), endpoint: endpoint.to_string() })
    }

    /// One JSON-RPC request; returns its `result`.
    fn rpc(&self, method: &str, params: Value) -> Result<Value, String> {
        let body = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
        let mut res = self
            .agent
            .post(&self.endpoint)
            .header("accept", "application/json, text/event-stream")
            .send_json(&body)
            .map_err(|e| format!("can't reach the Divblox proxy at {} ({e}). Is ~/.dsh/mcp/proxy.js running?", self.endpoint))?;
        let status = res.status();
        let sse = res
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|ct| ct.starts_with("text/event-stream"));
        let text = res.body_mut().read_to_string().map_err(|e| format!("Divblox reply unreadable: {e}"))?;
        if !status.is_success() {
            let snippet: String = text.trim().chars().take(300).collect();
            return Err(format!("Divblox proxy {status}: {snippet}"));
        }
        let msg = if sse { last_sse_message(&text)? } else { parse(&text)? };
        if let Some(err) = msg.get("error") {
            let m = err.get("message").and_then(Value::as_str).unwrap_or("unknown error");
            return Err(format!("Divblox MCP: {m}"));
        }
        msg.get("result").cloned().ok_or_else(|| "Divblox reply has no result".to_string())
    }

    /// Call a tool and return its `data`, or the tool's error as `CODE: message`.
    fn tool(&self, name: &str, args: Value) -> Result<Value, String> {
        let result = self.rpc("tools/call", json!({ "name": name, "arguments": args }))?;
        tool_data(&result)
    }

    /// Walk a paged tool's `items` until `nextCursor` runs out (empty pages included: Divblox
    /// filters each page after slicing it).
    fn all_items(&self, name: &str, args: Value) -> Result<Vec<Value>, String> {
        let mut items = Vec::new();
        let mut cursor: Option<String> = None;
        for _ in 0..MAX_PAGES {
            let mut a = args.clone();
            if let Some(c) = &cursor {
                a["cursor"] = Value::String(c.clone());
            }
            let data = self.tool(name, a)?;
            if let Some(page) = data.get("items").and_then(Value::as_array) {
                items.extend(page.iter().cloned());
            }
            cursor = data.pointer("/page/nextCursor").and_then(Value::as_str).map(str::to_string);
            if cursor.is_none() {
                return Ok(items);
            }
        }
        Err(format!("{name} returned more than {MAX_PAGES} pages; stopped"))
    }
}

fn parse(text: &str) -> Result<Value, String> {
    serde_json::from_str(text).map_err(|e| format!("Divblox returned something that isn't JSON: {e}"))
}

/// The last JSON-RPC message in a `text/event-stream` body (the response comes after any
/// notifications).
fn last_sse_message(text: &str) -> Result<Value, String> {
    let mut last = None;
    let mut data = String::new();
    for line in text.lines().chain(std::iter::once("")) {
        if let Some(d) = line.strip_prefix("data:") {
            if !data.is_empty() {
                data.push('\n');
            }
            data.push_str(d.strip_prefix(' ').unwrap_or(d));
        } else if line.is_empty() && !data.is_empty() {
            last = Some(parse(&data)?);
            data.clear();
        }
    }
    last.ok_or_else(|| "Divblox sent an empty event stream".to_string())
}

/// A `tools/call` result's payload. Divblox wraps everything as `{ ok, data | error }`, in
/// `structuredContent` and again as JSON text in `content[0]`.
fn tool_data(result: &Value) -> Result<Value, String> {
    let envelope = match result.get("structuredContent") {
        Some(v) => v.clone(),
        None => {
            let text = result.pointer("/content/0/text").and_then(Value::as_str).unwrap_or("");
            parse(text).unwrap_or_else(|_| json!({ "ok": false, "error": { "message": text } }))
        }
    };
    if envelope.get("ok").and_then(Value::as_bool) == Some(true) {
        return Ok(envelope.get("data").cloned().unwrap_or(Value::Null));
    }
    let code = envelope.pointer("/error/code").and_then(Value::as_str);
    let message = envelope.pointer("/error/message").and_then(Value::as_str).unwrap_or("the call failed");
    Err(match code {
        Some(c) => format!("{c}: {message}"),
        None => message.to_string(),
    })
}

// ── reading the payloads ────────────────────────────────────────────

fn str_of(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn opt_str(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string)
}

fn id_str(v: &Value) -> String {
    match v.get("id") {
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::String(s)) => s.clone(),
        _ => String::new(),
    }
}

fn project(v: &Value) -> Option<DbxProject> {
    Some(DbxProject { id: v.get("id")?.as_u64()?, name: str_of(v, "name") })
}

fn list(v: &Value) -> Option<DbxList> {
    let flag = |k: &str| v.pointer(&format!("/tracking/{k}")).and_then(Value::as_bool).unwrap_or(false);
    Some(DbxList {
        id: v.get("id")?.as_u64()?,
        name: str_of(v, "name"),
        section: v.pointer("/section/name").and_then(Value::as_str).unwrap_or_default().to_string(),
        in_progress: flag("inProgress"),
        work_done: flag("workDone"),
        work_released: flag("workReleased"),
        testing_failed: flag("testingFailed"),
        testing_passed: flag("testingPassed"),
    })
}

fn tag(v: &Value) -> Option<DbxTag> {
    let id = v.get("id")?.as_u64()?;
    let name = str_of(v, "name").trim().to_string();
    let hash = name.bytes().fold(0usize, |h, b| h.wrapping_mul(31).wrapping_add(b as usize));
    Some(DbxTag { id: id.to_string(), name, color: TAG_COLORS[hash % TAG_COLORS.len()].to_string() })
}

/// A ticket summary from `divblox_list_tickets`.
fn summary(v: &Value) -> Option<DbxIssue> {
    let guid = str_of(v, "guid");
    if guid.is_empty() {
        return None;
    }
    Some(DbxIssue {
        source: "divblox",
        id: v.get("id")?.as_u64()?,
        title: str_of(v, "name"),
        list_id: v.get("listId")?.as_u64()?,
        link: format!("{WEB_BASE}/#/delivery/{guid}"),
        guid,
        detailed: false,
        description: None,
        points: None,
        actual: None,
        due_at: None,
        done_at: None,
        tested_at: None,
        released_at: None,
        labels: Vec::new(),
        assignees: Vec::new(),
        checklists: Vec::new(),
    })
}

/// The description: the ticket's own `description` text when it has one, else its rich-text
/// document as markdown (when Divblox can convert it), unless that is an empty paragraph.
fn description_of(ticket: &Value, markdown: impl FnOnce() -> Option<String>) -> Option<String> {
    opt_str(ticket, "description")
        .or_else(|| {
            markdown().filter(|m| {
                let bare = m.replace("<p>", "").replace("</p>", "");
                !bare.trim().is_empty()
            })
        })
        .map(|d| d.trim().to_string())
}

/// Fill a summary from the ticket's own reads: the ticket, its members, its tags, its checklists.
fn detail(mcp: &Mcp, project_id: u64, mut issue: DbxIssue) -> Result<DbxIssue, String> {
    let args = json!({ "projectId": project_id, "guid": issue.guid });
    let t = mcp.tool("divblox_get_ticket", args.clone())?;
    // Native format: asking for markdown fails outright on content Divblox can't convert.
    let w = mcp.tool("divblox_inspect_ticket_workflow", args.clone())?;
    let tags = mcp.tool("divblox_inspect_ticket_tags", args.clone())?;
    let lists = mcp.tool("divblox_inspect_ticket_checklists", args)?;
    let num = |k: &str| t.get(k).and_then(Value::as_f64);
    issue.title = Some(str_of(&t, "name")).filter(|s| !s.is_empty()).unwrap_or(issue.title);
    issue.list_id = t.get("listId").and_then(Value::as_u64).unwrap_or(issue.list_id);
    issue.description = description_of(&t, || {
        let md = json!({ "projectId": project_id, "guid": issue.guid, "contentFormat": "markdown" });
        mcp.tool("divblox_inspect_ticket_workflow", md).ok().and_then(|w| opt_str(&w, "markdown"))
    });
    issue.points = num("estimatedEffort");
    issue.actual = num("actualEffort");
    issue.due_at = opt_str(&t, "dueAt");
    issue.done_at = opt_str(&t, "workDoneAt");
    issue.tested_at = opt_str(&t, "testingPassedAt");
    issue.released_at = opt_str(&t, "releasedAt");
    issue.assignees = w
        .get("members")
        .and_then(Value::as_array)
        .map(|ms| ms.iter().map(|m| DbxMember { id: m.get("userId").map(|u| u.to_string()).unwrap_or_default(), name: str_of(m, "name") }).collect())
        .unwrap_or_default();
    issue.labels = tags.get("tags").and_then(Value::as_array).map(|ts| ts.iter().map(id_str).collect()).unwrap_or_default();
    issue.checklists = lists
        .get("checklists")
        .and_then(Value::as_array)
        .map(|cs| {
            cs.iter()
                .map(|c| DbxChecklist {
                    name: str_of(c, "checklistName"),
                    items: c
                        .get("checklistItems")
                        .and_then(Value::as_array)
                        .map(|is| {
                            is.iter()
                                .map(|i| DbxItem { text: str_of(i, "itemText"), checked: i.get("isChecked").and_then(Value::as_bool).unwrap_or(false) })
                                .collect()
                        })
                        .unwrap_or_default(),
                })
                .collect()
        })
        .unwrap_or_default();
    issue.detailed = true;
    Ok(issue)
}

fn event(v: &Value) -> DbxEvent {
    DbxEvent {
        id: id_str(v),
        kind: str_of(v, "type"),
        at: str_of(v, "occurredAt"),
        actor: v.pointer("/actor/name").and_then(Value::as_str).unwrap_or_default().to_string(),
        text: str_of(v, "description"),
    }
}

/// Read the first `cap` tickets in full, `WORKERS` at a time. A ticket whose read fails keeps
/// its summary; the count of those, and the first error, come back with the list.
fn detail_all(mcp: &Mcp, project_id: u64, issues: Vec<DbxIssue>, cap: usize) -> (Vec<DbxIssue>, usize, Option<String>) {
    let n = issues.len().min(cap);
    let slots: Vec<Mutex<Option<DbxIssue>>> = issues.into_iter().map(|i| Mutex::new(Some(i))).collect();
    let next = AtomicUsize::new(0);
    let failed = AtomicUsize::new(0);
    let first_error: Mutex<Option<String>> = Mutex::new(None);
    std::thread::scope(|s| {
        for _ in 0..WORKERS.min(n.max(1)) {
            s.spawn(|| loop {
                let k = next.fetch_add(1, Ordering::Relaxed);
                if k >= n {
                    break;
                }
                let Some(summary) = slots[k].lock().unwrap().take() else { continue };
                let keep = summary.clone();
                let done = detail(mcp, project_id, summary).unwrap_or_else(|e| {
                    failed.fetch_add(1, Ordering::Relaxed);
                    first_error.lock().unwrap().get_or_insert(e);
                    keep
                });
                *slots[k].lock().unwrap() = Some(done);
            });
        }
    });
    let out = slots.into_iter().filter_map(|m| m.into_inner().unwrap()).collect();
    (out, failed.into_inner(), first_error.into_inner().unwrap())
}

// ── commands ────────────────────────────────────────────────────────

/// Is the endpoint up, is it Divblox, and does it offer every tool the panel needs?
#[tauri::command]
pub async fn dbx_check(endpoint: String) -> Result<DbxCheck, String> {
    blocking(move || {
        let mcp = Mcp::new(&endpoint)?;
        let init = mcp.rpc(
            "initialize",
            json!({
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": { "name": "tri-code", "version": env!("CARGO_PKG_VERSION") },
            }),
        )?;
        let info = init.get("serverInfo").cloned().unwrap_or(Value::Null);
        let server = Some(str_of(&info, "title")).filter(|s| !s.is_empty()).unwrap_or_else(|| str_of(&info, "name"));
        let mut names = Vec::new();
        let mut cursor: Option<String> = None;
        for _ in 0..MAX_PAGES {
            let params = cursor.as_ref().map_or_else(|| json!({}), |c| json!({ "cursor": c }));
            let page = mcp.rpc("tools/list", params)?;
            if let Some(tools) = page.get("tools").and_then(Value::as_array) {
                names.extend(tools.iter().map(|t| str_of(t, "name")));
            }
            cursor = page.get("nextCursor").and_then(Value::as_str).map(str::to_string);
            if cursor.is_none() {
                break;
            }
        }
        let missing = REQUIRED_TOOLS.iter().filter(|t| !names.iter().any(|n| n == *t)).map(|t| t.to_string()).collect();
        Ok(DbxCheck { server, missing })
    })
    .await
}

/// The Divblox projects this login can open, for the setup form.
#[tauri::command]
pub async fn dbx_projects(endpoint: String) -> Result<Vec<DbxProject>, String> {
    blocking(move || {
        let items = Mcp::new(&endpoint)?.all_items("divblox_list_projects", json!({ "limit": 100 }))?;
        Ok(items.iter().filter_map(project).collect())
    })
    .await
}

/// A project's Delivery lists in board order, with their tracking flags.
#[tauri::command]
pub async fn dbx_lists(endpoint: String, project_id: u64) -> Result<Vec<DbxList>, String> {
    blocking(move || {
        let items = Mcp::new(&endpoint)?.all_items("divblox_list_delivery_lists", json!({ "projectId": project_id, "limit": 100 }))?;
        Ok(items.iter().filter_map(list).collect())
    })
    .await
}

/// Everything the panel caches for a project: its lists, its tag catalog and its tickets (only
/// those assigned to this login when `mine_only`), the first `DETAIL_CAP` read in full. A failed
/// list or tag read fails the sync, so the caller keeps its last good list.
#[tauri::command]
pub async fn dbx_sync(endpoint: String, project_id: u64, mine_only: bool) -> Result<DbxSync, String> {
    blocking(move || {
        let mcp = Mcp::new(&endpoint)?;
        let lists = mcp.all_items("divblox_list_delivery_lists", json!({ "projectId": project_id, "limit": 100 }))?;
        let tags = mcp.tool("divblox_list_project_tags", json!({ "projectId": project_id }))?;
        let mut args = json!({ "projectId": project_id, "limit": 100 });
        if mine_only {
            args["assignedToMe"] = Value::Bool(true);
        }
        let summaries = mcp.all_items("divblox_list_tickets", args)?.iter().filter_map(summary).collect();
        let (issues, partial, partial_error) = detail_all(&mcp, project_id, summaries, DETAIL_CAP);
        Ok(DbxSync {
            last_synced: now_iso(),
            lists: lists.iter().filter_map(list).collect(),
            tags: tags.get("items").and_then(Value::as_array).map(|a| a.iter().filter_map(tag).collect()).unwrap_or_default(),
            issues,
            partial,
            partial_error,
        })
    })
    .await
}

/// One ticket in full and its newest 100 history events, read when the panel opens it.
#[tauri::command]
pub async fn dbx_ticket(endpoint: String, project_id: u64, guid: String) -> Result<DbxTicket, String> {
    blocking(move || {
        let mcp = Mcp::new(&endpoint)?;
        let t = mcp.tool("divblox_get_ticket", json!({ "projectId": project_id, "guid": guid }))?;
        let stub = summary(&json!({ "id": t.get("id"), "guid": guid, "listId": t.get("listId"), "name": t.get("name") }))
            .ok_or("Divblox returned a ticket without an id or list")?;
        let issue = detail(&mcp, project_id, stub)?;
        let events = mcp.tool("divblox_list_ticket_events", json!({ "projectId": project_id, "guid": guid, "limit": 100 }))?;
        let events = events.get("items").and_then(Value::as_array).map(|a| a.iter().map(event).collect()).unwrap_or_default();
        Ok(DbxTicket { issue, events })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tool_data_unwraps_ok_and_errors() {
        let ok = json!({ "structuredContent": { "ok": true, "data": { "items": [1] } } });
        assert_eq!(tool_data(&ok).unwrap(), json!({ "items": [1] }));
        let err = json!({
            "content": [{ "type": "text", "text": "{\"ok\":false,\"error\":{\"code\":\"PERMISSION_DENIED\",\"message\":\"no\"}}" }],
            "isError": true
        });
        assert_eq!(tool_data(&err).unwrap_err(), "PERMISSION_DENIED: no");
    }

    #[test]
    fn last_sse_message_takes_the_final_event() {
        let body = "event: message\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"note\"}\n\nevent: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}\n\n";
        assert_eq!(last_sse_message(body).unwrap()["id"], 1);
    }

    #[test]
    fn list_reads_tracking_flags() {
        let v = json!({
            "id": 18167, "name": "In Progress", "section": { "id": 5242, "name": "Execution" },
            "tracking": { "inProgress": true, "workDone": false }
        });
        let l = list(&v).unwrap();
        assert_eq!((l.id, l.section.as_str(), l.in_progress, l.work_done), (18167, "Execution", true, false));
    }

    #[test]
    fn summary_builds_the_web_link_and_skips_rows_without_a_guid() {
        let t = summary(&json!({ "id": 28153, "guid": "60b3", "listId": 14803, "name": "Getting started" })).unwrap();
        assert_eq!((t.id, t.list_id, t.link.as_str(), t.detailed), (28153, 14803, "https://web.divblox.app/#/delivery/60b3", false));
        assert!(summary(&json!({ "id": 1, "listId": 2, "name": "x" })).is_none());
    }

    #[test]
    fn description_falls_back_to_markdown_but_not_an_empty_paragraph() {
        let none = json!({ "description": null });
        assert_eq!(description_of(&none, || Some("<p></p>".into())), None);
        assert_eq!(description_of(&none, || None), None);
        assert_eq!(description_of(&none, || Some("## Hi".into())).as_deref(), Some("## Hi"));
        let own = description_of(&json!({ "description": "\nBody\n" }), || panic!("not needed"));
        assert_eq!(own.as_deref(), Some("Body"));
    }

    /// Hits the real proxy: `cargo test --lib divblox -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn live_tyrique_board() {
        let rt = tauri::async_runtime::block_on(async {
            let check = dbx_check(String::new()).await?;
            let projects = dbx_projects(String::new()).await?;
            let id = projects.iter().find(|p| p.name == "Tyrique").ok_or("no Tyrique project")?.id;
            let sync = dbx_sync(String::new(), id, true).await?;
            let open = dbx_ticket(String::new(), id, sync.issues[0].guid.clone()).await?;
            Ok::<_, String>((check, sync, open))
        });
        let (check, sync, open) = rt.unwrap();
        assert!(check.missing.is_empty(), "missing {:?}", check.missing);
        let detailed = sync.issues.iter().filter(|i| i.detailed).count();
        println!("{} tickets, {} in full, {} partial ({:?}) · {} lists · {} tags", sync.issues.len(), detailed, sync.partial, sync.partial_error, sync.lists.len(), sync.tags.len());
        for i in &sync.issues {
            println!("  {} · list {} · pts {:?} · tags {:?} · {} people · {} checklists", i.title, i.list_id, i.points, i.labels, i.assignees.len(), i.checklists.len());
        }
        println!("opened {}: {} events, first {:?}", open.issue.title, open.events.len(), open.events.first().map(|e| &e.text));
    }
}
