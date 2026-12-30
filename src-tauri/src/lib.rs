mod agents;
#[cfg(windows)]
mod altspace;
#[cfg(windows)]
mod filedrop;
mod appearance;
mod browser;
mod cli;
mod db;
mod docker;
mod environments;
mod git;
mod grammars;
mod issues;
mod leftovers;
mod mdpdf;
mod media;
mod monitor;
mod news;
mod phone;
mod sbx;
mod second;
mod shared;
mod terminal;
mod tour;
mod transfer;
mod usage;
#[cfg(feature = "whatsapp")]
mod whatsapp;
mod workflows;

/// The terminal host, which `main.rs` runs when started with `--pty-daemon`.
pub use terminal::ptyd;
/// What agents run, which `main.rs` starts with `--mcp` or `--session-hook`.
pub use agents::bridge;

use std::sync::Arc;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, LogicalPosition, Manager, WebviewBuilder, WebviewUrl};

/// The tray icon, once it exists. Without one (no tray on this desktop), closing the window quits.
struct Tray(TrayIcon);

fn show_main(app: &tauri::AppHandle) {
    // Hidden along with the main window; first, so the main one ends up in front.
    if let Some(w) = app.get_window(second::LABEL) {
        let _ = w.show();
    }
    if let Some(w) = app.get_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Closing the window with terminals running leaves the app here, so agents that are still working
/// stay visible. Its menu is the way out: leaving them to the terminal host, or stopping them.
fn build_tray(app: &tauri::App) -> tauri::Result<TrayIcon> {
    let menu = Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, "open", "Open tri-code", true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "quit-keep", "Quit and keep agents running", true, None::<&str>)?,
            &MenuItem::with_id(app, "quit-stop", "Quit and stop agents", true, None::<&str>)?,
        ],
    )?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("tri-code")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main(app),
            "quit-keep" => app.exit(0),
            "quit-stop" => {
                app.state::<Arc<terminal::pty::Ptys>>().kill_all();
                // The request has to leave before the process does.
                std::thread::sleep(std::time::Duration::from_millis(200));
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)
}

/// The macOS menu bar: About, Quit, the Edit items that copy and paste in the webview, and
/// View's Toggle Full Screen.
/// It replaces Tauri's default, whose Close Window (Cmd+W), Minimize (Cmd+M) and Hide (Cmd+H)
/// would take those chords from the window hotkeys when Settings makes Cmd their modifier.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn mac_menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                &app.package_info().name,
                true,
                &[
                    &PredefinedMenuItem::about(app, None, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::quit(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Edit",
                true,
                &[
                    &PredefinedMenuItem::undo(app, None)?,
                    &PredefinedMenuItem::redo(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::cut(app, None)?,
                    &PredefinedMenuItem::copy(app, None)?,
                    &PredefinedMenuItem::paste(app, None)?,
                    &PredefinedMenuItem::select_all(app, None)?,
                ],
            )?,
            // macOS gives Globe+F (fn+F) to whichever menu item sends toggleFullScreen:, so
            // without this item the shortcut does nothing. Its own Ctrl+Cmd+F works too.
            &Submenu::with_items(app, "View", true, &[&PredefinedMenuItem::fullscreen(app, None)?])?,
        ],
    )
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(mac_menu);
    // Only one app can hold the terminal host, so a second launch shows the first, and hands it the
    // paths it was given (`tri .`, cli.rs). Not in a debug build, which runs beside the installed app.
    #[cfg(all(desktop, not(debug_assertions)))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
        let argv: Vec<std::ffi::OsString> = argv.into_iter().map(Into::into).collect();
        cli::queue(app, &argv, std::path::Path::new(&cwd));
        show_main(app)
    }));
    builder
        .on_window_event(|window, event| {
            let app = window.app_handle();
            if let tauri::WindowEvent::Focused(true) = event && matches!(window.label(), "main" | second::LABEL) {
                let _ = app.emit("screen-focused", window.label());
            }
            #[cfg(windows)]
            if let tauri::WindowEvent::Moved(_) = event {
                browser::window_moved(window);
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == second::LABEL {
                    api.prevent_close();
                    second::close_requested(app);
                    return;
                }
                let running = app.state::<Arc<terminal::pty::Ptys>>().running();
                if window.label() == "main" && running > 0 && let Some(tray) = app.try_state::<Tray>() {
                    api.prevent_close();
                    let _ = tray.0.set_tooltip(Some(format!("tri-code: {running} terminals running")));
                    let _ = window.hide();
                    if let Some(w) = app.get_window(second::LABEL) {
                        let _ = w.hide();
                    }
                } else if window.label() == "main" && let Some(w) = app.get_window(second::LABEL) {
                    // The app ends with its last window, and this one is nothing without the main page.
                    let _ = w.destroy();
                }
            }
        })
        .plugin(browser::DialogPlugin::new())
        // Its click script goes into every page, browser panes too, where it stops target=_blank links and
        // asks for a command pages may not use, so they did nothing. The app opens its own links itself.
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(Arc::new(terminal::pty::Ptys::default()))
        .manage(cli::Pending::default())
        .setup(|app| {
            // A first launch with paths (`tri .` with the app closed) opens them once the UI loads.
            if let Ok(cwd) = std::env::current_dir() {
                cli::queue(app.handle(), &std::env::args_os().collect::<Vec<_>>(), &cwd);
            }
            let ptys = Arc::clone(app.state::<Arc<terminal::pty::Ptys>>().inner());
            let hub = agents::agent_windows::AgentWindows::new(app.handle().clone(), Arc::clone(&ptys));
            agents::agent_windows::serve(Arc::clone(&hub));
            agents::agent_setup::prepare(app.handle().clone());
            ptys.configure(app.path().app_local_data_dir()?, Arc::clone(&hub));
            app.manage(hub);
            match build_tray(app) {
                Ok(tray) => {
                    app.manage(Tray(tray));
                }
                Err(e) => eprintln!("no tray icon, closing the window will quit: {e}"),
            }
            app.manage(phone::Phone::new(app.handle().clone(), ptys));
            // The main window is built here rather than in tauri.conf.json: browser
            // panes are child webviews, and a plain Window with an auto-resizing
            // main webview is what lets children be positioned freely on every OS.
            let window = tauri::window::WindowBuilder::new(app, "main")
                .title(format!("tri-code v{}", app.package_info().version))
                .inner_size(1280.0, 800.0)
                .min_inner_size(640.0, 400.0)
                .build()?;
            #[cfg(windows)]
            altspace::install(&window);
            let size = window.inner_size()?.to_logical::<f64>(window.scale_factor()?);
            // Without the native drop handler, HTML drag and drop works on Windows too: reordering
            // commands and favourites, dropping images on an issue.
            // The `devtools` feature is for browser windows (browser/debug.rs); the app's own DevTools stay in debug builds.
            let opener = app.handle().clone();
            let main = WebviewBuilder::new("main", WebviewUrl::App(Default::default()))
                .on_new_window(move |url, features| second::on_new_window(&opener, &url, features))
                .auto_resize()
                .disable_drag_drop_handler()
                .devtools(cfg!(debug_assertions));
            // Not the default folder, which is the Personal profile's: its extensions stay out of here.
            #[cfg(windows)]
            let main = main.data_directory(browser::ui_data(app.handle())?);
            // The Second Window is drawn by this page, so it has to keep going while its own window is
            // covered or minimised. WebKit would slow its timers down (macOS 14+).
            #[cfg(target_os = "macos")]
            let main = main.background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
            #[cfg(target_os = "linux")]
            let main = if browser::gtk::framed() {
                main.initialization_script("window.__TRICODE_FRAMED_BROWSERS__ = true;")
            } else {
                main
            };
            let _main = window.add_child(main, LogicalPosition::new(0.0, 0.0), size)?;
            #[cfg(windows)]
            altspace::forward(app.handle(), &_main);
            #[cfg(windows)]
            filedrop::install(app.handle(), &_main);
            #[cfg(target_os = "linux")]
            browser::gtk::allow_window_open(&_main)?;
            #[cfg(target_os = "linux")]
            if !browser::gtk::framed() {
                browser::gtk::install(&_main)?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            second::second_close,
            second::screen_focus,
            terminal::pty::pty_spawn,
            terminal::pty::pty_write,
            terminal::pty::pty_resize,
            terminal::pty::pty_kill,
            terminal::pty::pty_reap,
            terminal::pty::remote_kill_session,
            leftovers::leftovers_local,
            leftovers::leftovers_end,
            leftovers::leftovers_remote,
            leftovers::leftovers_checkouts,
            mdpdf::md_pdf,
            mdpdf::md_pdf_open,
            media::media_watch,
            media::media_unwatch,
            media::media_control,
            agents::agent_windows::agent_allowed,
            agents::agent_windows::agent_open_failed,
            agents::agent_windows::agent_tools,
            agents::agent_windows::agent_builtin_tools,
            agents::agent_windows::agent_ui_done,
            agents::agent_windows::agent_worktree_made,
            agents::agent_setup::agent_setup_status,
            agents::agent_setup::agent_setup_install,
            agents::agent_setup::agent_setup_remove,
            agents::agent_setup::commands_present,
            cli::cli_take,
            cli::cli_status,
            cli::cli_install,
            cli::cli_remove,
            environments::dirs::list_dirs,
            environments::newfolder::make_folder,
            environments::newfolder::git_clone,
            environments::newfolder::git_clone_cancel,
            appearance::fonts::font_list,
            grammars::grammar_list,
            grammars::grammar_read,
            grammars::grammar_install,
            grammars::grammar_remove,
            git::folders::folder_repos,
            git::folders::folder_copy,
            git::ignored::ignored_files,
            git::ignored::ignored_copy,
            git::folders::folder_changes,
            git::folders::folder_finish,
            git::folders::worktree_dir_delete,
            environments::envs::ssh_hosts,
            environments::envs::scan_logos,
            shared::envssh::env_ssh_set,
            shared::envssh::env_pin_hash,
            shared::envssh::env_lock,
            shared::envssh::env_unlock,
            shared::envssh::env_forget_lock,
            shared::fs::list_files,
            shared::fs::list_files_many,
            shared::fs::read_file,
            shared::fs::read_image,
            shared::fs::read_media,
            shared::fs::write_file,
            shared::fs::create_file,
            shared::fs::delete_path,
            shared::fs::rename_path,
            shared::fs::stamps,
            transfer::transfer_items,
            transfer::transfer_download,
            transfer::transfer_upload,
            transfer::transfer_cancel,
            git::git_status,
            git::folder_status,
            git::git_diff,
            git::git_is_repo,
            git::git_head_text,
            git::git_range,
            git::git_show,
            git::git_stage,
            git::git_unstage,
            git::git_commit,
            git::git_push,
            git::git_remotes,
            git::git_incoming,
            git::git_pull,
            git::git_op,
            git::git_discard,
            git::git_restore_saved,
            git::git_untrack,
            git::git_ignore,
            git::git_stash_list,
            git::git_stash_push,
            git::git_stash_op,
            git::git_stash_show,
            git::git_set_base,
            git::gh_pr_edit_base,
            git::gh_pr_view,
            git::gh_pr_create,
            git::gh_pr_merge,
            git::actions::gh_runs,
            git::actions::gh_run_jobs,
            git::actions::gh_job_log,
            git::actions::gh_run_do,
            git::actions::gh_workflows,
            git::actions::gh_workflow_run,
            git::actions::git_file_at,
            git::actions::git_find_file,
            git::git_worktrees,
            git::git_branches,
            git::git_fetch,
            git::git_worktree_add,
            git::git_worktree_remove,
            git::git_worktree_prune,
            git::git_branch_delete,
            git::git_switch_create,
            git::switch::git_switch,
            git::git_push_delete,
            git::git_draft,
            git::project_files,
            db::db_open,
            db::db_close,
            db::db_schema,
            db::db_structure,
            db::db_rows,
            db::db_run,
            db::db_result_rows,
            db::db_csv,
            db::db_export,
            db::db_cancel,
            db::db_apply,
            db::db_env_vars,
            db::db_secret_set,
            db::sheet_read,
            docker::docker_ps,
            docker::docker_action,
            docker::docker_logs,
            docker::docker_events,
            docker::docker_stop,
            docker::docker_forward,
            docker::docker_unforward,
            sbx::sbx_where,
            sbx::sbx_cli,
            sbx::sandbox_gitdir_relative,
            sbx::sandbox_git_identity,
            sbx::sbx_remote_shims,
            monitor::monitor_start,
            monitor::monitor_stop,
            monitor::monitor_end,
            news::news_fetch,
            news::news_page,
            news::news_load,
            news::news_save,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_open,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_start,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_retry,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_account_add,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_account_set,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_account_remove,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_pin_set,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_unlock,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_lock,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_relock,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_chats,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_messages,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_send,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_send_file,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_react,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_answered,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_members,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_edit,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_delete,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_star,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_starred,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_pin,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_pinned,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_ask,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_vote,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_send_voice,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_played,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_chat_set,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_online,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_present,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_typing,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_resend,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_read,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_media,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_picture,
            #[cfg(feature = "whatsapp")]
            whatsapp::wa_save,
            browser::forward::forward_port,
            browser::forward::forward_dir,
            browser::forward::forward_close,
            browser::forward::remote_listening,
            shared::devfs::dev_read,
            shared::devfs::dev_write,
            shared::devfs::save_pasted_image,
            issues::plane::plane_sync,
            issues::plane::plane_set_state,
            issues::plane::plane_set_labels,
            issues::plane::plane_create_issue,
            issues::plane::plane_update_issue,
            issues::plane::plane_set_dates,
            issues::plane::plane_comments,
            issues::plane::plane_add_comment,
            issues::plane::plane_upload_asset,
            issues::plane::plane_check_token,
            issues::github::gh_repo,
            issues::github::gh_issues_sync,
            issues::github::gh_issue_create,
            issues::github::gh_assignees,
            issues::github::gh_issue_set_state,
            issues::github::gh_issue_labels,
            issues::github::gh_issue_edit,
            issues::github::gh_issue_comments,
            issues::github::gh_issue_comment,
            issues::github::gh_feedback,
            shared::store::state_load,
            shared::store::state_save,
            shared::store::config_write,
            shared::store::config_read,
            appearance::themes::themes_folder,
            appearance::themes::themes_list,
            appearance::themes::theme_write,
            appearance::themes::theme_remove,
            workflows::workflows_list,
            workflows::workflow_load,
            workflows::workflow_save,
            workflows::workflow_delete,
            workflows::workflow_programs,
            tour::tour_folder,
            browser::browser_open,
            browser::browser_bounds,
            browser::browser_show,
            browser::browser_hide,
            browser::browser_close,
            browser::browser_close_all,
            browser::browser_navigate,
            browser::browser_autofill,
            browser::browser_profile_erase,
            browser::browser_profiles_supported,
            browser::passwords::browser_password_answer,
            browser::passwords::browser_passwords,
            browser::passwords::browser_password_forget,
            browser::browser_pick,
            browser::browser_picture,
            browser::history::history_load,
            browser::history::history_save,
            browser::history::history_erase,
            browser::browser_back,
            browser::browser_forward,
            browser::browser_reload,
            browser::browser_focus,
            browser::browser_focus_app,
            browser::keys::browser_keys,
            browser::browser_download,
            browser::debug::browser_devtools,
            browser::debug::browser_cdp,
            browser::downloads::download_open,
            browser::downloads::download_reveal,
            browser::downloads::download_cancel,
            browser::downloads::downloads_folder,
            browser::extensions::extension_list,
            browser::extensions::extension_install,
            browser::extensions::extension_install_store,
            browser::extensions::extension_enable,
            browser::extensions::extension_pin,
            browser::extensions::extension_remove,
            browser::extensions::extension_popup,
            browser::extensions::extension_popup_close,
            appearance::bg::bg_pick,
            appearance::bg::bg_import,
            appearance::bg::bg_video,
            appearance::bg::app_front,
            appearance::bg::bg_save,
            appearance::bg::bg_load,
            appearance::bg::bg_delete,
            appearance::bg::icon_save,
            appearance::bg::icon_load,
            appearance::bg::icon_delete,
            appearance::bg::sound_save,
            appearance::bg::sound_load,
            appearance::bg::sound_delete,
            appearance::syssounds::system_sounds,
            appearance::syssounds::system_sound_load,
            usage::claude_usage,
            usage::command_code_usage,
            phone::phone_start,
            phone::phone_stop,
            phone::phone_status,
            phone::phone_pair,
            phone::phone_forget,
            phone::phone_config,
            phone::phone_snapshot,
            phone::phone_tails,
            phone::phone_reply,
            phone::phone_push,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                app.state::<Arc<phone::Phone>>().shutdown();
                // Terminals carry on in the host; the next launch attaches to them.
                app.state::<Arc<terminal::pty::Ptys>>().detach();
                db::close_all();
                docker::close_all();
                monitor::close_all();
                #[cfg(feature = "whatsapp")]
                whatsapp::close();
                media::media_unwatch();
                browser::forward::close_all();
            }
        });
}
