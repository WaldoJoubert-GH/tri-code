//! Linux browser panes. Tauri packs every child webview into the window's vertical GtkBox, where
//! they are stacked and stretched and their bounds are ignored. So the main webview is moved into
//! a GtkOverlay once (`install`), and each browser pane's webview is moved from the box onto that
//! overlay (`adopt`). The Second Window's has one too, and a pane that changes windows changes
//! overlays (`rehome`). The overlay's `get-child-position` places it at the bounds the frontend last asked
//! for (`place`). Tauri still owns the webviews (events, navigation, show/hide, close); only where
//! they are drawn changes here. Each overlay child gets a window of its own size, so clicks outside
//! the panes still reach the main webview.
//!
//! All GTK calls run on the main thread inside `with_webview`, which keeps them in the order they
//! were made relative to Tauri's own webview calls (create, show, hide, close).
//!
//! `TRICODE_FRAMED_BROWSERS=1` turns this off and puts the frontend back on iframes.

use std::cell::RefCell;
use std::collections::HashMap;

use gtk::prelude::*;
use tauri::Webview;

/// A pane's bounds in logical pixels relative to the main webview: x, y, width, height.
type Bounds = (i32, i32, i32, i32);

/// The widget data key holding a pane's `Bounds`.
const BOUNDS: &str = "tricode-bounds";

thread_local! {
    /// The overlay `install` put each window's own webview in, by the window's label. Main thread only.
    static LAYERS: RefCell<HashMap<String, gtk::Overlay>> = RefCell::new(HashMap::new());
}

/// Whether browser panes fall back to iframes in the frontend.
pub fn framed() -> bool {
    std::env::var_os("TRICODE_FRAMED_BROWSERS").is_some_and(|v| !v.is_empty() && v != "0")
}

fn bounds(x: f64, y: f64, width: f64, height: f64) -> Bounds {
    (x.round() as i32, y.round() as i32, width.round().max(1.0) as i32, height.round().max(1.0) as i32)
}

/// Lets the main page open the Second Window when nobody pressed anything, as it does at launch.
/// WebKitGTK refuses that by default.
pub fn allow_window_open(main: &Webview) -> Result<(), String> {
    use webkit2gtk::{SettingsExt, WebViewExt};
    main.with_webview(|pw| {
        if let Some(settings) = WebViewExt::settings(&pw.inner()) {
            settings.set_javascript_can_open_windows_automatically(true);
        }
    })
    .map_err(|e| e.to_string())
}

/// Moves a window's own webview into the overlay its browser panes are drawn on. Once, right after
/// that webview is made.
pub fn install(main: &Webview) -> Result<(), String> {
    let window = main.window().label().to_string();
    main.with_webview(move |pw| {
        let main: gtk::Widget = pw.inner().upcast();
        let Some(parent) = main.parent().and_then(|p| p.downcast::<gtk::Box>().ok()) else {
            eprintln!("browser panes: the main webview isn't in a GtkBox, so pages can't be placed");
            return;
        };
        let at = parent.children().iter().position(|c| *c == main).unwrap_or(0) as i32;
        let overlay = gtk::Overlay::new();
        overlay.connect_get_child_position(|_, child| {
            // SAFETY: BOUNDS is only ever set to a `Bounds`, by `adopt` and `place`.
            let (x, y, width, height) = unsafe { *child.data::<Bounds>(BOUNDS)?.as_ref() };
            Some(gtk::Rectangle::new(x, y, width, height))
        });
        // `main` holds a reference, so the webview survives leaving the box.
        parent.remove(&main);
        overlay.add(&main);
        parent.pack_start(&overlay, true, true, 0);
        parent.reorder_child(&overlay, at);
        overlay.show();
        main.grab_focus();
        LAYERS.with_borrow_mut(|l| l.insert(window, overlay));
    })
    .map_err(|e| e.to_string())
}

/// Moves a newly made browser pane from the window's box onto the overlay, at these bounds.
pub fn adopt(webview: &Webview, x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
    let b = bounds(x, y, width, height);
    webview
        .with_webview(move |pw| {
            // SAFETY: see `install`.
            unsafe { pw.inner().upcast::<gtk::Widget>().set_data(BOUNDS, b) };
        })
        .map_err(|e| e.to_string())?;
    rehome(webview)
}

/// Moves a pane onto the overlay of the window it is in now. Tauri's reparenting leaves it in that
/// window's box.
pub fn rehome(webview: &Webview) -> Result<(), String> {
    let window = webview.window().label().to_string();
    webview
        .with_webview(move |pw| {
            let pane: gtk::Widget = pw.inner().upcast();
            let Some(overlay) = LAYERS.with_borrow(|l| l.get(&window).cloned()) else {
                eprintln!("browser panes: no overlay to place pages on");
                return;
            };
            if let Some(parent) = pane.parent() {
                if parent == *overlay.upcast_ref::<gtk::Widget>() {
                    return;
                }
                if let Ok(parent) = parent.downcast::<gtk::Container>() {
                    parent.remove(&pane);
                }
            }
            overlay.add_overlay(&pane);
        })
        .map_err(|e| e.to_string())
}

/// Moves and resizes a browser pane (logical pixels relative to the main webview).
pub fn place(webview: &Webview, x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
    let b = bounds(x, y, width, height);
    webview
        .with_webview(move |pw| {
            let pane: gtk::Widget = pw.inner().upcast();
            // SAFETY: see `install`.
            unsafe { pane.set_data(BOUNDS, b) };
            pane.queue_resize();
        })
        .map_err(|e| e.to_string())
}
