// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // The same executable is also the terminal host, started by the app (terminal/ptyd.rs).
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() == Some(std::ffi::OsStr::new("--pty-daemon")) {
        if let Some(info_file) = args.next() {
            tri_code_lib::ptyd::run_daemon(std::path::Path::new(&info_file));
        }
        return;
    }
    // And what agents run (agents/bridge.rs). Their copy is never the app, whatever it is given.
    match std::env::args_os().nth(1).as_deref().and_then(|a| a.to_str()) {
        Some("--mcp") => return tri_code_lib::bridge::run_mcp(),
        Some("--session-hook") => return tri_code_lib::bridge::run_session_hook(),
        _ if tri_code_lib::bridge::is_agent_copy() => return,
        _ => {}
    }
    tri_code_lib::run()
}
