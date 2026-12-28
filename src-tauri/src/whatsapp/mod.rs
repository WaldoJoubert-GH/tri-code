//! The WhatsApp Window's backend: the user's own account, linked as one of its devices the way
//! WhatsApp Web is, through `whatsapp-rust` (an unofficial client).
//!
//! One account for the whole app. `wa_start` connects; the client then reconnects by itself until
//! the app quits or `wa_unlink`. Its events are read in order by one thread, which keeps them in
//! `Store` and tells the window what changed: `wa:status` (the connection), `wa:changed` (a chat to
//! read again, or null for all of them) and `wa:message` (a message worth an alert).
//!
//! What the user sends is stored first and then sent from the store, oldest first (`flush`), so a
//! message typed offline goes out once the connection is back, and none goes out twice.
//!
//! In the app's local data: `whatsapp/session.db` (the client's keys), `whatsapp/chats.db`.

mod read;
mod store;

use std::path::PathBuf;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use whatsapp_rust::download::{DownloadLimits, MediaType};
use whatsapp_rust::media::{DocumentOptions, ImageOptions, VideoOptions, document_message, image_message, video_message};
use whatsapp_rust::pair_code::PairCodeOptions;
use whatsapp_rust::prelude::*;
use whatsapp_rust::{AppStateResyncMode, WAPatchName};
use whatsapp_rust::types::message::EditAttribute;
use whatsapp_rust::types::presence::ReceiptType;

use base64::Engine;
use whatsapp_rust::features::{ProfilePictureLookup, ProfilePictureRequest, ProfilePictureTarget, ProfilePictureType};

use store::{Chat, DELIVERED, Msg, Named, New, READ, SENT, Setting, Store, WAITING};

/// The largest file sent or fetched: it is held in memory on the way.
const MAX_FILE: u64 = 100 << 20;
/// Messages in a page of a chat.
const PAGE: usize = 60;
/// A message older than this when it arrives was sent while the app was away: no alert.
const FRESH: i64 = 60;

#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    /// Not started yet.
    Off,
    /// Showing a code for the phone to link with.
    Linking,
    /// Linking stopped: the codes ran out, or `error` says why.
    Ended,
    Connecting,
    Online,
    /// Linked, but not connected; the client keeps trying.
    Offline,
}

#[derive(Serialize, Clone, Debug)]
pub struct Status {
    phase: Phase,
    /// The QR code to scan, as SVG.
    qr: Option<String>,
    /// The code to type on the phone, when linking by phone number.
    code: Option<String>,
    error: Option<String>,
    /// How much of the history has arrived, in percent, while it is arriving.
    syncing: Option<u32>,
}

impl Status {
    const fn new(phase: Phase) -> Self {
        Self { phase, qr: None, code: None, error: None, syncing: None }
    }
}

struct Live {
    /// Counts starts and stops, so what an older client still says is ignored.
    run: u64,
    client: Option<Arc<Client>>,
    status: Status,
}

static LIVE: Mutex<Live> = Mutex::new(Live { run: 0, client: None, status: Status::new(Phase::Off) });
static STORE: Mutex<Option<Store>> = Mutex::new(None);
/// One start, stop or unlink at a time.
static TURN: LazyLock<tokio::sync::Mutex<()>> = LazyLock::new(Default::default);
/// One sender at a time, which keeps messages in order.
static OUTBOX: LazyLock<tokio::sync::Mutex<()>> = LazyLock::new(Default::default);

fn live() -> std::sync::MutexGuard<'static, Live> {
    LIVE.lock().unwrap_or_else(|e| e.into_inner())
}

fn dir(app: &AppHandle) -> Result<PathBuf, String> {
    let d = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("whatsapp");
    std::fs::create_dir_all(&d).map_err(|e| format!("couldn't make {}: {e}", d.display()))?;
    Ok(d)
}

fn with<T>(app: &AppHandle, f: impl FnOnce(&mut Store) -> rusqlite::Result<T>) -> Result<T, String> {
    let mut held = STORE.lock().unwrap_or_else(|e| e.into_inner());
    if held.is_none() {
        *held = Some(Store::open(&dir(app)?.join("chats.db")).map_err(|e| format!("couldn't open the chats: {e}"))?);
    }
    f(held.as_mut().unwrap()).map_err(|e| e.to_string())
}

/// `with` where there is nobody to tell.
fn keep<T>(app: &AppHandle, f: impl FnOnce(&mut Store) -> rusqlite::Result<T>) -> Option<T> {
    with(app, f).inspect_err(|e| eprintln!("whatsapp: {e}")).ok()
}

fn changed(app: &AppHandle, chat: Option<&str>) {
    let _ = app.emit("wa:changed", chat);
}

/// Change the status, unless `run` is over.
fn tell(app: &AppHandle, run: u64, f: impl FnOnce(&mut Status)) {
    let status = {
        let mut l = live();
        if l.run != run {
            return;
        }
        f(&mut l.status);
        l.status.clone()
    };
    let _ = app.emit("wa:status", status);
}

fn client() -> Result<Arc<Client>, String> {
    let l = live();
    match (&l.client, l.status.phase) {
        (Some(c), Phase::Online) => Ok(c.clone()),
        _ => Err("WhatsApp isn't connected".into()),
    }
}

fn jid(s: &str) -> Result<Jid, String> {
    s.parse().map_err(|_| "that isn't a WhatsApp chat".to_string())
}

// ── connecting ──────────────────────────────────────────────────────

/// Remove the account's files. The client can hold its database open for a moment after it stops,
/// so `unlinked` stays behind until they are gone, and the next start finishes the job.
async fn wipe(app: &AppHandle) -> Result<(), String> {
    let d = dir(app)?;
    let mark = d.join("unlinked");
    std::fs::write(&mark, "").map_err(|e| e.to_string())?;
    *STORE.lock().unwrap_or_else(|e| e.into_inner()) = None;
    for left in (0..20).rev() {
        let mut stuck = None;
        for db in ["session.db", "chats.db"] {
            for tail in ["", "-wal", "-shm"] {
                match std::fs::remove_file(d.join(format!("{db}{tail}"))) {
                    Err(e) if e.kind() != std::io::ErrorKind::NotFound => stuck = Some(e),
                    _ => {}
                }
            }
        }
        match stuck {
            None => return std::fs::remove_file(&mark).map_err(|e| e.to_string()),
            Some(e) if left == 0 => return Err(format!("couldn't delete the old session, restart tri-code to finish: {e}")),
            Some(_) => tokio::time::sleep(Duration::from_millis(150)).await,
        }
    }
    Ok(())
}

/// Stop the running client, if any, and leave `phase` behind.
async fn halt(app: &AppHandle, phase: Phase) {
    let (old, run) = {
        let mut l = live();
        l.run += 1;
        (l.client.take(), l.run)
    };
    tell(app, run, |s| *s = Status::new(phase));
    if let Some(c) = old {
        let _ = tokio::time::timeout(Duration::from_secs(5), c.shutdown()).await;
    }
}

async fn start(app: &AppHandle, phone: Option<String>) -> Result<(), String> {
    halt(app, Phase::Connecting).await;
    let d = dir(app)?;
    if d.join("unlinked").exists() {
        wipe(app).await?;
    }
    with(app, |_| Ok(()))?;
    let session = d.join("session.db");
    let backend = SqliteStore::open(&session.to_string_lossy()).await.map_err(|e| format!("couldn't open the session: {e}"))?;
    let mut bot = Bot::builder().with_backend(backend);
    if let Some(phone_number) = phone {
        bot = bot.with_pair_code(PairCodeOptions { phone_number, ..Default::default() });
    }
    let bot = bot.build().await.map_err(|e| e.to_string())?;
    let client = bot.client();
    let linked = client.pn().is_some();
    let run = {
        let mut l = live();
        l.client = Some(client.clone());
        l.run
    };
    if !linked {
        tell(app, run, |s| s.phase = Phase::Linking);
    }

    // Subscribed before it runs, so no event is missed.
    let (events, rx) = ChannelEventHandler::unbounded();
    let subscription = client.subscribe_handler(events);
    let (a, c) = (app.clone(), client.clone());
    std::thread::Builder::new()
        .name("whatsapp".into())
        .spawn(move || {
            while let Ok(event) = rx.recv_blocking() {
                if live().run != run {
                    break;
                }
                on_event(&a, run, &c, &event);
            }
        })
        .map_err(|e| e.to_string())?;

    let a = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = bot.spawn().await;
        drop(subscription);
        // It only stops by itself when it can't go on.
        tell(&a, run, |s| {
            if s.phase != Phase::Ended {
                s.phase = if linked { Phase::Offline } else { Phase::Ended };
            }
            s.qr = None;
            s.code = None;
        });
    });
    Ok(())
}

fn on_event(app: &AppHandle, run: u64, client: &Arc<Client>, event: &Event) {
    match event {
        Event::PairingQrCode(q) => match draw(&q.code) {
            Ok(svg) => tell(app, run, |s| {
                s.phase = Phase::Linking;
                s.qr = Some(svg);
            }),
            Err(e) => tell(app, run, |s| s.error = Some(e)),
        },
        Event::PairingCode(c) => tell(app, run, |s| {
            s.phase = Phase::Linking;
            s.code = Some(c.code.clone());
        }),
        Event::PairingCodeError(_) => tell(app, run, |s| {
            s.phase = Phase::Ended;
            s.error = Some("WhatsApp didn't accept that phone number. Check the country code, or scan the QR code instead.".into());
        }),
        Event::PairingQrCodesExhausted(_) => tell(app, run, |s| *s = Status::new(Phase::Ended)),
        Event::PairError(e) => tell(app, run, |s| *s = Status { error: Some(format!("Linking failed: {}", e.error)), ..Status::new(Phase::Ended) }),
        Event::PairSuccess(_) => tell(app, run, |s| *s = Status { syncing: Some(0), ..Status::new(Phase::Connecting) }),
        Event::Connected(_) => {
            tell(app, run, |s| *s = Status { syncing: s.syncing, ..Status::new(Phase::Online) });
            tauri::async_runtime::spawn(settle(app.clone(), client.clone()));
        }
        Event::Disconnected(_) => tell(app, run, |s| {
            if s.phase == Phase::Online {
                s.phase = Phase::Offline;
            }
        }),
        Event::LoggedOut(_) => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let _turn = TURN.lock().await;
                if live().run != run {
                    return;
                }
                halt(&app, Phase::Ended).await;
                let gone = wipe(&app).await.err();
                let run = live().run;
                tell(&app, run, |s| s.error = Some(gone.unwrap_or_else(|| "This device was unlinked from your phone. Link it again to carry on.".into())));
                changed(&app, None);
            });
        }
        Event::StreamReplaced(_) => tell(app, run, |s| s.error = Some("Another copy of tri-code is using this link.".into())),
        Event::ClientOutdated(_) => tell(app, run, |s| s.error = Some("WhatsApp no longer accepts this version of the client. Update tri-code.".into())),
        Event::TemporaryBan(_) => tell(app, run, |s| s.error = Some("WhatsApp has blocked this account for a while. Check your phone.".into())),
        Event::Messages(batch) => {
            for m in batch.messages.iter() {
                on_message(app, client, m);
            }
        }
        Event::Receipt(r) => {
            let status = match r.r#type {
                ReceiptType::Delivered => DELIVERED,
                ReceiptType::Read | ReceiptType::Played => READ,
                // Read on the phone, or another device of this account.
                ReceiptType::ReadSelf => {
                    let chat = r.source.chat.to_string();
                    if keep(app, |s| s.read_elsewhere(&chat)).is_some() {
                        changed(app, Some(&canon(app, &chat)));
                    }
                    return;
                }
                _ => return,
            };
            let chat = r.source.chat.to_string();
            let ids: Vec<String> = r.message_ids.iter().map(|i| i.to_string()).collect();
            keep(app, |s| s.status(&chat, &ids, status));
            changed(app, Some(&canon(app, &chat)));
        }
        Event::HistorySync(h) => {
            if let Some(sync) = h.get() {
                keep(app, |s| s.batch(|s| read::history(s, sync)));
            }
            if let Some(p) = h.progress() {
                tell(app, run, |s| s.syncing = (p < 100).then_some(p));
            }
            changed(app, None);
        }
        Event::ContactUpdate(c) => {
            let id = c.jid.to_string();
            keep(app, |s| {
                if let (Some(lid), Some(pn)) = (&c.action.lid_jid, &c.action.pn_jid) {
                    s.learn(lid, pn)?;
                }
                match c.action.full_name.as_ref().or(c.action.first_name.as_ref()) {
                    Some(n) => s.name(&id, n, Named::Contact),
                    None => Ok(()),
                }
            });
            changed(app, None);
        }
        Event::GroupUpdate(g) => {
            let (app, client, id) = (app.clone(), client.clone(), g.group_jid.clone());
            tauri::async_runtime::spawn(async move {
                if let Ok(m) = client.groups().fetch_metadata(&id).await {
                    keep(&app, |s| s.group(&id.to_string(), m.subject.as_deref(), Some(m.participants.len() as i64)));
                    changed(&app, Some(&id.to_string()));
                }
            });
        }
        Event::MuteUpdate(m) => {
            let until = if m.action.muted == Some(true) { m.action.mute_end_timestamp.filter(|t| *t != 0).map_or(-1, read::seconds) } else { 0 };
            keep(app, |s| s.set(&m.jid.to_string(), Setting::Mute, until));
            changed(app, None);
        }
        Event::ArchiveUpdate(a) => {
            keep(app, |s| s.set(&a.jid.to_string(), Setting::Archive, i64::from(a.action.archived == Some(true))));
            changed(app, None);
        }
        Event::PinUpdate(p) => {
            keep(app, |s| s.set(&p.jid.to_string(), Setting::Pin, i64::from(p.action.pinned == Some(true))));
            changed(app, None);
        }
        Event::LockChatUpdate(l) => {
            keep(app, |s| s.set(&l.jid.to_string(), Setting::Lock, i64::from(l.action.locked == Some(true))));
            changed(app, None);
        }
        Event::UnarchiveChatsSettingUpdate(u) => {
            keep(app, |s| s.set_unarchive(u.unarchive_chats));
        }
        Event::PictureUpdate(p) => {
            let id = p.jid.to_string();
            keep(app, |s| s.forget_picture(&id));
            let _ = app.emit("wa:picture", canon(app, &id));
        }
        Event::DeleteChatUpdate(d) => {
            keep(app, |s| s.delete_chat(&d.jid.to_string()));
            changed(app, None);
        }
        _ => {}
    }
}

fn canon(app: &AppHandle, chat: &str) -> String {
    keep(app, |s| s.canon(chat)).unwrap_or_else(|| store::bare(chat))
}

fn draw(code: &str) -> Result<String, String> {
    Ok(qrcode::QrCode::with_error_correction_level(code, qrcode::EcLevel::L)
        .map_err(|e| format!("couldn't draw the QR code: {e}"))?
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(220, 220)
        .quiet_zone(true)
        .build())
}

/// After connecting: this account's two addresses, the groups' names, and what is waiting to go.
async fn settle(app: AppHandle, client: Arc<Client>) {
    if let (Some(lid), Some(pn)) = (client.lid(), client.pn()) {
        keep(&app, |s| s.learn(&lid.to_string(), &pn.to_string()));
    }
    let sending = tauri::async_runtime::spawn(flush(app.clone()));
    settings(&app, &client).await;
    match client.groups().list_participating().await {
        Ok(groups) => {
            keep(&app, |s| s.batch(|s| groups.iter().try_for_each(|g| s.group(&g.id.to_string(), g.subject.as_deref(), g.participant_count.map(i64::from)))));
        }
        Err(e) => eprintln!("whatsapp: couldn't list the groups: {e}"),
    }
    changed(&app, None);
    let _ = sending.await;
}

/// Once per link, have WhatsApp send every chat's mute, archive, pin and lock: a change is only sent
/// as it happens, so one that was missed would stay missed.
async fn settings(app: &AppHandle, client: &Client) {
    if keep(app, |s| s.has_settings()) != Some(false) {
        return;
    }
    // Not to be cut short: the library writes its own state as the answer comes in.
    match client.resync_app_state([WAPatchName::RegularHigh, WAPatchName::RegularLow], AppStateResyncMode::Snapshot).await {
        Ok(r) if r.all_synced() => {
            keep(app, |s| s.got_settings());
        }
        Ok(_) => eprintln!("whatsapp: some chat settings didn't come, trying again at the next connection"),
        Err(e) => eprintln!("whatsapp: couldn't get the chat settings: {e}"),
    }
}

/// A new message, or an edit or deletion of an earlier one.
fn on_message(app: &AppHandle, client: &Arc<Client>, m: &InboundMessage) {
    let src = &m.info.source;
    let chat = src.chat.to_string();
    if !read::is_chat(&chat) {
        return;
    }
    let sender = src.sender.to_string();
    // The other address of whoever this is with, so both are one chat.
    let mut pairs: Vec<(String, String)> = Vec::new();
    if let Some(alt) = &src.sender_alt {
        pairs.push((sender.clone(), alt.to_string()));
    }
    if let (Some(alt), false) = (&src.recipient_alt, src.is_group) {
        pairs.push((chat.clone(), alt.to_string()));
    }
    if src.chat.is_lid()
        && pairs.is_empty()
        && let Ok(Some(e)) = tauri::async_runtime::block_on(client.get_lid_pn_entry(&src.chat))
    {
        pairs.push((format!("{}@lid", e.lid), format!("{}@s.whatsapp.net", e.phone_number)));
    }
    keep(app, |s| {
        for (a, b) in &pairs {
            s.learn(a, b)?;
            s.learn(b, a)?;
        }
        Ok(())
    });
    let at = m.info.timestamp.as_secs();

    if let Some((id, text)) = read::change(&m.message) {
        // Only its author may change a message; WhatsApp itself checks who is a group's admin.
        let admin = src.is_group && m.info.edit == EditAttribute::AdminRevoke;
        keep(app, |s| {
            let Some(old) = s.raw(&chat, &id)? else { return Ok(()) };
            let author = old.me == src.is_from_me && (old.me || s.canon(&old.sender)? == s.canon(&sender)?);
            match text {
                Some(t) if author => s.edit(&chat, &id, &t),
                None if author || admin => s.revoke(&chat, &id),
                _ => Ok(()),
            }
        });
        return changed(app, Some(&canon(app, &chat)));
    }

    let own = own(client);
    let Some(view) = read::view(&m.message, &own) else { return };
    let new = New {
        id: m.info.id.to_string(),
        me: src.is_from_me,
        sender,
        peer: chat.clone(),
        push_name: m.info.push_name.to_string(),
        at,
        status: SENT,
        expiry: m.ephemeral_expiration.or_else(|| m.message.context_info().and_then(|c| c.expiration)),
        raw: m.message.encode_to_vec(),
        ..view
    };
    let (text, me) = (read::line(new.kind, &new.text, new.file.as_deref()), new.me);
    let Some((true, id, alerts)) = keep(app, |s| Ok((s.add(&chat, &new, true)?, s.canon(&chat)?, s.alerts(&chat)?))) else { return };
    changed(app, Some(&id));
    if !me && alerts && read::now() - at < FRESH {
        let from = keep(app, |s| {
            let who = s.one(&id, &new.id)?.map(|m| m.who).unwrap_or_default();
            Ok((s.title(&id)?, who))
        });
        if let Some((name, who)) = from {
            let body = if src.is_group { format!("{who}: {text}") } else { text };
            let _ = app.emit("wa:message", serde_json::json!({ "chat": id, "name": name, "text": body }));
        }
    }
}

/// This account's addresses, without the device.
fn own(client: &Client) -> Vec<String> {
    [client.pn(), client.lid()].into_iter().flatten().map(|j| store::bare(&j.to_string())).collect()
}

// ── sending ─────────────────────────────────────────────────────────

/// Send what is waiting, oldest first.
async fn flush(app: AppHandle) {
    let _one = OUTBOX.lock().await;
    while let Ok(client) = client() {
        let Some((chat, id, raw)) = keep(&app, |s| s.waiting()).and_then(|w| w.into_iter().next()) else { return };
        let sent = send(&app, &client, &chat, &id, &raw).await;
        // The connection went: it stays waiting, and `settle` comes back for it.
        if sent.is_err() && (!client.is_logged_in() || self::client().is_err()) {
            return;
        }
        keep(&app, |s| match &sent {
            Ok(()) => s.status(&chat, std::slice::from_ref(&id), SENT),
            Err(e) => {
                eprintln!("whatsapp: a message wasn't sent: {e}");
                s.failed(&chat, &id)
            }
        });
        changed(&app, Some(&chat));
        // A status that can't be written would send the same message for ever.
        if keep(&app, |s| s.one(&chat, &id)).flatten().is_none_or(|m| m.status == WAITING) {
            return;
        }
    }
}

async fn send(app: &AppHandle, client: &Client, chat: &str, id: &str, raw: &[u8]) -> Result<(), String> {
    let message = wa::Message::decode_from_slice(raw).map_err(|e| e.to_string())?;
    // The id it already has: trying again can't make a second message.
    let mut options = SendOptions::default().with_message_id(MessageId::new(id).map_err(|e| e.to_string())?);
    if let Some(s) = with(app, |s| s.expiry(chat))? {
        options = options.with_ephemeral_expiration(s);
    }
    let request = SendRequest::new(&jid(chat)?, message).with_options(options);
    match tokio::time::timeout(Duration::from_secs(60), client.send(request)).await {
        Ok(r) => r.map(|_| ()).map_err(|e| e.to_string()),
        Err(_) => Err("WhatsApp didn't answer".into()),
    }
}

/// Keep a message as waiting, and start sending. The client is needed for its id, so this works
/// offline but not before the first connection.
fn post(app: &AppHandle, chat: &str, message: wa::Message) -> Result<Msg, String> {
    let client = live().client.clone().ok_or("WhatsApp isn't connected")?;
    let me = client.pn().ok_or("WhatsApp isn't linked")?;
    let view = read::view(&message, &own(&client)).ok_or("there is nothing to send")?;
    let new = New {
        id: client.generate_message_id().to_string(),
        me: true,
        sender: store::bare(&me.to_string()),
        peer: chat.to_string(),
        at: read::now(),
        status: WAITING,
        expiry: with(app, |s| s.expiry(chat))?,
        raw: message.encode_to_vec(),
        ..view
    };
    let msg = with(app, |s| {
        s.add(chat, &new, true)?;
        s.one(chat, &new.id)
    })?
    .ok_or("the message couldn't be kept")?;
    changed(app, Some(chat));
    tauri::async_runtime::spawn(flush(app.clone()));
    Ok(msg)
}

/// What makes a message an answer to `id`.
fn quoting(app: &AppHandle, chat: &str, id: &str) -> Result<wa::ContextInfo, String> {
    let q = with(app, |s| s.raw(chat, id))?.filter(|q| !q.raw.is_empty()).ok_or("the message you're answering is gone")?;
    let message = wa::Message::decode_from_slice(&q.raw).map_err(|e| e.to_string())?;
    Ok(whatsapp_rust::wacore::proto_helpers::build_quote_context_with_info(id, &jid(&q.sender)?, &jid(&q.peer)?, &jid(chat)?, &message))
}

// ── commands ────────────────────────────────────────────────────────

#[tauri::command]
pub fn wa_status() -> Status {
    live().status.clone()
}

/// Connect, or show a code to link with. `phone` links by a code typed on the phone instead of a
/// QR code. `again` starts over even when it is running.
#[tauri::command]
pub async fn wa_start(app: AppHandle, phone: Option<String>, again: bool) -> Result<(), String> {
    let _turn = TURN.lock().await;
    let running = live().client.is_some() && live().status.phase != Phase::Ended;
    if running && !again {
        return Ok(());
    }
    let phone = phone.map(|p| p.chars().filter(char::is_ascii_digit).collect::<String>());
    if phone.as_ref().is_some_and(|p| p.len() < 7) {
        return Err("type the phone number with its country code".into());
    }
    let r = start(&app, phone).await;
    if let Err(e) = &r {
        let run = live().run;
        tell(&app, run, |s| *s = Status { error: Some(e.clone()), ..Status::new(Phase::Ended) });
    }
    r
}

/// Try the connection now instead of at the client's next attempt.
#[tauri::command]
pub async fn wa_retry() -> Result<(), String> {
    let client = live().client.clone().ok_or("WhatsApp isn't started")?;
    client.reconnect_immediately().await;
    Ok(())
}

/// Unlink this device from the account and delete its chats here.
#[tauri::command]
pub async fn wa_unlink(app: AppHandle) -> Result<(), String> {
    let _turn = TURN.lock().await;
    // Offline there is no telling WhatsApp, and the phone would go on listing this device.
    let client = client().map_err(|_| "connect first, or remove tri-code under Linked devices on your phone")?;
    let _ = tokio::time::timeout(Duration::from_secs(15), client.logout()).await;
    drop(client);
    halt(&app, Phase::Ended).await;
    let r = wipe(&app).await;
    changed(&app, None);
    r
}

#[tauri::command(async)]
pub fn wa_chats(app: AppHandle) -> Result<Vec<Chat>, String> {
    let own = live().client.as_ref().and_then(|c| c.pn()).map(|j| j.to_string());
    with(&app, |s| s.chats(own.as_deref()))
}

/// A page of a chat, oldest first: the latest, or the one before the message at `before` (its `at`
/// and `seq`).
#[tauri::command(async)]
pub fn wa_messages(app: AppHandle, chat: String, before: Option<(i64, i64)>, limit: Option<usize>) -> Result<Vec<Msg>, String> {
    with(&app, |s| s.messages(&chat, before, limit.unwrap_or(PAGE).clamp(1, 1000)))
}

#[tauri::command(async)]
pub fn wa_send(app: AppHandle, chat: String, text: String, quote: Option<String>) -> Result<Msg, String> {
    if text.trim().is_empty() {
        return Err("there is nothing to send".into());
    }
    let message = match quote {
        Some(id) => wa::Message::text_with_context(text, quoting(&app, &chat, &id)?),
        None => wa::Message::text(text),
    };
    post(&app, &chat, message)
}

/// Send a file: a JPEG or PNG as a photo, an MP4 as a video, the rest as a document.
#[tauri::command]
pub async fn wa_send_file(app: AppHandle, chat: String, path: String, caption: String, quote: Option<String>) -> Result<Msg, String> {
    let client = client().map_err(|_| "files need a connection: try again once WhatsApp is back")?;
    let context = quote.map(|id| quoting(&app, &chat, &id)).transpose()?.map(Box::new);
    let path = PathBuf::from(path);
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).ok_or("that isn't a file")?;
    let size = std::fs::metadata(&path).map_err(|e| format!("couldn't read {name}: {e}"))?.len();
    if size > MAX_FILE {
        return Err(format!("{name} is too large: files up to {} MB can be sent from here", MAX_FILE >> 20));
    }
    let from = path.clone();
    let bytes = tauri::async_runtime::spawn_blocking(move || std::fs::read(from))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("couldn't read {name}: {e}"))?;
    let (media, mime) = read::media_type(&name);
    let up = client.upload(bytes, media, Default::default()).await.map_err(|e| format!("couldn't upload {name}: {e}"))?;
    let caption = Some(caption.trim().to_string()).filter(|c| !c.is_empty());
    let message = match media {
        MediaType::Image => {
            let mut o = ImageOptions::default().with_mimetype(mime);
            (o.caption, o.context_info) = (caption, context);
            image_message(up, o)
        }
        MediaType::Video => {
            let mut o = VideoOptions::default().with_mimetype(mime);
            (o.caption, o.context_info) = (caption, context);
            video_message(up, o)
        }
        _ => {
            let mut o = DocumentOptions::default().with_mimetype(mime).with_file_name(name);
            (o.caption, o.context_info) = (caption, context);
            document_message(up, o)
        }
    };
    post(&app, &chat, message)
}

/// Try a message that failed again.
#[tauri::command(async)]
pub fn wa_resend(app: AppHandle, chat: String, id: String) -> Result<(), String> {
    with(&app, |s| s.retry(&chat, &id))?;
    changed(&app, Some(&chat));
    tauri::async_runtime::spawn(flush(app));
    Ok(())
}

/// The user has the chat in front of them: clear its count and send read receipts.
#[tauri::command]
pub async fn wa_read(app: AppHandle, chat: String) -> Result<(), String> {
    // Without a connection the receipts couldn't go, so it stays unread until it is back.
    let client = client()?;
    let unread = with(&app, |s| s.read(&chat))?;
    if unread.is_empty() {
        return Ok(());
    }
    changed(&app, Some(&chat));
    // One receipt for each person's messages.
    let mut by: Vec<(&str, &str, Vec<&str>)> = Vec::new();
    for u in &unread {
        match by.iter_mut().find(|(p, s, _)| *p == u.peer && *s == u.sender) {
            Some((_, _, ids)) => ids.push(&u.id),
            None => by.push((&u.peer, &u.sender, vec![&u.id])),
        }
    }
    for (peer, sender, ids) in by {
        let sender = if store::is_group(peer) { Some(jid(sender)?) } else { None };
        client.mark_as_read(&jid(peer)?, sender.as_ref(), &ids).await.map_err(|e| e.to_string())?;
    }
    Ok(())
}

async fn fetch(app: &AppHandle, chat: &str, id: &str) -> Result<Vec<u8>, String> {
    let raw = with(app, |s| s.raw(chat, id))?.ok_or("that message is gone")?.raw;
    let message = wa::Message::decode_from_slice(&raw).map_err(|e| e.to_string())?;
    let file = read::file(&message).ok_or("that message has no file")?;
    let client = client()?;
    client.download(file, DownloadLimits::new(MAX_FILE, MAX_FILE)).await.map_err(|e| {
        eprintln!("whatsapp: a file couldn't be fetched: {e}");
        "WhatsApp couldn't give this file: it may be too old or too large. Open it on your phone.".to_string()
    })
}

/// A small profile picture's bytes, from WhatsApp's own servers only.
fn download_picture(url: &str) -> Result<Vec<u8>, String> {
    let host = url.strip_prefix("https://").and_then(|u| u.split(['/', '?', '#']).next()).unwrap_or_default();
    if !host.ends_with(".whatsapp.net") {
        return Err("a picture's address isn't WhatsApp's".into());
    }
    let config = ureq::config::Config::builder().timeout_global(Some(Duration::from_secs(20))).max_redirects(0).build();
    let mut r = ureq::Agent::new_with_config(config).get(url).call().map_err(|e| e.to_string())?;
    r.body_mut().with_config().limit(1 << 20).read_to_vec().map_err(|e| e.to_string())
}

/// A person's or group's profile picture as a data: URL; None when they have none or keep it
/// private. Kept in the store, so WhatsApp is asked about each only now and then.
#[tauri::command]
pub async fn wa_picture(app: AppHandle, jid: String) -> Result<Option<String>, String> {
    /// Two at a time: a full list of chats asks for all of theirs at once.
    static ASKING: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let show = |b: Vec<u8>| format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(b));
    let kept = with(&app, |s| s.picture(&jid))?;
    if let Some((data, true)) = kept {
        return Ok(data.map(show));
    }
    let old = kept.and_then(|(data, _)| data);
    let _turn = ASKING.acquire().await.map_err(|e| e.to_string())?;
    match ask_picture(&jid).await {
        Ok(new) => {
            with(&app, |s| s.set_picture(&jid, new.as_deref()))?;
            Ok(new.map(show))
        }
        Err(e) => old.map(|b| Some(show(b))).ok_or(e),
    }
}

async fn ask_picture(id: &str) -> Result<Option<Vec<u8>>, String> {
    let (client, of) = (client()?, jid(id)?);
    let target = if store::is_group(id) { ProfilePictureTarget::Group(&of) } else { ProfilePictureTarget::Contact(&of) };
    let request = ProfilePictureRequest::new(target, ProfilePictureType::Preview).timeout(Some(Duration::from_secs(20)));
    let found = match client.pictures().lookup(request).await.map_err(|e| e.to_string())? {
        ProfilePictureLookup::NotFound | ProfilePictureLookup::NotAuthorized => return Ok(None),
        other => other.into_found().ok_or("WhatsApp gave no picture")?,
    };
    tauri::async_runtime::spawn_blocking(move || download_picture(&found.url)).await.map_err(|e| e.to_string())?.map(Some)
}

/// A message's photo, video, voice note or file.
#[tauri::command]
pub async fn wa_media(app: AppHandle, chat: String, id: String) -> Result<tauri::ipc::Response, String> {
    fetch(&app, &chat, &id).await.map(tauri::ipc::Response::new)
}

/// Save a message's file to `to`, a path the user picked.
#[tauri::command]
pub async fn wa_save(app: AppHandle, chat: String, id: String, to: String) -> Result<(), String> {
    let bytes = fetch(&app, &chat, &id).await?;
    tauri::async_runtime::spawn_blocking(move || std::fs::write(&to, bytes).map_err(|e| format!("couldn't save {to}: {e}"))).await.map_err(|e| e.to_string())?
}

/// The app is quitting: say goodbye, so messages wait for the next launch rather than get lost.
pub fn close() {
    let client = {
        let mut l = live();
        l.run += 1;
        l.client.take()
    };
    if let Some(c) = client {
        tauri::async_runtime::block_on(async { drop(tokio::time::timeout(Duration::from_secs(3), c.shutdown()).await) });
    }
}
