//! Native browser panes: child webviews embedded in the main window and tiled
//! by the frontend. Coordinates are logical pixels relative to the main window.

#[cfg(windows)]
pub(crate) mod crx;
pub(crate) mod debug;
pub(crate) mod downloads;
pub(crate) mod extensions;
pub(crate) mod forward;
#[cfg(target_os = "linux")]
pub(crate) mod gtk;
pub(crate) mod history;
pub(crate) mod keys;
pub(crate) mod passwords;
mod shot;

use std::path::PathBuf;

use serde::Serialize;
use tauri::ipc::Invoke;
use tauri::plugin::{Plugin, TauriPlugin};
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Runtime, Url, Webview, WebviewBuilder, WebviewUrl};

#[derive(Clone, Serialize)]
struct NavPayload {
    label: String,
    url: String,
    loading: bool,
}

#[derive(Clone, Serialize)]
struct OpenPayload {
    label: String,
    url: String,
    /// Ctrl/Cmd+click or middle-click: open behind the current page.
    background: bool,
}

#[derive(Clone, Serialize)]
struct TitlePayload {
    label: String,
    title: String,
}

#[derive(Clone, Serialize)]
struct IconPayload {
    label: String,
    icon: String,
}

/// A site icon the app's own webview may load: http(s) or an inline image, nothing else.
fn icon_ok(icon: &str) -> bool {
    icon.starts_with("https://") || icon.starts_with("http://") || icon.starts_with("data:image/")
}

/// Ctrl/Cmd+click and middle-click reach on_new_window looking the same as target=_blank, so
/// the page reports them as a navigation to this host instead, which on_navigation cancels:
/// `/open?u=` for a background page, `/pick?d=&to=&new=` for a Select element or Screenshot
/// result (with `&shots=&vw=&k=` when it carries screenshots), `/capture?k=` for a snapshot
/// (shot.rs).
const BG_HOST: &str = "tricode.invalid";

/// Select element: dormant until browser_pick starts it.
const PICK_SCRIPT: &str = include_str!("pick.js");

/// Injected into every page: turns a modified or middle click on a link into a BG_HOST navigation.
const LINK_SCRIPT: &str = r#"(() => {
  const open = (e) => {
    if (!(e.button === 1 || (e.button === 0 && (e.ctrlKey || e.metaKey)))) return;
    const a = e.composedPath().find((n) => n instanceof HTMLAnchorElement);
    if (!a || !/^https?:/.test(a.href) || a.hasAttribute("download")) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    location.href = "https://tricode.invalid/open?u=" + encodeURIComponent(a.href);
  };
  addEventListener("click", open, true);
  addEventListener("auxclick", open, true);
})();"#;

/// macOS and Linux: reports the icon a page declares as a BG_HOST navigation (`/favicon?u=`),
/// once the page has loaded (a navigation started mid-load could stop it) and again when <head>
/// changes it. WebView2 reports icons natively instead (watch_favicon). Top frame only.
#[cfg(not(windows))]
const FAVICON_SCRIPT: &str = r#"(() => {
  if (window.top !== window) return;
  let sent = "";
  const size = (l) => parseInt(((l.sizes && l.sizes.value) || "").split(/x/i)[0]) || 0;
  // An SVG first (sharp at any size), then the declared size nearest 32px; touch icons last.
  const score = (l) => (/svg/i.test(l.type) ? 0 : 1 + Math.abs((size(l) || 32) - 32) + (/apple/i.test(l.rel) ? 1000 : 0));
  const best = () => {
    const links = [...document.querySelectorAll('link[rel~="icon" i], link[rel~="apple-touch-icon" i]')].filter((l) => l.href);
    return links.sort((a, b) => score(a) - score(b))[0]?.href || "";
  };
  const report = () => {
    const href = best();
    if (!href || href === sent || href.length > 32768) return;
    sent = href;
    location.href = "https://tricode.invalid/favicon?u=" + encodeURIComponent(href);
  };
  const watch = () => {
    report();
    if (document.head) new MutationObserver(report).observe(document.head, { childList: true, subtree: true, attributes: true, attributeFilter: ["href", "rel"] });
  };
  document.readyState === "complete" ? watch() : addEventListener("load", watch, { once: true });
})();"#;

/// tauri-plugin-dialog without its init script, which replaces `alert` and `confirm` in every
/// webview. In a browser pane its IPC is denied, so nothing shows, and its async `confirm` returns
/// a truthy Promise, so `if (confirm(...))` goes ahead unasked. No later script can undo it: plugin
/// scripts run first and the originals are gone. The app itself asks through `ask` in ui.ts.
pub struct DialogPlugin<R: Runtime>(TauriPlugin<R>);

impl<R: Runtime> DialogPlugin<R> {
    pub fn new() -> Self {
        Self(tauri_plugin_dialog::init())
    }
}

impl<R: Runtime> Plugin<R> for DialogPlugin<R> {
    fn name(&self) -> &'static str {
        self.0.name()
    }

    fn initialize(&mut self, app: &AppHandle<R>, config: serde_json::Value) -> Result<(), Box<dyn std::error::Error>> {
        self.0.initialize(app, config)
    }

    fn extend_api(&mut self, invoke: Invoke<R>) -> bool {
        self.0.extend_api(invoke)
    }
}

fn is_web(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
}

/// Parses a URL; an empty string means `about:blank`.
fn parse_url(url: &str) -> Result<Url, String> {
    let url = url.trim();
    let url = if url.is_empty() { "about:blank" } else { url };
    Url::parse(url).map_err(|e| format!("invalid url {url}: {e}"))
}

pub(crate) fn find(app: &AppHandle, label: &str) -> Result<Webview, String> {
    app.get_webview(label).ok_or_else(|| format!("no browser {label}"))
}

/// On Linux Tauri ignores a child webview's bounds, so browser_gtk places it instead.
#[cfg(target_os = "linux")]
fn set_bounds(webview: &Webview, x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
    crate::browser::gtk::place(webview, x, y, width, height)
}

#[cfg(not(target_os = "linux"))]
fn set_bounds(webview: &Webview, x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
    // Both at once: `set_size` alone keeps the position it reads back, and for a page that changed
    // windows wry measures that from the old one, which put the page off the screen.
    let bounds = tauri::Rect { position: LogicalPosition::new(x, y).into(), size: LogicalSize::new(width, height).into() };
    webview.set_bounds(bounds).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    tell_position(webview)?;
    Ok(())
}

/// WebView2 places a page's dropdowns and menus by where it last heard its window was, and wry only
/// tells a webview that fills its window. So a page is told when it is placed, and when its window moves.
#[cfg(windows)]
fn tell_position(webview: &Webview) -> Result<(), String> {
    webview
        .with_webview(|pw| {
            // SAFETY: a COM call on the webview's own controller, on the thread with_webview runs us on.
            if let Err(e) = unsafe { pw.controller().NotifyParentWindowPositionChanged() } {
                eprintln!("a page doesn't know its window moved: {e}");
            }
        })
        .map_err(|e| e.to_string())
}

/// One of the app's windows moved: its pages are told.
#[cfg(windows)]
pub fn window_moved(window: &tauri::Window) {
    for webview in window.webviews().iter().filter(|w| w.label().starts_with("browser-") || w.label().starts_with(extensions::POPUP)) {
        if let Err(e) = tell_position(webview) {
            eprintln!("a page doesn't know its window moved: {e}");
        }
    }
}

/// The Browser Profile that keeps the data from before profiles, so nobody is signed out by them. It is
/// in Tauri's default data folder, which on Windows the app's own webviews don't use (`ui_data`).
const DEFAULT_PROFILE: &str = "default";

/// A Browser Profile's data folder (cookies, storage, history, saved passwords, autofill):
/// `<app_local_data_dir>/profiles/<id>`, or None for the default profile.
fn profile_dir(app: &AppHandle, profile: &str) -> Result<Option<PathBuf>, String> {
    if profile.is_empty() || profile == DEFAULT_PROFILE {
        return Ok(None);
    }
    if !profile.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err(format!("invalid profile id {profile}"));
    }
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    Ok(Some(dir.join("profiles").join(profile)))
}

/// WKWebView keeps a profile's data in a store named by 16 bytes rather than a folder.
#[cfg(target_os = "macos")]
fn store_id(profile: &str) -> [u8; 16] {
    use sha2::{Digest, Sha256};
    let mut id = [0u8; 16];
    id.copy_from_slice(&Sha256::digest(format!("tri-code profile {profile}"))[..16]);
    id
}

/// WKWebView keeps separate data stores only from macOS 14. Before that wry quietly falls back to
/// the shared store, so profiles other than the default are refused there rather than mixing sign-ins.
#[cfg(target_os = "macos")]
fn stores_supported() -> bool {
    static OK: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *OK.get_or_init(|| {
        std::process::Command::new("sw_vers")
            .arg("-productVersion")
            .output()
            .ok()
            .and_then(|o| String::from_utf8(o.stdout).ok())
            .and_then(|v| v.trim().split('.').next()?.parse::<u32>().ok())
            .is_some_and(|major| major >= 14)
    })
}

#[cfg(not(target_os = "macos"))]
fn stores_supported() -> bool {
    true
}

/// Whether this system can keep Browser Profiles apart (false before macOS 14).
#[tauri::command]
pub fn browser_profiles_supported() -> bool {
    stores_supported()
}

/// Waits off the async runtime's threads (tokio here has no timer).
async fn pause(ms: u64) {
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(std::time::Duration::from_millis(ms))).await;
}

/// Form autofill and password saving. WebView2 only: the builder can turn off form autofill,
/// but password saving (off by default) is only reachable through the WebView2 settings.
#[cfg(windows)]
fn set_autofill(webview: &Webview, autofill: bool, passwords: bool) -> Result<(), String> {
    webview
        .with_webview(move |pw| {
            use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings4;
            use windows_core::Interface;
            let set = || -> windows_core::Result<()> {
                // SAFETY: COM calls on the webview's own controller, on the thread with_webview runs us on.
                unsafe {
                    let settings = pw.controller().CoreWebView2()?.Settings()?.cast::<ICoreWebView2Settings4>()?;
                    settings.SetIsGeneralAutofillEnabled(autofill)?;
                    settings.SetIsPasswordAutosaveEnabled(passwords)
                }
            };
            if let Err(e) = set() {
                eprintln!("browser autofill settings failed: {e}");
            }
        })
        .map_err(|e| e.to_string())
}

#[cfg(not(windows))]
fn set_autofill(_webview: &Webview, _autofill: bool, _passwords: bool) -> Result<(), String> {
    Ok(())
}

/// WebView2: reports the page's icon as `browser-icon` whenever it changes. The script that does
/// this elsewhere would navigate the page, which can fire its beforeunload ("Leave site?").
#[cfg(windows)]
fn watch_favicon(app: &AppHandle, webview: &Webview, label: &str) -> Result<(), String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_15;
    use webview2_com::{FaviconChangedEventHandler, take_pwstr};
    use windows_core::{Interface, PWSTR};
    let (app, label) = (app.clone(), label.to_string());
    webview
        .with_webview(move |pw| {
            let hook = || -> windows_core::Result<()> {
                // SAFETY: COM calls on the webview's own controller, on the thread with_webview runs us on.
                let core = unsafe { pw.controller().CoreWebView2()?.cast::<ICoreWebView2_15>()? };
                let handler = FaviconChangedEventHandler::create(Box::new(move |sender, _| {
                    let Some(core) = sender.and_then(|s| s.cast::<ICoreWebView2_15>().ok()) else { return Ok(()) };
                    let mut uri = PWSTR::null();
                    unsafe { core.FaviconUri(&mut uri)? };
                    let icon = take_pwstr(uri);
                    // An empty URI (no icon yet) leaves the /favicon.ico guess in place.
                    if icon_ok(&icon) {
                        let _ = app.emit("browser-icon", IconPayload { label: label.clone(), icon });
                    }
                    Ok(())
                }));
                let mut token = 0i64;
                unsafe { core.add_FaviconChanged(&handler, &mut token) }
            };
            if let Err(e) = hook() {
                eprintln!("browser favicon hook failed: {e}");
            }
        })
        .map_err(|e| e.to_string())
}

/// The data folder of the app's own webviews: `<app_local_data_dir>/app-ui`. Apart from every Browser
/// Profile's, so extensions, which can reach every page of their data folder, can't reach the app's
/// commands. Every webview of the app that isn't a browser page is made with it.
#[cfg(windows)]
pub fn ui_data(app: &AppHandle) -> tauri::Result<PathBuf> {
    Ok(app.path().app_local_data_dir()?.join("app-ui"))
}

/// Gives a webview a Browser Profile's data. WebView2 runs one browser process per data folder and
/// refuses a webview whose options differ from those it was started with, so every webview of a
/// profile (its pages, an extension's popup) is made through here.
fn in_profile(builder: WebviewBuilder<tauri::Wry>, app: &AppHandle, profile: &str, debug_port: Option<u16>) -> Result<WebviewBuilder<tauri::Wry>, String> {
    let dir = profile_dir(app, profile)?;
    if dir.is_some() && !stores_supported() {
        return Err("browser profiles need macOS 14 or later".into());
    }
    // Remote debugging isn't offered for the default profile.
    #[cfg(windows)]
    let debug_port = debug_port.filter(|_| dir.is_some());
    let builder = match dir {
        #[cfg(target_os = "macos")]
        Some(_) => builder.data_store_identifier(store_id(profile)),
        #[cfg(not(target_os = "macos"))]
        Some(dir) => builder.data_directory(dir),
        None => builder,
    };
    #[cfg(windows)]
    let builder = {
        let builder = builder.browser_extensions_enabled(true);
        match debug_port {
            Some(port) => builder.additional_browser_args(&debug::browser_args(port)),
            None => builder,
        }
    };
    #[cfg(not(windows))]
    let _ = debug_port;
    Ok(builder)
}

/// How long a window made by `blank_window` may stay empty.
#[cfg(windows)]
const BLANK_LIMIT: std::time::Duration = std::time::Duration::from_secs(60);

/// Answers a page's `window.open()` without an address. Sites do that to be allowed a new tab while the
/// click is fresh, and give it its address once they know it, so they need a real window back: a hidden
/// one, whose first address opens as a page beside the opener instead. One the site writes into
/// (a report, a print view) has no address to open, so that window is shown.
#[cfg(windows)]
fn blank_window(app: &AppHandle, opener: &str, features: tauri::webview::NewWindowFeatures) -> NewWindowResponse<tauri::Wry> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    // As for the Second Window: with another webview being made, WebView2 makes this one itself.
    let Ok(_making) = crate::second::MAKING.try_lock() else { return NewWindowResponse::Allow };
    let label = format!("blank-{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let blank = Url::parse("about:blank").expect("a valid address");
    let (nav_app, nav_label, opener) = (app.clone(), label.clone(), opener.to_string());
    let window = tauri::WebviewWindowBuilder::new(app, &label, WebviewUrl::External(blank))
        .window_features(features)
        .title("New page")
        .inner_size(1000.0, 760.0)
        .visible(false)
        .focused(false)
        .on_navigation(move |url| {
            if !is_web(url) {
                return true;
            }
            let _ = nav_app.emit("browser-open", OpenPayload { label: opener.clone(), url: url.to_string(), background: false });
            let (app, label) = (nav_app.clone(), nav_label.clone());
            // Not from inside the webview's own callback.
            tauri::async_runtime::spawn(async move {
                if let Some(w) = app.get_webview_window(&label) {
                    let _ = w.destroy();
                }
            });
            false
        })
        .on_document_title_changed(|window, title| {
            let _ = window.set_title(&title);
        })
        .build();
    let window = match window {
        Ok(w) => w,
        Err(e) => {
            eprintln!("a page's new window didn't open: {e}");
            return NewWindowResponse::Allow;
        }
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        const WRITTEN: &str = r#"{"expression":"!!document.body && (document.body.innerText.trim() !== '' || !!document.body.querySelector('img,svg,canvas,iframe,embed,object'))"}"#;
        let started = std::time::Instant::now();
        let mut written = 0;
        while started.elapsed() < BLANK_LIMIT {
            pause(500).await;
            let Some(w) = app.get_webview_window(&label) else { return };
            let Ok(answer) = debug::cdp_call(w.as_ref(), "Runtime.evaluate".into(), WRITTEN.into()).await else { continue };
            let has = serde_json::from_str::<serde_json::Value>(&answer).is_ok_and(|v| v["result"]["value"] == true);
            written = if has { written + 1 } else { 0 };
            // Twice, since some sites write "Loading…" just before the address.
            if written == 2 {
                let _ = w.show();
                let _ = w.set_focus();
                return;
            }
        }
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.destroy();
        }
    });
    NewWindowResponse::Create { window }
}

/// Creates the browser webview, or navigates and repositions it if it exists. A `hidden` one
/// loads behind the shown page (a background tab). `profile` is the Browser Profile whose data
/// it uses (unset: the default); `autofill` and `passwords` are that profile's switches, and
/// `debug_port` its remote debugging port (WebView2, never the default profile).
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn browser_open(
    app: AppHandle,
    label: String,
    screen: Option<String>,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    hidden: Option<bool>,
    profile: Option<String>,
    autofill: Option<bool>,
    passwords: Option<bool>,
    debug_port: Option<u16>,
) -> Result<(), String> {
    let url = parse_url(&url)?;
    if let Some(webview) = app.get_webview(&label) {
        webview.navigate(url).map_err(|e| e.to_string())?;
        move_to(&app, &webview, screen.as_deref())?;
        set_bounds(&webview, x, y, width, height)?;
        let shown = if hidden == Some(true) { webview.hide() } else { webview.show() };
        return shown.map_err(|e| e.to_string());
    }
    let window = window_of(&app, screen.as_deref())?;
    let nav_app = app.clone();
    let title_app = app.clone();
    let nav_label = label.clone();
    let title_label = label.clone();
    let (bg_app, bg_label) = (app.clone(), label.clone());
    let (new_app, new_label) = (app.clone(), label.clone());
    let builder = WebviewBuilder::new(&label, WebviewUrl::External(url))
        .initialization_script(LINK_SCRIPT)
        .initialization_script(PICK_SCRIPT)
        .on_navigation(move |url| {
            if url.host_str() != Some(BG_HOST) {
                return true;
            }
            let param = |name: &str| {
                url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned())
            };
            if url.path() == "/favicon" {
                let icon = param("u").unwrap_or_default();
                if icon_ok(&icon) {
                    let _ = bg_app.emit("browser-icon", IconPayload { label: bg_label.clone(), icon });
                }
                return false;
            }
            if url.path() == "/capture" {
                crate::browser::shot::on_capture(&bg_app, &bg_label, &param("k").unwrap_or_default());
                return false;
            }
            if url.path() == "/pick" {
                let payload = crate::browser::shot::PickPayload {
                    label: bg_label.clone(),
                    text: param("d").unwrap_or_default(),
                    to: param("to").unwrap_or_default(),
                    new: param("new").unwrap_or_default(),
                    images: Vec::new(),
                    error: String::new(),
                    copy: param("copy").is_some_and(|v| v == "1"),
                    shot: param("shot").map(|v| v == "1"),
                };
                let rects = param("shots").and_then(|s| serde_json::from_str::<Vec<crate::browser::shot::Rect>>(&s).ok());
                match rects.filter(|r| !r.is_empty()) {
                    Some(rects) => {
                        let vw = param("vw").and_then(|v| v.parse().ok()).unwrap_or(0.0);
                        crate::browser::shot::on_send(&bg_app, &param("k").unwrap_or_default(), rects, vw, payload);
                    }
                    None => {
                        let _ = bg_app.emit("browser-pick", payload);
                    }
                }
                return false;
            }
            let target = param("u").and_then(|u| Url::parse(&u).ok());
            if let Some(target) = target.filter(is_web) {
                let _ = bg_app.emit(
                    "browser-open",
                    OpenPayload {
                        label: bg_label.clone(),
                        url: target.to_string(),
                        background: true,
                    },
                );
            }
            false
        })
        .on_new_window(move |url, features| {
            // Sized popups (OAuth, payments) talk back through window.opener: a real window.
            if features.size().is_some() {
                return NewWindowResponse::Allow;
            }
            #[cfg(windows)]
            if url.as_str() == "about:blank" {
                return blank_window(&new_app, &new_label, features);
            }
            if is_web(&url) {
                let _ = new_app.emit(
                    "browser-open",
                    OpenPayload {
                        label: new_label.clone(),
                        url: url.to_string(),
                        background: false,
                    },
                );
            }
            NewWindowResponse::Deny
        })
        .on_page_load(move |webview, payload| {
            #[cfg(target_os = "macos")]
            if payload.event() == PageLoadEvent::Finished {
                crate::browser::passwords::page_loaded(&webview, &nav_label, payload.url());
            }
            #[cfg(not(target_os = "macos"))]
            let _ = &webview;
            let _ = nav_app.emit(
                "browser-nav",
                NavPayload {
                    label: nav_label.clone(),
                    url: payload.url().to_string(),
                    loading: payload.event() == PageLoadEvent::Started,
                },
            );
        })
        .on_document_title_changed(move |_webview, title| {
            let _ = title_app.emit("browser-title", TitlePayload { label: title_label.clone(), title });
        });
    #[cfg(not(windows))]
    let builder = crate::browser::downloads::watch(builder, &app, &label).initialization_script(FAVICON_SCRIPT);
    let profile = profile.unwrap_or_default();
    let (autofill, passwords) = (autofill.unwrap_or(true), passwords.unwrap_or(true));
    // DevTools for every page (F12, the Debug Menu); the app's own webview keeps them for debug builds.
    let builder = builder.general_autofill_enabled(autofill).devtools(true);
    let builder = in_profile(builder, &app, &profile, debug_port)?;
    let making = crate::second::MAKING.lock().await;
    let webview = window
        .add_child(builder, LogicalPosition::new(x, y), LogicalSize::new(width, height))
        .map_err(|e| e.to_string())?;
    drop(making);
    #[cfg(target_os = "linux")]
    crate::browser::gtk::adopt(&webview, x, y, width, height)?;
    set_autofill(&webview, autofill, passwords)?;
    #[cfg(windows)]
    crate::browser::downloads::watch(&app, &webview, &label)?;
    #[cfg(windows)]
    crate::browser::debug::watch_console(&app, &webview, &label)?;
    #[cfg(windows)]
    watch_favicon(&app, &webview, &label)?;
    #[cfg(windows)]
    extensions::load(&app, &webview, &profile);
    crate::browser::keys::watch(&app, &webview, &label)?;
    #[cfg(target_os = "macos")]
    crate::browser::passwords::install(&app, &webview, &label, &profile, passwords)?;
    if hidden == Some(true) {
        webview.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The window a page belongs in: the Second Window when it is named and still there, else the main one.
fn window_of(app: &AppHandle, screen: Option<&str>) -> Result<tauri::Window, String> {
    screen
        .filter(|s| *s == crate::second::LABEL)
        .and_then(|s| app.get_window(s))
        .or_else(|| app.get_window("main"))
        .ok_or_else(|| "no main window".to_string())
}

/// Moves a page's webview to another of the app's windows, as it is: nothing reloads.
pub(crate) fn move_to(app: &AppHandle, webview: &Webview, screen: Option<&str>) -> Result<(), String> {
    let window = window_of(app, screen)?;
    if webview.window().label() == window.label() {
        return Ok(());
    }
    webview.reparent(&window).map_err(|e| e.to_string())?;
    #[cfg(target_os = "linux")]
    crate::browser::gtk::rehome(webview)?;
    Ok(())
}

/// Moves and resizes a browser webview (logical pixels), in the main window or the Second Window (`screen`).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn browser_bounds(
    app: AppHandle,
    label: String,
    screen: Option<String>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let webview = find(&app, &label)?;
    move_to(&app, &webview, screen.as_deref())?;
    set_bounds(&webview, x, y, width, height)
}

#[tauri::command]
pub async fn browser_show(app: AppHandle, label: String) -> Result<(), String> {
    find(&app, &label)?.show().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn browser_hide(app: AppHandle, label: String) -> Result<(), String> {
    find(&app, &label)?.hide().map_err(|e| e.to_string())
}

/// Closes a browser webview. A missing one is not an error.
#[tauri::command]
pub async fn browser_close(app: AppHandle, label: String) -> Result<(), String> {
    crate::browser::shot::forget(&label);
    #[cfg(target_os = "macos")]
    crate::browser::passwords::unwatch(&label);
    match app.get_webview(&label) {
        Some(webview) => webview.close().map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

/// Closes every browser webview. Called by the frontend on load: after a webview reload it no
/// longer knows the old ones, which would stay drawn over the canvas.
#[tauri::command]
pub async fn browser_close_all(app: AppHandle) -> Result<(), String> {
    // The Second Window was drawn by the page that is gone too.
    if let Some(w) = app.get_window(crate::second::LABEL) {
        w.destroy().map_err(|e| e.to_string())?;
    }
    for (label, webview) in app.webviews() {
        if label.starts_with("browser-") || label.starts_with(extensions::POPUP) {
            #[cfg(target_os = "macos")]
            crate::browser::passwords::unwatch(&label);
            webview.close().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// A profile's autofill switches changed: apply them to one of its open webviews.
#[tauri::command]
pub async fn browser_autofill(app: AppHandle, label: String, autofill: bool, passwords: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    crate::browser::passwords::set_enabled(&label, passwords);
    set_autofill(&find(&app, &label)?, autofill, passwords)
}

/// Deletes a Browser Profile's data: its folder, or on macOS its WKWebView data store and its
/// saved passwords in the Keychain. Its
/// webviews must be closed first; they let go of the data a moment later, so this retries for a
/// few seconds.
#[tauri::command]
pub async fn browser_profile_erase(app: AppHandle, profile: String) -> Result<(), String> {
    let Some(dir) = profile_dir(&app, &profile)? else {
        return Err("the default profile's data can't be erased".into());
    };
    let mut tries = 0;
    loop {
        match erase(&app, &profile, &dir).await {
            Ok(()) => return Ok(()),
            Err(e) if tries >= 20 => return Err(format!("couldn't erase {profile}'s data: {e}")),
            Err(_) => {
                tries += 1;
                pause(250).await;
            }
        }
    }
}

#[cfg(target_os = "macos")]
async fn erase(app: &AppHandle, profile: &str, _dir: &std::path::Path) -> Result<(), String> {
    crate::browser::passwords::erase(profile)?;
    if !stores_supported() {
        return Ok(()); // no store was ever made
    }
    let id = store_id(profile);
    let stores = app.fetch_data_store_identifiers().await.map_err(|e| e.to_string())?;
    if !stores.contains(&id) {
        return Ok(()); // never opened a page
    }
    app.remove_data_store(id).await.map_err(|e| e.to_string())
}

#[cfg(not(target_os = "macos"))]
async fn erase(_app: &AppHandle, _profile: &str, dir: &std::path::Path) -> Result<(), String> {
    match std::fs::remove_dir_all(dir) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

#[tauri::command]
pub async fn browser_navigate(app: AppHandle, label: String, url: String) -> Result<(), String> {
    let url = parse_url(&url)?;
    find(&app, &label)?.navigate(url).map_err(|e| e.to_string())
}

/// Starts Select element, or Screenshot (`mode: "draw"`), in a page and gives it the keyboard.
/// `opts` goes to pick.js as it is: the accent, the agent windows the result can go to and the
/// chosen one, and the agents it can start; plus the session's token for screenshots.
#[tauri::command]
pub async fn browser_pick(app: AppHandle, label: String, mut opts: serde_json::Value) -> Result<(), String> {
    let webview = find(&app, &label)?;
    if let Some(o) = opts.as_object_mut() {
        o.insert("token".into(), crate::browser::shot::new_token(&label).into());
    }
    webview
        .eval(format!("window.__tricodePick && window.__tricodePick({opts})"))
        .map_err(|e| e.to_string())?;
    webview.set_focus().map_err(|e| e.to_string())
}

/// A shown page's visible area as a base64 PNG: it stands in for the page while the address
/// field's list is open over it.
#[tauri::command]
pub async fn browser_picture(app: AppHandle, label: String) -> Result<String, String> {
    crate::browser::shot::picture(&find(&app, &label)?).await
}

/// Downloads a URL again from inside the page (its cookies apply), through a download link so the
/// page stays where it is.
#[tauri::command]
pub async fn browser_download(app: AppHandle, label: String, url: String) -> Result<(), String> {
    let url = parse_url(&url)?;
    if !is_web(&url) {
        return Err("only web addresses can be downloaded again".into());
    }
    let url = serde_json::to_string(url.as_str()).map_err(|e| e.to_string())?;
    find(&app, &label)?
        .eval(format!(
            "(() => {{ const a = document.createElement('a'); a.href = {url}; a.download = ''; a.style.display = 'none'; document.documentElement.append(a); a.click(); a.remove(); }})()"
        ))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn browser_back(app: AppHandle, label: String) -> Result<(), String> {
    find(&app, &label)?.eval("history.back()").map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn browser_forward(app: AppHandle, label: String) -> Result<(), String> {
    find(&app, &label)?.eval("history.forward()").map_err(|e| e.to_string())
}

/// Gives a page the keyboard (a page switched to by a key pressed in another).
#[tauri::command]
pub async fn browser_focus(app: AppHandle, label: String) -> Result<(), String> {
    find(&app, &label)?.set_focus().map_err(|e| e.to_string())
}

/// Gives the app's own webview the keyboard back from a page: a key pressed in a page moved the
/// focus to another window, or to the address bar.
#[tauri::command]
pub async fn browser_focus_app(app: AppHandle, screen: Option<String>) -> Result<(), String> {
    let label = window_of(&app, screen.as_deref())?.label().to_string();
    app.get_webview(&label).ok_or("no app webview")?.set_focus().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn browser_reload(app: AppHandle, label: String) -> Result<(), String> {
    find(&app, &label)?.eval("location.reload()").map_err(|e| e.to_string())
}
