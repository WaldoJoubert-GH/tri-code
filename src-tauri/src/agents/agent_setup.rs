//! Agent setup: whether Claude and pi have tri-code's MCP server (`tri-code --mcp`, bridge.rs) registered
//! in their own configs, and the install and remove that register it. A claude tri-code starts doesn't
//! need it (resume.rs); pi, and a claude typed in a shell, do.
//!
//! Detection reads the agents' own config files, so it is the truth the agents see. Install and
//! remove run the agent's own CLI with the server's path from the app. Nothing typed on screen
//! ends up in a command line.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Serialize;
use serde_json::Value;
use tauri::AppHandle;

use crate::agents::bridge;

/// The name the server is registered under, in both agents.
const NAME: &str = "tri-code";

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum State {
    /// Not registered.
    Missing,
    /// Registered, pointing at this app's server.
    Installed,
    /// Registered, but pointing somewhere else (an old checkout, a moved app).
    Stale,
}

#[derive(Serialize)]
pub struct AgentSetup {
    /// Whether the agent's command is on PATH.
    pub present: bool,
    pub state: State,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Setup {
    pub claude: AgentSetup,
    pub pi: AgentSetup,
}

fn home() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from)
}

/// Forward slashes, lowercase on Windows: the same path however the agent wrote it.
fn norm(p: &str) -> String {
    let s = p.replace('\\', "/");
    if cfg!(windows) { s.to_lowercase() } else { s }
}

/// tri-code's server in a config's `mcpServers`, as its command and arguments. Claude's
/// `~/.claude.json` and pi's `~/.pi/agent/mcp.json` both keep servers this way.
fn entry_in(config: &str) -> Option<(String, Vec<String>)> {
    let v = serde_json::from_str::<Value>(config).ok()?;
    let entry = v.get("mcpServers")?.get(NAME)?;
    let args = entry.get("args").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
    Some((entry.get("command").and_then(Value::as_str).unwrap_or_default().to_string(), args))
}

pub fn state_in(config: &str, exe: &str) -> State {
    match entry_in(config) {
        None => State::Missing,
        Some((cmd, args)) if norm(&cmd) == norm(exe) && args == ["--mcp"] => State::Installed,
        Some(_) => State::Stale,
    }
}

/// Registered by a tri-code whose server was a Node script, which is gone now.
fn legacy_in(config: &str) -> bool {
    entry_in(config).is_some_and(|(cmd, args)| cmd == "node" && args.first().is_some_and(|p| norm(p).ends_with("/mcp/tri-code.mjs")))
}
/// The platform shell, running `line`, as a terminal runs a Command.
fn shell(line: &str) -> Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new("cmd.exe");
        // The line goes in raw: `/s` strips the outer quotes, and Rust's own quoting would
        // escape the quotes around the server's path, which cmd doesn't read.
        c.raw_arg(format!("/d /s /c \"{line}\""));
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        c.creation_flags(CREATE_NO_WINDOW);
        c
    }
    #[cfg(not(windows))]
    {
        let sh = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into());
        let mut c = Command::new(sh);
        c.args(["-lc", line]);
        c
    }
}

/// Runs a command line through the platform shell and returns its stdout.
fn run(line: &str) -> Result<String, String> {
    let out = shell(line)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        let err = String::from_utf8_lossy(&out.stderr);
        let msg = if err.trim().is_empty() { String::from_utf8_lossy(&out.stdout).into_owned() } else { err.into_owned() };
        Err(msg.trim().to_string())
    }
}

/// A path as one shell word.
fn word(p: &Path) -> String {
    if cfg!(windows) {
        format!("\"{}\"", p.display())
    } else {
        format!("'{}'", p.to_string_lossy().replace('\'', r"'\''"))
    }
}

fn present(cmd: &str) -> bool {
    let line = if cfg!(windows) { format!("where {cmd}") } else { format!("command -v {cmd}") };
    run(&line).is_ok()
}

fn read(path: Option<PathBuf>) -> String {
    path.and_then(|p| fs::read_to_string(p).ok()).unwrap_or_default()
}

fn config_of(agent: Agent) -> String {
    read(home().map(|h| match agent {
        Agent::Claude => h.join(".claude.json"),
        Agent::Pi => h.join(".pi").join("agent").join("mcp.json"),
    }))
}

pub fn status(app: &AppHandle) -> Result<Setup, String> {
    let exe = bridge::agent_exe_path(app)?.to_string_lossy().into_owned();
    let of = |name: &str, agent| AgentSetup { present: present(name), state: state_in(&config_of(agent), &exe) };
    Ok(Setup { claude: of("claude", Agent::Claude), pi: of("pi", Agent::Pi) })
}

/// At start: readies what agents run, and moves agents set up with the old Node script over to it. Not
/// in a debug build, which would point them away from the installed app.
pub fn prepare(app: AppHandle) {
    std::thread::spawn(move || {
        if let Err(e) = bridge::agent_exe(&app) {
            return eprintln!("agent setup: {e}");
        }
        if cfg!(debug_assertions) {
            return;
        }
        for agent in [Agent::Claude, Agent::Pi] {
            if legacy_in(&config_of(agent)) && let Err(e) = install(&app, agent) {
                eprintln!("agent setup: {e}");
            }
        }
    });
}
#[derive(Clone, Copy)]
enum Agent {
    Claude,
    Pi,
}

fn agent_of(name: &str) -> Result<Agent, String> {
    match name {
        "claude" => Ok(Agent::Claude),
        "pi" => Ok(Agent::Pi),
        other => Err(format!("unknown agent {other}")),
    }
}

/// Registers the server with the agent. Claude has no replace, so an entry at another path is
/// removed first.
fn install(app: &AppHandle, agent: Agent) -> Result<(), String> {
    let exe = bridge::agent_exe(app)?;
    match agent {
        Agent::Claude => {
            let _ = run(&format!("claude mcp remove --scope user {NAME}"));
            run(&format!("claude mcp add --scope user {NAME} -- {} --mcp", word(&exe))).map(|_| ())
        }
        Agent::Pi => run(&format!("pi mcp add {NAME} --exposure direct -- {} --mcp", word(&exe))).map(|_| ()),
    }
}

fn remove(agent: Agent) -> Result<(), String> {
    match agent {
        Agent::Claude => run(&format!("claude mcp remove --scope user {NAME}")).map(|_| ()),
        Agent::Pi => run(&format!("pi mcp remove {NAME}")).map(|_| ()),
    }
}

#[tauri::command]
pub async fn agent_setup_status(app: AppHandle) -> Result<Setup, String> {
    tauri::async_runtime::spawn_blocking(move || status(&app)).await.map_err(|e| e.to_string())?
}

/// Whether `cmd` is a bare command name, safe to put in a shell line: no paths, spaces or quoting.
fn plain_command(cmd: &str) -> bool {
    !cmd.is_empty() && cmd.len() <= 64 && cmd.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

/// Which of `cmds` are on PATH, as the login shell finds them (the Welcome window's agent list).
/// Each is looked up at once, so a slow login shell costs one wait, not one per command. A name
/// that isn't a plain command is reported missing without running anything.
fn commands_on_path(cmds: Vec<String>) -> HashMap<String, bool> {
    std::thread::scope(|s| {
        let jobs: Vec<_> = cmds
            .iter()
            .map(|c| s.spawn(move || (c.clone(), plain_command(c) && present(c))))
            .collect();
        jobs.into_iter().filter_map(|j| j.join().ok()).collect()
    })
}

#[tauri::command]
pub async fn commands_present(cmds: Vec<String>) -> Result<HashMap<String, bool>, String> {
    tauri::async_runtime::spawn_blocking(move || commands_on_path(cmds)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn agent_setup_install(app: AppHandle, agent: String) -> Result<(), String> {
    let agent = agent_of(&agent)?;
    tauri::async_runtime::spawn_blocking(move || install(&app, agent)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn agent_setup_remove(agent: String) -> Result<(), String> {
    let agent = agent_of(&agent)?;
    tauri::async_runtime::spawn_blocking(move || remove(agent)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    const EXE: &str = "C:/apps/tri-code/tri-code-agent.exe";
    const OLD: &str = r"\\?\C:\apps\tri-code\mcp\tri-code.mjs";

    fn config(cmd: &str, arg: &str) -> String {
        serde_json::json!({ "mcpServers": { "tri-code": { "command": cmd, "args": [arg] } } }).to_string()
    }

    #[test]
    fn only_bare_command_names_are_looked_up() {
        for ok in ["claude", "pi", "lazygit", "gemini-cli", "python3.12", "my_tool"] {
            assert!(plain_command(ok), "{ok}");
        }
        for bad in ["", "rm -rf", "a;b", "$(x)", "../bin/x", "C:\\x", "a&b", "`x`"] {
            assert!(!plain_command(bad), "{bad}");
        }
    }

    #[test]
    fn no_config_or_no_entry_is_missing() {
        assert_eq!(state_in("", EXE), State::Missing);
        assert_eq!(state_in("{}", EXE), State::Missing);
        assert_eq!(state_in(r#"{"mcpServers":{"other":{"command":"node","args":[]}}}"#, EXE), State::Missing);
    }

    #[test]
    fn an_entry_for_this_server_is_installed() {
        assert_eq!(state_in(&config(EXE, "--mcp"), EXE), State::Installed);
    }

    #[test]
    fn an_entry_at_another_path_is_stale() {
        assert_eq!(state_in(&config("C:/old/tri-code-agent.exe", "--mcp"), EXE), State::Stale);
    }

    #[test]
    fn backslashes_and_case_do_not_make_it_stale_on_windows() {
        if cfg!(windows) {
            assert_eq!(state_in(&config(r"c:\apps\tri-code\TRI-CODE-agent.exe", "--mcp"), EXE), State::Installed);
        }
    }

    #[test]
    fn the_old_node_script_is_stale_and_moved_over() {
        assert_eq!(state_in(&config("node", OLD), EXE), State::Stale);
        assert!(cfg!(not(windows)) || legacy_in(&config("node", OLD)));
        assert!(legacy_in(&config("node", "/opt/tri-code/mcp/tri-code.mjs")));
        assert!(!legacy_in(&config("node", "/mine/server.mjs")) && !legacy_in(&config(EXE, "--mcp")) && !legacy_in(""));
    }

    #[test]
    fn agent_names_are_checked() {
        assert!(agent_of("claude").is_ok());
        assert!(agent_of("pi").is_ok());
        assert!(agent_of("bash").is_err());
    }
}
