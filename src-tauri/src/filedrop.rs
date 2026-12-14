//! Files dropped on a terminal window type their paths into it, as in other terminals, so an agent
//! can be handed a PDF or a screenshot by dragging it in. lib.rs turns off the native drop handler
//! (HTML drag and drop needs that on Windows), and a page never sees where a dropped File lives. So
//! the page passes the dropped Files to WebView2 with `chrome.webview.postMessageWithAdditionalObjects`,
//! and here they come back as paths in a `files-dropped` event, with the tag the page sent.
//!
//! The page posts `tcdrop:<tag>` from a hidden iframe, and this listens on frames only. The top
//! page's messages are Tauri's: wry's IPC handler fails on any message that isn't a string (and then
//! WebView2 calls no handler after it), and Tauri console.errors any string that isn't a command.
//! A frame's messages go to that frame's handlers alone, so neither of them sees a drop.

use tauri::{AppHandle, Emitter, Webview};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2_4, ICoreWebView2Controller, ICoreWebView2File, ICoreWebView2Frame2,
    ICoreWebView2WebMessageReceivedEventArgs, ICoreWebView2WebMessageReceivedEventArgs2,
};
use webview2_com::{FrameCreatedEventHandler, FrameWebMessageReceivedEventHandler, take_pwstr};
use windows_core::{Interface, PWSTR};

/// What `files-dropped` carries: the page's tag (the window dropped on) and the files' paths.
#[derive(Clone, serde::Serialize)]
struct Dropped {
    tag: String,
    paths: Vec<String>,
}

/// Listen on the main webview for dropped files the page passes on.
pub fn install(app: &AppHandle, webview: &Webview) {
    let app = app.clone();
    let res = webview.with_webview(move |pw| {
        // SAFETY: COM calls on the webview's own controller, on the thread with_webview runs us on.
        if let Err(e) = unsafe { hook(&pw.controller(), app) } {
            eprintln!("Dropped files won't type their paths: {e}");
        }
    });
    if let Err(e) = res {
        eprintln!("Dropped files won't type their paths: {e}");
    }
}

unsafe fn hook(controller: &ICoreWebView2Controller, app: AppHandle) -> windows_core::Result<()> {
    let core = unsafe { controller.CoreWebView2()?.cast::<ICoreWebView2_4>()? };
    let handler = FrameCreatedEventHandler::create(Box::new(move |_, args| {
        let Some(args) = args else { return Ok(()) };
        let app = app.clone();
        let on_message = FrameWebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                // SAFETY: the event's own arguments, read on the thread that raised it.
                unsafe { received(&app, &args) };
            }
            Ok(())
        }));
        let mut token = 0i64;
        // SAFETY: the event's own arguments and the frame they name, on the thread that raised it.
        unsafe { args.Frame()?.cast::<ICoreWebView2Frame2>()?.add_WebMessageReceived(&on_message, &mut token) }
    }));
    let mut token = 0i64;
    unsafe { core.add_FrameCreated(&handler, &mut token) }
}

/// A frame's message: a drop's files become a `files-dropped` event; any other message is left be.
unsafe fn received(app: &AppHandle, args: &ICoreWebView2WebMessageReceivedEventArgs) {
    let mut msg = PWSTR::null();
    // SAFETY: the event's own arguments, read on the thread that raised it.
    unsafe {
        if args.TryGetWebMessageAsString(&mut msg).is_err() {
            return;
        }
        let Some(tag) = tag_of(&take_pwstr(msg)) else { return };
        let Ok(args) = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>() else { return };
        let Ok(objects) = args.AdditionalObjects() else { return };
        let mut n = 0u32;
        if objects.Count(&mut n).is_err() {
            return;
        }
        let mut paths = Vec::new();
        for i in 0..n {
            let Ok(file) = objects.GetValueAtIndex(i).and_then(|o| o.cast::<ICoreWebView2File>()) else { continue };
            let mut path = PWSTR::null();
            if file.Path(&mut path).is_ok() {
                paths.push(take_pwstr(path));
            }
        }
        if !paths.is_empty() {
            let _ = app.emit("files-dropped", Dropped { tag, paths });
        }
    }
}

/// The tag of a `tcdrop:<tag>` message; None for any other.
fn tag_of(msg: &str) -> Option<String> {
    msg.strip_prefix("tcdrop:").filter(|t| !t.is_empty()).map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::tag_of;

    #[test]
    fn only_drop_messages_have_a_tag() {
        assert_eq!(tag_of("tcdrop:t1").as_deref(), Some("t1"));
        assert_eq!(tag_of("tcdrop:"), None);
        assert_eq!(tag_of(r#"{"cmd":"x"}"#), None);
    }
}
