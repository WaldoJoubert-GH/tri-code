//! The Second Window (src/app/second): another OS window on the active project, showing a different
//! workspace. The main webview opens it with `window.open`, so both pages share one JavaScript heap
//! and the main page draws into it: a terminal or an unsaved buffer moves over as it is, and there is
//! no state to keep in step. Here its OS window is made, closed and focused. Browser pages are child
//! webviews, so they are reparented to it (`browser::browser_bounds`).

use tauri::webview::{NewWindowFeatures, NewWindowResponse};
use tauri::{AppHandle, Emitter, Manager, Url, WebviewUrl, WebviewWindowBuilder, Wry};
use tokio::sync::Mutex;

/// The Second Window's label, and its webview's.
pub const LABEL: &str = "second";
/// The page it loads (public/second.html).
const PAGE: &str = "/second.html";

/// Held while any webview is being made. Tauri keeps a lock for as long as that takes and handles
/// window messages meanwhile, `window.open` among them; making the Second Window then would wait on
/// that same lock, on the same thread, forever.
pub static MAKING: Mutex<()> = Mutex::const_new(());

/// Answers the main webview's `window.open`: the Second Window's page gets a window, anything else none.
/// Refused while another webview is being made; the page asks again.
pub fn on_new_window(app: &AppHandle, url: &Url, features: NewWindowFeatures) -> NewWindowResponse<Wry> {
    if url.path() != PAGE || app.get_window(LABEL).is_some() {
        return NewWindowResponse::Deny;
    }
    let Ok(_making) = MAKING.try_lock() else { return NewWindowResponse::Deny };
    match open(app, features) {
        Ok(window) => NewWindowResponse::Create { window },
        Err(e) => {
            eprintln!("the second window didn't open: {e}");
            NewWindowResponse::Deny
        }
    }
}

fn open(app: &AppHandle, features: NewWindowFeatures) -> tauri::Result<tauri::WebviewWindow> {
    // `window.open` loads the page itself; a webview given to it must start blank.
    // WebKit gives it the main webview's message handlers, and wry takes its handler off again when the
    // webview goes: off the main one too, as they are the same. So it gets a set of its own.
    #[cfg(target_os = "macos")]
    if let Some(mtm) = objc2::MainThreadMarker::new() {
        // SAFETY: on the main thread, with the live configuration WebKit just handed over.
        unsafe {
            let own = objc2_web_kit::WKUserContentController::new(mtm);
            features.opener().target_configuration.setUserContentController(&own);
        }
    }
    let blank = Url::parse("about:blank").expect("a valid address");
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(blank))
        .window_features(features)
        .title("tri-code")
        .inner_size(1100.0, 760.0)
        .min_inner_size(480.0, 320.0)
        // As on the main webview: HTML drag and drop needs it off on Windows.
        .disable_drag_drop_handler()
        .on_document_title_changed(|window, title| {
            let _ = window.set_title(&title);
        })
        .build()?;
    #[cfg(target_os = "linux")]
    if !crate::browser::gtk::framed() {
        if let Err(e) = crate::browser::gtk::install(window.as_ref()) {
            eprintln!("browser pages can't be drawn in the second window: {e}");
        }
    }
    // On a computer with another monitor, that is what it is for.
    let here = app.get_window("main").and_then(|w| w.current_monitor().ok().flatten());
    let other = window.available_monitors()?.into_iter().find(|m| here.as_ref().is_some_and(|h| h.position() != m.position()));
    if let Some(m) = other {
        window.set_position(*m.position())?;
        window.maximize()?;
    }
    #[cfg(windows)]
    {
        if let Some(w) = app.get_window(LABEL) {
            crate::altspace::install(&w);
        }
        crate::altspace::forward(app, window.as_ref());
        crate::filedrop::install(app, window.as_ref());
    }
    Ok(window)
}

/// The user closed it. The page is told first, so it can take its terminals back out of the
/// window before `second_close` ends it.
pub fn close_requested(app: &AppHandle) {
    let _ = app.emit("second-closing", ());
}

/// Ends the Second Window. Its browser pages go back to the main window (hidden, until the canvas
/// places them), or they would be closed with it.
#[tauri::command]
pub async fn second_close(app: AppHandle) -> Result<(), String> {
    let Some(window) = app.get_window(LABEL) else { return Ok(()) };
    for (label, webview) in app.webviews() {
        if label.starts_with("browser-") && webview.window().label() == LABEL {
            webview.hide().map_err(|e| e.to_string())?;
            crate::browser::move_to(&app, &webview, None)?;
        }
    }
    window.destroy().map_err(|e| e.to_string())
}

/// Brings a window of the app ("main" or "second") to the front and gives its page the keyboard.
#[tauri::command]
pub async fn screen_focus(app: AppHandle, screen: String) -> Result<(), String> {
    let label = if screen == LABEL { LABEL } else { "main" };
    app.get_window(label).ok_or("no such window")?.set_focus().map_err(|e| e.to_string())?;
    app.get_webview(label).ok_or("no such page")?.set_focus().map_err(|e| e.to_string())
}
