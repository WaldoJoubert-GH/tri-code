//! The WhatsApp Window's backend: the user's own accounts, each linked as one of its devices the way
//! WhatsApp Web is, through `whatsapp-rust` (an unofficial client).
//!
//! The accounts are the app's, not a project's. `wa_open` connects them; each client then reconnects
//! by itself until the app quits or `wa_account_remove`. An account's events are read in order by one
//! thread, which keeps them in its `Store` and tells the window what changed: `wa:status` (a
//! connection), `wa:accounts` (the accounts, or the lock), `wa:changed` (a chat to read again, or
//! null for all of them), `wa:typing`, `wa:presence` and `wa:message` (a message worth an alert).
//!
//! The window knows chats and people by an address with its account in front (`work/123@g.us`): one
//! person can be in two accounts. `find` takes them apart, and `shown` also refuses while the
//! account's messages are hidden (accounts.rs).
//!
//! What the user sends is stored first and then sent from the store, oldest first (`flush`), so a
//! message typed offline goes out once the connection is back, and none goes out twice.
//!
//! In the app's local data: `whatsapp/accounts.json`, and for each account `session.db` (the client's
//! keys) and `chats.db`, in `whatsapp/<id>/` (the first account's in `whatsapp/` itself).

mod accounts;
mod read;
mod store;

use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use whatsapp_rust::download::{DownloadLimits, MediaType};
use whatsapp_rust::media::{AudioOptions, DocumentOptions, ImageOptions, VideoOptions, audio_message, document_message, image_message, video_message};
use whatsapp_rust::pair_code::PairCodeOptions;
use whatsapp_rust::prelude::*;
use whatsapp_rust::{AppStateResyncMode, MessageRef, PinDuration, RevokeType, WAPatchName};
use whatsapp_rust::types::message::EditAttribute;
use whatsapp_rust::types::presence::{ChatActivity, PresenceStatus, ReceiptType};

use base64::Engine;
use whatsapp_rust::features::{ProfilePictureLookup, ProfilePictureRequest, ProfilePictureTarget, ProfilePictureType};

use accounts::{Account, Book, FIRST, Fresh};
use store::{Ask, Chat, DELIVERED, Member, Msg, Named, New, READ, Raw, SENT, Setting, Store, WAITING};

/// The largest file sent or fetched: it is held in memory on the way.
const MAX_FILE: u64 = 100 << 20;
/// Messages in a page of a chat.
const PAGE: usize = 60;
/// A message older than this when it arrives was sent while the app was away: no alert.
const FRESH: i64 = 60;
/// How long WhatsApp lets a message be edited, in seconds.
const EDITABLE: i64 = 15 * 60;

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
    /// Shown as online, and the person whose own status is followed.
    present: (bool, Option<String>),
}

/// What an account has open while the app runs.
struct Running {
    id: String,
    live: Mutex<Live>,
    store: Mutex<Option<Store>>,
    /// One sender at a time, which keeps messages in order.
    outbox: tokio::sync::Mutex<()>,
}

static RUNNING: Mutex<Vec<Arc<Running>>> = Mutex::new(Vec::new());
static BOOK: Mutex<Option<Book>> = Mutex::new(None);
/// Held while the window is told a status or the accounts, so an older one never lands after a newer.
static SAY: Mutex<()> = Mutex::new(());
/// One start, stop or unlink at a time.
static TURN: LazyLock<tokio::sync::Mutex<()>> = LazyLock::new(Default::default);

fn held<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// An account, and the app to tell about it.
#[derive(Clone)]
struct Acct {
    app: AppHandle,
    on: Arc<Running>,
}

impl Acct {
    /// Only an account in the book: its id names a folder.
    fn get(app: &AppHandle, id: &str) -> Result<Self, String> {
        book(app, |b| b.get(id).map(|_| ()).ok_or_else(|| "that WhatsApp account is gone".to_string()))?;
        let mut all = held(&RUNNING);
        let on = match all.iter().find(|r| r.id == id) {
            Some(r) => r.clone(),
            None => {
                let live = Live { run: 0, client: None, status: Status::new(Phase::Off), present: (false, None) };
                let r = Arc::new(Running { id: id.into(), live: Mutex::new(live), store: Mutex::new(None), outbox: Default::default() });
                all.push(r.clone());
                r
            }
        };
        Ok(Self { app: app.clone(), on })
    }

    fn live(&self) -> MutexGuard<'_, Live> {
        held(&self.on.live)
    }

    /// An address as the window knows it.
    fn label(&self, jid: &str) -> String {
        format!("{}/{jid}", self.on.id)
    }

    fn labelled(&self, m: Msg) -> Msg {
        Msg { chat: self.label(&m.chat), from: if m.from.is_empty() { m.from } else { self.label(&m.from) }, ..m }
    }

    fn client(&self) -> Result<Arc<Client>, String> {
        let l = self.live();
        match (&l.client, l.status.phase) {
            (Some(c), Phase::Online) => Ok(c.clone()),
            _ => Err("WhatsApp isn't connected".into()),
        }
    }
}

/// The account and the address in what the window calls a chat or a person.
fn find(app: &AppHandle, at: &str) -> Result<(Acct, String), String> {
    let (id, jid) = at.split_once('/').ok_or("that isn't a WhatsApp chat")?;
    Ok((Acct::get(app, id)?, jid.to_string()))
}

/// `find`, for what shows or changes a chat's messages.
fn shown(app: &AppHandle, chat: &str) -> Result<(Acct, String), String> {
    let found = find(app, chat)?;
    if book(app, |b| Ok(b.hidden(&found.0.on.id)))? { Err("these messages are hidden until you enter your PIN".into()) } else { Ok(found) }
}

fn root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("whatsapp"))
}

fn folder(root: &Path, id: &str) -> PathBuf {
    if id == FIRST { root.to_path_buf() } else { root.join(id) }
}

fn made(d: PathBuf) -> Result<PathBuf, String> {
    std::fs::create_dir_all(&d).map_err(|e| format!("couldn't make {}: {e}", d.display()))?;
    Ok(d)
}

fn dir(acct: &Acct) -> Result<PathBuf, String> {
    made(folder(&root(&acct.app)?, &acct.on.id))
}

fn book<T>(app: &AppHandle, f: impl FnOnce(&mut Book) -> Result<T, String>) -> Result<T, String> {
    let mut b = held(&BOOK);
    if b.is_none() {
        *b = Some(Book::load(&made(root(app)?)?)?);
    }
    f(b.as_mut().unwrap())
}

fn with<T>(acct: &Acct, f: impl FnOnce(&mut Store) -> rusqlite::Result<T>) -> Result<T, String> {
    let mut store = held(&acct.on.store);
    if store.is_none() {
        *store = Some(Store::open(&dir(acct)?.join("chats.db")).map_err(|e| format!("couldn't open the chats: {e}"))?);
    }
    f(store.as_mut().unwrap()).map_err(|e| e.to_string())
}

/// `with` where there is nobody to tell.
fn keep<T>(acct: &Acct, f: impl FnOnce(&mut Store) -> rusqlite::Result<T>) -> Option<T> {
    with(acct, f).inspect_err(|e| eprintln!("whatsapp: {e}")).ok()
}

fn changed(acct: &Acct, chat: Option<&str>) {
    let _ = acct.app.emit("wa:changed", chat.map(|c| acct.label(c)));
}

/// Change the status, unless `run` is over.
fn tell(acct: &Acct, run: u64, f: impl FnOnce(&mut Status)) {
    let _say = held(&SAY);
    let status = {
        let mut l = acct.live();
        if l.run != run {
            return;
        }
        f(&mut l.status);
        l.status.clone()
    };
    let _ = acct.app.emit("wa:status", serde_json::json!({ "account": acct.on.id, "status": status }));
}

fn jid(s: &str) -> Result<Jid, String> {
    s.parse().map_err(|_| "that isn't a WhatsApp chat".to_string())
}

// ── connecting ──────────────────────────────────────────────────────

/// Remove the account's files. The client can hold its database open for a moment after it stops,
/// so `unlinked` stays behind until they are gone, and the next start finishes the job.
async fn wipe(acct: &Acct) -> Result<(), String> {
    let d = dir(acct)?;
    std::fs::write(d.join("unlinked"), "").map_err(|e| e.to_string())?;
    *held(&acct.on.store) = None;
    wipe_files(&d, acct.on.id != FIRST).await
}

/// The files in `d`, and `d` itself with `whole`.
async fn wipe_files(d: &Path, whole: bool) -> Result<(), String> {
    let mark = d.join("unlinked");
    std::fs::write(&mark, "").map_err(|e| e.to_string())?;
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
            None => {
                std::fs::remove_file(&mark).map_err(|e| e.to_string())?;
                if whole {
                    // Only when empty; `dir` makes it again.
                    let _ = std::fs::remove_dir(d);
                }
                return Ok(());
            }
            Some(e) if left == 0 => return Err(format!("couldn't delete the old session, restart tri-code to finish: {e}")),
            Some(_) => tokio::time::sleep(Duration::from_millis(150)).await,
        }
    }
    Ok(())
}

/// Stop the running client, if any, and leave `phase` behind.
async fn halt(acct: &Acct, phase: Phase) {
    let (old, run) = {
        let mut l = acct.live();
        l.run += 1;
        (l.client.take(), l.run)
    };
    tell(acct, run, |s| *s = Status::new(phase));
    if let Some(c) = old {
        let _ = tokio::time::timeout(Duration::from_secs(5), c.shutdown()).await;
    }
}

/// Connect, or show a code to link with, unless `code` is off: then an account that isn't linked waits.
async fn start(acct: &Acct, phone: Option<String>, code: bool) -> Result<(), String> {
    halt(acct, Phase::Connecting).await;
    let d = dir(acct)?;
    if d.join("unlinked").exists() {
        wipe(acct).await?;
        dir(acct)?;
    }
    with(acct, |s| read::upgrade(s))?;
    let session = d.join("session.db");
    let backend = SqliteStore::open(&session.to_string_lossy()).await.map_err(|e| format!("couldn't open the session: {e}"))?;
    let mut bot = Bot::builder().with_backend(backend);
    if let Some(phone_number) = phone {
        bot = bot.with_pair_code(PairCodeOptions { phone_number, ..Default::default() });
    }
    let bot = bot.build().await.map_err(|e| e.to_string())?;
    let client = bot.client();
    let linked = client.pn().is_some();
    if linked {
        book(&acct.app, |b| b.linked(&acct.on.id))?;
    } else if !code {
        let run = acct.live().run;
        tell(acct, run, |s| *s = Status::new(Phase::Ended));
        return Ok(());
    }
    let run = {
        let mut l = acct.live();
        l.client = Some(client.clone());
        l.run
    };
    if !linked {
        tell(acct, run, |s| s.phase = Phase::Linking);
    }

    // Subscribed before it runs, so no event is missed.
    let (events, rx) = ChannelEventHandler::unbounded();
    let subscription = client.subscribe_handler(events);
    let (a, c) = (acct.clone(), client.clone());
    std::thread::Builder::new()
        .name("whatsapp".into())
        .spawn(move || {
            while let Ok(event) = rx.recv_blocking() {
                if a.live().run != run {
                    break;
                }
                on_event(&a, run, &c, &event);
            }
        })
        .map_err(|e| e.to_string())?;

    let a = acct.clone();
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

fn on_event(acct: &Acct, run: u64, client: &Arc<Client>, event: &Event) {
    match event {
        Event::PairingQrCode(q) => match draw(&q.code) {
            Ok(svg) => tell(acct, run, |s| {
                s.phase = Phase::Linking;
                s.qr = Some(svg);
            }),
            Err(e) => tell(acct, run, |s| s.error = Some(e)),
        },
        Event::PairingCode(c) => tell(acct, run, |s| {
            s.phase = Phase::Linking;
            s.code = Some(c.code.clone());
        }),
        Event::PairingCodeError(_) => tell(acct, run, |s| {
            s.phase = Phase::Ended;
            s.error = Some("WhatsApp didn't accept that phone number. Check the country code, or scan the QR code instead.".into());
        }),
        Event::PairingQrCodesExhausted(_) => tell(acct, run, |s| *s = Status::new(Phase::Ended)),
        Event::PairError(e) => tell(acct, run, |s| *s = Status { error: Some(format!("Linking failed: {}", e.error)), ..Status::new(Phase::Ended) }),
        Event::PairSuccess(_) => tell(acct, run, |s| *s = Status { syncing: Some(0), ..Status::new(Phase::Connecting) }),
        Event::Connected(_) => {
            acct.live().present = (false, None);
            if let Some(name) = twin(acct, client) {
                return drop_twin(acct, run, name);
            }
            tell(acct, run, |s| *s = Status { syncing: s.syncing, ..Status::new(Phase::Online) });
            if let Err(e) = book(&acct.app, |b| b.linked(&acct.on.id)) {
                eprintln!("whatsapp: {e}");
            }
            told(&acct.app);
            tauri::async_runtime::spawn(settle(acct.clone(), client.clone()));
        }
        Event::Disconnected(_) => tell(acct, run, |s| {
            if s.phase == Phase::Online {
                s.phase = Phase::Offline;
            }
        }),
        Event::LoggedOut(_) => {
            let acct = acct.clone();
            tauri::async_runtime::spawn(async move {
                let _turn = TURN.lock().await;
                if acct.live().run != run {
                    return;
                }
                halt(&acct, Phase::Ended).await;
                let gone = wipe(&acct).await.err();
                let run = acct.live().run;
                tell(&acct, run, |s| s.error = Some(gone.unwrap_or_else(|| "This device was unlinked from your phone. Link it again to carry on.".into())));
                changed(&acct, None);
            });
        }
        Event::StreamReplaced(_) => tell(acct, run, |s| s.error = Some("Another copy of tri-code is using this link.".into())),
        Event::ClientOutdated(_) => tell(acct, run, |s| s.error = Some("WhatsApp no longer accepts this version of the client. Update tri-code.".into())),
        Event::TemporaryBan(_) => tell(acct, run, |s| s.error = Some("WhatsApp has blocked this account for a while. Check your phone.".into())),
        Event::Messages(batch) => {
            for m in batch.messages.iter() {
                on_message(acct, client, m);
            }
        }
        Event::Receipt(r) => {
            let status = match r.r#type {
                ReceiptType::Delivered => DELIVERED,
                ReceiptType::Read | ReceiptType::Played => READ,
                // Read on the phone, or another device of this account.
                ReceiptType::ReadSelf => {
                    let chat = r.source.chat.to_string();
                    if keep(acct, |s| s.read_elsewhere(&chat)).is_some() {
                        changed(acct, Some(&canon(acct, &chat)));
                    }
                    return;
                }
                _ => return,
            };
            let chat = r.source.chat.to_string();
            let ids: Vec<String> = r.message_ids.iter().map(|i| i.to_string()).collect();
            keep(acct, |s| s.status(&chat, &ids, status));
            changed(acct, Some(&canon(acct, &chat)));
        }
        Event::HistorySync(h) => {
            if let Some(sync) = h.get() {
                keep(acct, |s| s.batch(|s| read::history(s, sync)));
            }
            if let Some(p) = h.progress() {
                tell(acct, run, |s| s.syncing = (p < 100).then_some(p));
            }
            changed(acct, None);
        }
        Event::ContactUpdate(c) => {
            let id = c.jid.to_string();
            keep(acct, |s| {
                if let (Some(lid), Some(pn)) = (&c.action.lid_jid, &c.action.pn_jid) {
                    s.learn(lid, pn)?;
                }
                match c.action.full_name.as_ref().or(c.action.first_name.as_ref()) {
                    Some(n) => s.name(&id, n, Named::Contact),
                    None => Ok(()),
                }
            });
            changed(acct, None);
        }
        Event::GroupUpdate(g) => {
            let (acct, client, id) = (acct.clone(), client.clone(), g.group_jid.clone());
            tauri::async_runtime::spawn(async move {
                if let Ok(m) = client.groups().fetch_metadata(&id).await {
                    keep(&acct, |s| s.group(&id.to_string(), m.subject.as_deref(), Some(m.participants.len() as i64)));
                    changed(&acct, Some(&id.to_string()));
                }
            });
        }
        Event::MuteUpdate(m) => {
            let until = if m.action.muted == Some(true) { m.action.mute_end_timestamp.filter(|t| *t != 0).map_or(-1, read::seconds) } else { 0 };
            keep(acct, |s| s.set(&m.jid.to_string(), Setting::Mute, until));
            changed(acct, None);
        }
        Event::ArchiveUpdate(a) => {
            keep(acct, |s| s.set(&a.jid.to_string(), Setting::Archive, i64::from(a.action.archived == Some(true))));
            changed(acct, None);
        }
        Event::PinUpdate(p) => {
            keep(acct, |s| s.set(&p.jid.to_string(), Setting::Pin, i64::from(p.action.pinned == Some(true))));
            changed(acct, None);
        }
        Event::LockChatUpdate(l) => {
            keep(acct, |s| s.set(&l.jid.to_string(), Setting::Lock, i64::from(l.action.locked == Some(true))));
            changed(acct, None);
        }
        Event::UnarchiveChatsSettingUpdate(u) => {
            keep(acct, |s| s.set_unarchive(u.unarchive_chats));
        }
        Event::PictureUpdate(p) => {
            let id = p.jid.to_string();
            keep(acct, |s| s.forget_picture(&id));
            let _ = acct.app.emit("wa:picture", acct.label(&canon(acct, &id)));
        }
        Event::StarUpdate(u) => {
            let chat = u.chat_jid.to_string();
            keep(acct, |s| s.star(&chat, &u.message_id, u.action.starred == Some(true)));
            if !u.from_full_sync {
                changed(acct, Some(&canon(acct, &chat)));
            }
        }
        // An old one in a full sync says nothing about what came since.
        Event::MarkChatAsReadUpdate(u) if !u.from_full_sync => {
            let chat = u.jid.to_string();
            keep(acct, |s| if u.action.read == Some(false) { s.mark_unread(&chat) } else { s.read_elsewhere(&chat) });
            changed(acct, Some(&canon(acct, &chat)));
        }
        Event::DeleteMessageForMeUpdate(u) => {
            let chat = u.chat_jid.to_string();
            keep(acct, |s| s.forget(&chat, &u.message_id));
            changed(acct, Some(&canon(acct, &chat)));
        }
        Event::MissedCall(c) => {
            let chat = store::bare(&c.from.to_string());
            if read::is_chat(&chat) {
                let new = New { id: c.call_id.clone(), sender: chat.clone(), peer: chat.clone(), at: c.timestamp.as_secs(), kind: "call", status: SENT, ..New::default() };
                arrived(acct, &chat, &new);
            }
        }
        Event::ChatPresence(p) => {
            let (chat, src) = (p.source.chat.to_string(), &p.source);
            if src.is_from_me || !read::is_chat(&chat) {
                return;
            }
            let doing = match p.state {
                ChatActivity::Typing => "typing",
                ChatActivity::RecordingAudio => "recording",
                _ => "",
            };
            let who = keep(acct, |s| s.person(&src.sender.to_string())).unwrap_or_default();
            let _ = acct.app.emit("wa:typing", serde_json::json!({ "chat": acct.label(&canon(acct, &chat)), "who": who, "doing": doing }));
        }
        Event::Presence(p) => {
            let online = p.status == PresenceStatus::Available;
            let seen = p.last_seen.as_ref().map(|t| t.as_secs() * 1000);
            let _ = acct.app.emit("wa:presence", serde_json::json!({ "chat": acct.label(&canon(acct, &p.from.to_string())), "online": online, "seen": seen }));
        }
        Event::DeleteChatUpdate(d) => {
            keep(acct, |s| s.delete_chat(&d.jid.to_string()));
            changed(acct, None);
        }
        _ => {}
    }
}

/// The name of the linked account here that has this one's number, when this one is only now linked.
fn twin(acct: &Acct, client: &Client) -> Option<String> {
    let me = client.pn()?.user.to_string();
    let same: Vec<String> = held(&RUNNING)
        .iter()
        .filter(|r| r.id != acct.on.id && held(&r.live).client.as_ref().and_then(|c| c.pn()).is_some_and(|p| p.user == me))
        .map(|r| r.id.clone())
        .collect();
    book(&acct.app, |b| {
        let new = b.get(&acct.on.id).is_some_and(|a| !a.linked);
        Ok(same.iter().filter_map(|id| b.get(id)).find(|a| new && a.linked).map(|a| a.name.clone()))
    })
    .ok()
    .flatten()
}

/// The same number linked twice would show every chat and alert twice: the second link goes.
fn drop_twin(acct: &Acct, run: u64, name: String) {
    let acct = acct.clone();
    tauri::async_runtime::spawn(async move {
        let _turn = TURN.lock().await;
        let client = match acct.live() {
            l if l.run == run => l.client.clone(),
            _ => return,
        };
        if let Some(c) = client {
            let _ = tokio::time::timeout(Duration::from_secs(15), c.logout()).await;
        }
        halt(&acct, Phase::Ended).await;
        if let Err(e) = wipe(&acct).await {
            eprintln!("whatsapp: {e}");
        }
        let run = acct.live().run;
        tell(&acct, run, |s| s.error = Some(format!("That number is already linked here, as {name}. Use the phone with the other number.")));
        changed(&acct, None);
    });
}

fn canon(acct: &Acct, chat: &str) -> String {
    keep(acct, |s| s.canon(chat)).unwrap_or_else(|| store::bare(chat))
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
async fn settle(acct: Acct, client: Arc<Client>) {
    if let (Some(lid), Some(pn)) = (client.lid(), client.pn()) {
        keep(&acct, |s| s.learn(&lid.to_string(), &pn.to_string()));
    }
    if let Some(pn) = client.pn() {
        keep(&acct, |s| s.set_own(&pn.to_string()));
    }
    let sending = tauri::async_runtime::spawn(flush(acct.clone()));
    settings(&acct, &client).await;
    match client.groups().list_participating().await {
        Ok(groups) => {
            keep(&acct, |s| s.batch(|s| groups.iter().try_for_each(|g| s.group(&g.id.to_string(), g.subject.as_deref(), g.participant_count.map(i64::from)))));
        }
        Err(e) => eprintln!("whatsapp: couldn't list the groups: {e}"),
    }
    changed(&acct, None);
    let _ = sending.await;
}

/// Once per link, have WhatsApp send every chat's mute, archive, pin and lock: a change is only sent
/// as it happens, so one that was missed would stay missed.
async fn settings(acct: &Acct, client: &Client) {
    if keep(acct, |s| s.has_settings()) != Some(false) {
        return;
    }
    // Not to be cut short: the library writes its own state as the answer comes in.
    match client.resync_app_state([WAPatchName::RegularHigh, WAPatchName::RegularLow], AppStateResyncMode::Snapshot).await {
        Ok(r) if r.all_synced() => {
            keep(acct, |s| s.got_settings());
        }
        Ok(_) => eprintln!("whatsapp: some chat settings didn't come, trying again at the next connection"),
        Err(e) => eprintln!("whatsapp: couldn't get the chat settings: {e}"),
    }
}

/// A new message, or an edit or deletion of an earlier one.
fn on_message(acct: &Acct, client: &Arc<Client>, m: &InboundMessage) {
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
    keep(acct, |s| {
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
        keep(acct, |s| {
            let Some(old) = s.raw(&chat, &id)? else { return Ok(()) };
            let author = old.me == src.is_from_me && (old.me || s.canon(&old.sender)? == s.canon(&sender)?);
            match text {
                Some(t) if author => s.edit(&chat, &id, &t),
                None if author || admin => s.revoke(&chat, &id),
                _ => Ok(()),
            }
        });
        return changed(acct, Some(&canon(acct, &chat)));
    }

    if let Some((id, emoji, when)) = read::reaction(&m.message) {
        let who = (!src.is_from_me).then_some(sender.as_str());
        keep(acct, |s| s.react(&chat, &id, who, &emoji, when));
        return changed(acct, Some(&canon(acct, &chat)));
    }
    if let (Some((tag, when)), true) = (read::tag(&m.message), src.is_group) {
        keep(acct, |s| s.set_tag(&chat, &sender, &tag, when));
        return changed(acct, Some(&canon(acct, &chat)));
    }

    if let Some((id, on, when, secs)) = read::pin(&m.message) {
        keep(acct, |s| s.pin(&chat, &id, on, when, secs));
        return changed(acct, Some(&canon(acct, &chat)));
    }
    let own = own(client);
    if let Some(a) = read::answer(&m.message) {
        keep(acct, |s| {
            let (Some(q), Some(ask)) = (s.raw(&chat, a.id)?, s.ask(&chat, a.id)?) else { return Ok(()) };
            let Ok(question) = wa::Message::decode_from_slice(&q.raw) else { return Ok(()) };
            let asked_by = if q.me { own.clone() } else { s.aliases(&q.sender)? };
            let by = if src.is_from_me { own.clone() } else { s.aliases(&sender)? };
            match read::picks(&question, &a, &asked_by, &by, &ask.options) {
                Some(picks) => s.vote(&chat, a.id, (!src.is_from_me).then_some(sender.as_str()), &picks, a.at),
                None => {
                    eprintln!("whatsapp: an answer to a poll or an event couldn't be read");
                    Ok(())
                }
            }
        });
        return changed(acct, Some(&canon(acct, &chat)));
    }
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
    arrived(acct, &chat, &new);
}

/// Keep something new in a chat, and alert about it when it is worth one.
fn arrived(acct: &Acct, chat: &str, new: &New) {
    let (group, at) = (store::is_group(chat), new.at);
    let said = keep(acct, |s| s.name_mentions(&new.text)).map_or_else(|| new.text.clone(), |(t, _)| t);
    let (text, me) = (read::line(new.kind, &said, new.file.as_deref()), new.me);
    let Some((true, id, alerts)) = keep(acct, |s| Ok((s.add(chat, new, true)?, s.canon(chat)?, s.alerts(chat)?))) else { return };
    changed(acct, Some(&id));
    if !me && alerts && read::now() - at < FRESH {
        let from = keep(acct, |s| {
            let who = s.one(&id, &new.id)?.map(|m| m.who).unwrap_or_default();
            Ok((s.title(&id)?, who))
        });
        if let Some((name, who)) = from {
            // An alert shows over whatever is on screen, so it never says what a hidden message does.
            let body = match book(&acct.app, |b| Ok(b.hides(&acct.on.id))) {
                Ok(false) if group => format!("{who}: {text}"),
                Ok(false) => text,
                _ => "New message".into(),
            };
            let _ = acct.app.emit("wa:message", serde_json::json!({ "chat": acct.label(&id), "name": name, "text": body }));
        }
    }
}

/// This account's addresses, without the device.
fn own(client: &Client) -> Vec<String> {
    [client.pn(), client.lid()].into_iter().flatten().map(|j| store::bare(&j.to_string())).collect()
}

// ── sending ─────────────────────────────────────────────────────────

/// Send what is waiting, oldest first.
async fn flush(acct: Acct) {
    let _one = acct.on.outbox.lock().await;
    while let Ok(client) = acct.client() {
        let Some((chat, id, raw)) = keep(&acct, |s| s.waiting()).and_then(|w| w.into_iter().next()) else { return };
        let sent = send(&acct, &client, &chat, &id, &raw).await;
        // The connection went: it stays waiting, and `settle` comes back for it.
        if sent.is_err() && (!client.is_logged_in() || acct.client().is_err()) {
            return;
        }
        keep(&acct, |s| match &sent {
            Ok(()) => s.status(&chat, std::slice::from_ref(&id), SENT),
            Err(e) => {
                eprintln!("whatsapp: a message wasn't sent: {e}");
                s.failed(&chat, &id)
            }
        });
        changed(&acct, Some(&chat));
        // A status that can't be written would send the same message for ever.
        if keep(&acct, |s| s.one(&chat, &id)).flatten().is_none_or(|m| m.status == WAITING) {
            return;
        }
    }
}

async fn send(acct: &Acct, client: &Client, chat: &str, id: &str, raw: &[u8]) -> Result<(), String> {
    let message = wa::Message::decode_from_slice(raw).map_err(|e| e.to_string())?;
    // The id it already has: trying again can't make a second message.
    let mut options = SendOptions::default().with_message_id(MessageId::new(id).map_err(|e| e.to_string())?);
    if let Some(s) = with(acct, |s| s.expiry(chat))? {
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
fn post(acct: &Acct, chat: &str, message: wa::Message) -> Result<Msg, String> {
    let client = acct.live().client.clone().ok_or("WhatsApp isn't connected")?;
    let me = client.pn().ok_or("WhatsApp isn't linked")?;
    let view = read::view(&message, &own(&client)).ok_or("there is nothing to send")?;
    let new = New {
        id: client.generate_message_id().to_string(),
        me: true,
        sender: store::bare(&me.to_string()),
        peer: chat.to_string(),
        at: read::now(),
        status: WAITING,
        expiry: with(acct, |s| s.expiry(chat))?,
        raw: message.encode_to_vec(),
        ..view
    };
    let msg = with(acct, |s| {
        s.add(chat, &new, true)?;
        s.one(chat, &new.id)
    })?
    .ok_or("the message couldn't be kept")?;
    changed(acct, Some(chat));
    tauri::async_runtime::spawn(flush(acct.clone()));
    Ok(acct.labelled(msg))
}

/// What goes along with a message that answers another or mentions people.
fn context(acct: &Acct, chat: &str, quote: Option<String>, mentioned: Vec<String>) -> Result<Option<wa::ContextInfo>, String> {
    let mut c = quote.map(|id| quoting(acct, chat, &id)).transpose()?;
    if !mentioned.is_empty() {
        c.get_or_insert_default().mentioned_jid = mentioned;
    }
    Ok(c)
}

/// What makes a message an answer to `id`.
fn quoting(acct: &Acct, chat: &str, id: &str) -> Result<wa::ContextInfo, String> {
    let q = with(acct, |s| s.raw(chat, id))?.filter(|q| !q.raw.is_empty()).ok_or("the message you're answering is gone")?;
    let message = wa::Message::decode_from_slice(&q.raw).map_err(|e| e.to_string())?;
    Ok(whatsapp_rust::wacore::proto_helpers::build_quote_context_with_info(id, &jid(&q.sender)?, &jid(&q.peer)?, &jid(chat)?, &message))
}

// ── commands ────────────────────────────────────────────────────────

/// The accounts as the window shows them.
#[derive(Serialize, Clone)]
pub struct Accounts {
    accounts: Vec<Shown>,
    pin: bool,
    locked: bool,
    relock: u32,
    online: bool,
}

#[derive(Serialize, Clone)]
pub struct Shown {
    #[serde(flatten)]
    account: Account,
    /// Its phone number, once connected since the app started.
    number: Option<String>,
    status: Status,
}

fn accounts(app: &AppHandle) -> Result<Accounts, String> {
    let (list, pin, locked, relock, online) = book(app, |b| Ok((b.accounts().to_vec(), b.has_pin(), b.locked(), b.relock(), b.online())))?;
    let accounts = list
        .into_iter()
        .map(|account| {
            let acct = Acct::get(app, &account.id)?;
            let l = acct.live();
            let number = l.client.as_ref().and_then(|c| c.pn()).map(|p| format!("+{}", p.user));
            Ok(Shown { number, status: l.status.clone(), account })
        })
        .collect::<Result<_, String>>()?;
    Ok(Accounts { accounts, pin, locked, relock, online })
}

/// Say what the accounts are now.
fn told(app: &AppHandle) {
    let _say = held(&SAY);
    match accounts(app) {
        Ok(a) => drop(app.emit("wa:accounts", a)),
        Err(e) => eprintln!("whatsapp: {e}"),
    }
}

/// Connect every account that isn't running, and say what the accounts are (`wa:accounts`). An account
/// alone that isn't linked shows a code.
#[tauri::command]
pub async fn wa_open(app: AppHandle) -> Result<(), String> {
    let _turn = TURN.lock().await;
    let ids: Vec<String> = book(&app, |b| Ok(b.accounts().iter().map(|a| a.id.clone()).collect()))?;
    let idle = |id: &str| held(&RUNNING).iter().find(|r| r.id == id).is_none_or(|r| held(&r.live).client.is_none());
    // The window was only reloaded: an account being linked in it isn't one that was given up on.
    if ids.iter().all(|id| idle(id)) {
        sweep(&app).await?;
    }
    let ids: Vec<String> = book(&app, |b| Ok(b.accounts().iter().map(|a| a.id.clone()).collect()))?;
    for id in ids.iter().filter(|id| idle(id)) {
        begin(&Acct::get(&app, id)?, None, ids.len() == 1).await.unwrap_or_else(|e| eprintln!("whatsapp: {e}"));
    }
    told(&app);
    Ok(())
}

/// Clear away accounts whose linking was never finished, and ones whose files were still in use
/// when they were removed.
async fn sweep(app: &AppHandle) -> Result<(), String> {
    let root = made(root(app)?)?;
    let unfinished = book(app, |b| b.prune())?;
    let known: Vec<String> = book(app, |b| Ok(b.accounts().iter().map(|a| a.id.clone()).collect()))?;
    let marked = std::fs::read_dir(&root).map_err(|e| e.to_string())?.flatten().filter(|e| e.path().join("unlinked").exists()).map(|e| e.file_name().to_string_lossy().into_owned());
    let mut gone: Vec<String> = marked.chain(unfinished).filter(|id| !known.contains(id)).collect();
    if root.join("unlinked").exists() && !known.iter().any(|k| k == FIRST) {
        gone.push(FIRST.into());
    }
    for id in gone {
        let d = folder(&root, &id);
        if d.exists() && let Err(e) = wipe_files(&d, id != FIRST).await {
            eprintln!("whatsapp: {e}");
        }
    }
    Ok(())
}

/// `start`, with a failure told in the status too.
async fn begin(acct: &Acct, phone: Option<String>, code: bool) -> Result<(), String> {
    let r = start(acct, phone, code).await;
    if let Err(e) = &r {
        let run = acct.live().run;
        tell(acct, run, |s| *s = Status { error: Some(e.clone()), ..Status::new(Phase::Ended) });
    }
    r
}

/// Connect an account anew, or show a code to link it with. `phone` links by a code typed on the
/// phone instead of a QR code.
#[tauri::command]
pub async fn wa_start(app: AppHandle, account: String, phone: Option<String>) -> Result<(), String> {
    let _turn = TURN.lock().await;
    let phone = phone.map(|p| p.chars().filter(char::is_ascii_digit).collect::<String>());
    if phone.as_ref().is_some_and(|p| p.len() < 7) {
        return Err("type the phone number with its country code".into());
    }
    begin(&Acct::get(&app, &account)?, phone, true).await
}

/// Try the connection now instead of at the client's next attempt.
#[tauri::command]
pub async fn wa_retry(app: AppHandle, account: String) -> Result<(), String> {
    let client = Acct::get(&app, &account)?.live().client.clone().ok_or("WhatsApp isn't started")?;
    client.reconnect_immediately().await;
    Ok(())
}

/// A new account, to link with `wa_start`. Its id.
#[tauri::command(async)]
pub fn wa_account_add(app: AppHandle, name: String, icon: String, color: String) -> Result<String, String> {
    let id = book(&app, |b| b.add(&name, &icon, &color))?;
    told(&app);
    Ok(id)
}

#[tauri::command(async)]
pub fn wa_account_set(app: AppHandle, account: String, name: String, icon: String, color: String, hide: bool) -> Result<(), String> {
    book(&app, |b| b.set(&account, &name, &icon, &color, hide))?;
    told(&app);
    changed(&Acct::get(&app, &account)?, None);
    Ok(())
}

/// Unlink this device from an account, delete its chats here and forget it.
#[tauri::command]
pub async fn wa_account_remove(app: AppHandle, account: String) -> Result<(), String> {
    let _turn = TURN.lock().await;
    let acct = Acct::get(&app, &account)?;
    if matches!(acct.live().status.phase, Phase::Connecting | Phase::Online | Phase::Offline) {
        // Offline there is no telling WhatsApp, and the phone would go on listing this device.
        let client = acct.client().map_err(|_| "connect first, or remove tri-code under Linked devices on your phone")?;
        let _ = tokio::time::timeout(Duration::from_secs(15), client.logout()).await;
    }
    halt(&acct, Phase::Ended).await;
    let r = wipe(&acct).await;
    book(&app, |b| b.remove(&account))?;
    if book(&app, |b| Ok(b.get(&account).is_none()))? {
        held(&RUNNING).retain(|r| r.id != account);
    }
    told(&app);
    changed(&acct, None);
    r
}

/// Set the PIN that hides messages, or change it. `current` is needed once there is one; `account`
/// starts hiding its messages with it.
#[tauri::command(async)]
pub fn wa_pin_set(app: AppHandle, pin: String, current: Option<String>, account: Option<String>) -> Result<(), String> {
    let fresh = Fresh::new(&pin)?;
    if book(&app, |b| Ok(b.has_pin()))? {
        check(&app, &current.unwrap_or_default())?;
    }
    book(&app, |b| b.set_pin(fresh, account.as_deref()))?;
    relisted(&app);
    Ok(())
}

fn check(app: &AppHandle, pin: &str) -> Result<(), String> {
    let kept = book(app, |b| b.begin())?;
    if !kept.passes(pin) {
        return Err("Wrong PIN".into());
    }
    book(app, |b| {
        b.unlock();
        Ok(())
    })
}

/// The accounts changed, and with them what the chats say.
fn relisted(app: &AppHandle) {
    told(app);
    let _ = app.emit("wa:changed", None::<String>);
}

#[tauri::command(async)]
pub fn wa_unlock(app: AppHandle, pin: String) -> Result<(), String> {
    check(&app, &pin)?;
    relisted(&app);
    Ok(())
}

#[tauri::command(async)]
pub fn wa_lock(app: AppHandle) -> Result<(), String> {
    book(&app, |b| {
        b.lock();
        Ok(())
    })?;
    relisted(&app);
    Ok(())
}

/// Minutes without use before the window locks by itself.
#[tauri::command(async)]
pub fn wa_relock(app: AppHandle, minutes: u32) -> Result<(), String> {
    book(&app, |b| b.set_relock(minutes))?;
    told(&app);
    Ok(())
}

/// Every account's chats in one list: pinned first, then the newest.
#[tauri::command(async)]
pub fn wa_chats(app: AppHandle) -> Result<Vec<Chat>, String> {
    let ids: Vec<String> = book(&app, |b| Ok(b.accounts().iter().map(|a| a.id.clone()).collect()))?;
    let mut out = Vec::new();
    for id in &ids {
        let acct = Acct::get(&app, id)?;
        let own = acct.live().client.as_ref().and_then(|c| c.pn()).map(|j| j.to_string());
        let chats = with(&acct, |s| s.chats(own.as_deref()))?;
        // Asked after they are read: locked in between, they are hidden.
        let hidden = book(&app, |b| Ok(b.hidden(id)))?;
        out.extend(chats.into_iter().map(|c| Chat {
            id: acct.label(&c.id),
            last: c.last.map(|m| acct.labelled(if hidden { m.hidden() } else { m })),
            ..c
        }));
    }
    if ids.len() > 1 {
        out.sort_by_key(|c| std::cmp::Reverse((c.pinned, c.last.as_ref().map_or(0, |m| m.at))));
    }
    Ok(out)
}

/// A page of a chat, oldest first: the latest, or the one before the message at `before` (its `at`
/// and `seq`).
#[tauri::command(async)]
pub fn wa_messages(app: AppHandle, chat: String, before: Option<(i64, i64)>, limit: Option<usize>) -> Result<Vec<Msg>, String> {
    let (acct, jid) = shown(&app, &chat)?;
    let page = with(&acct, |s| s.messages(&jid, before, limit.unwrap_or(PAGE).clamp(1, 5000)))?;
    Ok(page.into_iter().map(|m| acct.labelled(m)).collect())
}

#[tauri::command(async)]
pub fn wa_send(app: AppHandle, chat: String, text: String, quote: Option<String>, mentions: Vec<(String, String)>) -> Result<Msg, String> {
    let (acct, chat) = shown(&app, &chat)?;
    if text.trim().is_empty() {
        return Err("there is nothing to send".into());
    }
    let (text, mentioned) = read::mention(text, &mentions);
    let message = match context(&acct, &chat, quote, mentioned)? {
        Some(c) => wa::Message::text_with_context(text, c),
        None => wa::Message::text(text),
    };
    post(&acct, &chat, message)
}

/// Send a file: a JPEG or PNG as a photo, an MP4 as a video, the rest as a document.
#[tauri::command]
pub async fn wa_send_file(app: AppHandle, chat: String, path: String, caption: String, quote: Option<String>, mentions: Vec<(String, String)>) -> Result<Msg, String> {
    let (acct, chat) = shown(&app, &chat)?;
    let client = acct.client().map_err(|_| "files need a connection: try again once WhatsApp is back")?;
    let (caption, mentioned) = read::mention(caption, &mentions);
    let context = context(&acct, &chat, quote, mentioned)?.map(Box::new);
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
    post(&acct, &chat, message)
}

/// A message to do something with, as WhatsApp knows it.
struct Target {
    client: Arc<Client>,
    id: String,
    raw: Raw,
    peer: Jid,
    /// Who wrote it. The user's own is kept under their number, but a group may know them by LID.
    author: Jid,
}

impl Target {
    fn get(acct: &Acct, chat: &str, id: &str) -> Result<Self, String> {
        let client = connected(acct)?;
        let (raw, by_lid) = with(acct, |s| Ok((s.raw(chat, id)?, s.by_lid(chat)?)))?;
        let raw = raw.ok_or("that message is gone")?;
        let own = if raw.me && by_lid { client.lid().map(|l| l.to_string()) } else { None };
        let author = jid(&store::bare(&own.unwrap_or_else(|| raw.sender.clone())))?;
        Ok(Self { client, id: id.into(), peer: jid(&store::bare(&raw.peer))?, author, raw })
    }

    fn key(&self) -> wa::MessageKey {
        let mut key = wa::MessageKey::default();
        key.remote_jid = Some(self.peer.to_string());
        key.from_me = Some(self.raw.me);
        key.id = Some(self.id.clone());
        key.participant = store::is_group(&self.peer.to_string()).then(|| self.author.to_string());
        key
    }

    fn message(&self) -> Result<wa::Message, String> {
        wa::Message::decode_from_slice(&self.raw.raw).map_err(|e| e.to_string())
    }

    fn reference(&self) -> Result<MessageRef<'_>, String> {
        let id = MessageId::new(&self.id).map_err(|e| e.to_string())?;
        MessageRef::new(&self.peer, id, Some(&self.author), self.raw.me).map_err(|e| e.to_string())
    }
}

fn connected(acct: &Acct) -> Result<Arc<Client>, String> {
    acct.client().map_err(|_| "that needs a connection: try again once WhatsApp is back".into())
}

/// What WhatsApp says to something asked of it.
async fn said<T, E: std::fmt::Display>(f: impl Future<Output = Result<T, E>>) -> Result<T, String> {
    match tokio::time::timeout(Duration::from_secs(30), f).await {
        Ok(r) => r.map_err(|e| e.to_string()),
        Err(_) => Err("WhatsApp didn't answer".into()),
    }
}

/// Change the text of a message the user sent a moment ago.
#[tauri::command]
pub async fn wa_edit(app: AppHandle, chat: String, id: String, text: String, mentions: Vec<(String, String)>) -> Result<(), String> {
    let (acct, chat) = shown(&app, &chat)?;
    if text.trim().is_empty() {
        return Err("there is nothing to send".into());
    }
    let to = Target::get(&acct, &chat, &id)?;
    let old = with(&acct, |s| s.one(&chat, &id))?.ok_or("that message is gone")?;
    if !old.me || old.kind != "text" || old.status < SENT {
        return Err("only a text you sent can be edited".into());
    }
    if read::now() - old.at / 1000 > EDITABLE {
        return Err("WhatsApp only lets you edit a message for 15 minutes".into());
    }
    // The people it mentioned already are still in the text by name.
    let mut people = mentions;
    for j in read::mentioned(&to.message()?) {
        let at = format!("@{}", j.split(['@', ':']).next().unwrap_or_default());
        let (name, _) = with(&acct, |s| s.name_mentions(&at))?;
        people.push((name.trim_start_matches('@').to_string(), j));
    }
    let (text, mentioned) = read::mention(text, &people);
    let message = match context(&acct, &chat, None, mentioned)? {
        Some(c) => wa::Message::text_with_context(text.clone(), c),
        None => wa::Message::text(text.clone()),
    };
    said(to.client.edit_message_raw(to.peer.clone(), id.clone(), message, Default::default())).await?;
    with(&acct, |s| s.edit(&chat, &id, &text))?;
    changed(&acct, Some(&chat));
    Ok(())
}

/// Delete a message for everyone in the chat, or only for the user, on all their devices.
#[tauri::command]
pub async fn wa_delete(app: AppHandle, chat: String, id: String, everyone: bool) -> Result<(), String> {
    let (acct, chat) = shown(&app, &chat)?;
    let msg = with(&acct, |s| s.one(&chat, &id))?.ok_or("that message is gone")?;
    if msg.me && msg.status < SENT {
        // Not while it is going out: then it is a sent one.
        let _one = acct.on.outbox.lock().await;
        if with(&acct, |s| s.one(&chat, &id))?.is_some_and(|m| m.status >= SENT) {
            return Err("it was just sent: delete it again to take it back".into());
        }
        with(&acct, |s| s.forget(&chat, &id))?;
    } else if msg.kind == "call" {
        with(&acct, |s| s.forget(&chat, &id))?;
    } else {
        let to = Target::get(&acct, &chat, &id)?;
        if everyone {
            let how = if to.raw.me { RevokeType::Sender } else { RevokeType::Admin { original_sender: to.author.clone() } };
            said(to.client.revoke_message_raw(to.peer.clone(), id.clone(), how)).await?;
            with(&acct, |s| s.revoke(&chat, &id))?;
        } else {
            let actions = to.client.chat_actions();
            said(actions.delete_message_for_me(&to.reference()?, true, Some(msg.at / 1000))).await?;
            with(&acct, |s| s.forget(&chat, &id))?;
        }
    }
    changed(&acct, Some(&chat));
    Ok(())
}

/// Star a message, or take the star off, on all the user's devices.
#[tauri::command]
pub async fn wa_star(app: AppHandle, chat: String, id: String, on: bool) -> Result<(), String> {
    let (acct, chat) = shown(&app, &chat)?;
    let to = Target::get(&acct, &chat, &id)?;
    let (actions, which) = (to.client.chat_actions(), to.reference()?);
    if on { said(actions.star_message(&which)).await? } else { said(actions.unstar_message(&which)).await? }
    with(&acct, |s| s.star(&chat, &id, on))?;
    changed(&acct, Some(&chat));
    Ok(())
}

/// Pin a message in its chat for everyone, for 1, 7 or 30 days, or unpin it (0).
#[tauri::command]
pub async fn wa_pin(app: AppHandle, chat: String, id: String, days: u32) -> Result<(), String> {
    let (acct, chat) = shown(&app, &chat)?;
    let to = Target::get(&acct, &chat, &id)?;
    let long = match days {
        0 => None,
        1 => Some(PinDuration::Hours24),
        7 => Some(PinDuration::Days7),
        _ => Some(PinDuration::Days30),
    };
    match long {
        Some(d) => said(to.client.pin_message_raw(to.peer.clone(), to.key(), d)).await?,
        None => said(to.client.unpin_message_raw(to.peer.clone(), to.key())).await?,
    };
    with(&acct, |s| s.pin(&chat, &id, days > 0, read::now_ms(), i64::from(days) * 86_400))?;
    changed(&acct, Some(&chat));
    Ok(())
}

#[tauri::command(async)]
pub fn wa_pinned(app: AppHandle, chat: String) -> Result<Vec<Msg>, String> {
    let (acct, chat) = shown(&app, &chat)?;
    Ok(with(&acct, |s| s.pinned(&chat))?.into_iter().map(|m| acct.labelled(m)).collect())
}

/// Every account's starred messages, newest first, without the hidden ones.
#[tauri::command(async)]
pub fn wa_starred(app: AppHandle) -> Result<Vec<Msg>, String> {
    let ids: Vec<String> = book(&app, |b| Ok(b.accounts().iter().map(|a| a.id.clone()).collect()))?;
    let mut out = Vec::new();
    for id in &ids {
        let acct = Acct::get(&app, id)?;
        let list = with(&acct, |s| s.starred(300))?;
        if !book(&app, |b| Ok(b.hidden(id)))? {
            out.extend(list.into_iter().map(|m| Msg { thumb: None, ..acct.labelled(m) }));
        }
    }
    out.sort_by_key(|m| std::cmp::Reverse(m.at));
    Ok(out)
}

/// Ask a poll, or an event when `ask` has a start.
#[tauri::command(async)]
pub fn wa_ask(app: AppHandle, chat: String, name: String, ask: Ask) -> Result<Msg, String> {
    let (acct, chat) = shown(&app, &chat)?;
    post(&acct, &chat, read::question(&name, &ask)?)
}

/// Vote in a poll or answer an event: all that is chosen now, none to take it back.
#[tauri::command]
pub async fn wa_vote(app: AppHandle, chat: String, id: String, picks: Vec<String>) -> Result<(), String> {
    use whatsapp_rust::features::EventResponseType;
    let (acct, chat) = shown(&app, &chat)?;
    let to = Target::get(&acct, &chat, &id)?;
    let message = to.message()?;
    let secret = read::secret(&message).ok_or("this one came without its key: answer it on your phone")?;
    if message.get_base_message().event_message.is_set() {
        let answer = match picks.first().and_then(|p| store::ANSWERS.iter().position(|a| a == p)) {
            Some(0) => EventResponseType::Going,
            Some(1) => EventResponseType::Maybe,
            Some(_) => EventResponseType::NotGoing,
            None => return Err("choose an answer".into()),
        };
        said(to.client.events().respond_raw(to.peer.clone(), &id, &to.author, secret, answer, None)).await?;
    } else {
        said(to.client.polls().vote_raw(to.peer.clone(), &id, &to.author, secret, &picks)).await?;
    }
    with(&acct, |s| s.vote(&chat, &id, None, &picks, read::now_ms()))?;
    changed(&acct, Some(&chat));
    Ok(())
}

/// Send a voice note: `data` is Ogg Opus in base64, `wave` how loud it is along the way (0 to 100).
#[tauri::command]
pub async fn wa_send_voice(app: AppHandle, chat: String, data: String, secs: u32, wave: Vec<u8>, quote: Option<String>) -> Result<Msg, String> {
    let (acct, chat) = shown(&app, &chat)?;
    let client = connected(&acct)?;
    let context = context(&acct, &chat, quote, vec![])?.map(Box::new);
    let bytes = base64::engine::general_purpose::STANDARD.decode(data).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_FILE {
        return Err("that voice note is too long".into());
    }
    let up = client.upload(bytes, MediaType::Audio, Default::default()).await.map_err(|e| format!("couldn't upload the voice note: {e}"))?;
    let mut o = AudioOptions::default();
    (o.duration_seconds, o.ptt, o.waveform, o.context_info) = (Some(secs), Some(true), Some(wave), context);
    post(&acct, &chat, audio_message(up, o))
}

/// The user played someone's voice note.
#[tauri::command]
pub async fn wa_played(app: AppHandle, chat: String, id: String) -> Result<(), String> {
    let (acct, chat) = shown(&app, &chat)?;
    let to = Target::get(&acct, &chat, &id)?;
    let sender = store::is_group(&chat).then_some(&to.author);
    said(to.client.mark_as_played(&to.peer, sender, &[&id])).await
}

/// Change a chat on all the user's devices: `pin`, `archive` and `unread` (0 or 1), or `mute` (0 for
/// not, -1 for always, else until this Unix ms).
#[tauri::command]
pub async fn wa_chat_set(app: AppHandle, chat: String, what: String, value: i64) -> Result<(), String> {
    let label = chat.clone();
    let (acct, chat) = find(&app, &chat)?;
    let client = connected(&acct)?;
    let to = jid(&with(&acct, |s| s.address(&chat))?)?;
    let actions = client.chat_actions();
    let on = value != 0;
    // How much of the chat the user has seen of it here, so a newer message elsewhere wins.
    let newest = with(&acct, |s| Ok(match s.newest(&chat)? {
        Some((id, at)) => s.raw(&chat, &id)?.map(|raw| (id, at, raw)),
        None => None,
    }))?;
    let range = || -> Option<_> {
        let (id, at, raw) = newest.as_ref()?;
        let sender = jid(&store::bare(&raw.sender)).ok()?;
        let r = MessageRef::new(&to, MessageId::new(id).ok()?, Some(&sender), raw.me).ok()?;
        Some(whatsapp_rust::features::message_range(*at, None, [(r, *at)]))
    };
    match what.as_str() {
        "pin" => {
            if on { said(actions.pin_chat(&to)).await? } else { said(actions.unpin_chat(&to)).await? }
            with(&acct, |s| s.set(&chat, Setting::Pin, i64::from(on)))?;
        }
        "archive" => {
            if on {
                said(actions.archive_chat(&to, range())).await?;
                // An archived chat can't stay pinned.
                said(actions.unpin_chat(&to)).await?;
                with(&acct, |s| s.set(&chat, Setting::Pin, 0))?;
            } else {
                said(actions.unarchive_chat(&to, range())).await?;
            }
            with(&acct, |s| s.set(&chat, Setting::Archive, i64::from(on)))?;
        }
        "mute" => {
            match value {
                0 => said(actions.unmute_chat(&to)).await?,
                -1 => said(actions.mute_chat(&to)).await?,
                until => said(actions.mute_chat_until(&to, until)).await?,
            }
            with(&acct, |s| s.set(&chat, Setting::Mute, read::seconds(value)))?;
        }
        "unread" if on => {
            said(actions.mark_chat_as_read(&to, false, range())).await?;
            with(&acct, |s| s.mark_unread(&chat))?;
        }
        "unread" => return wa_read(app, label).await,
        _ => return Err("that can't be changed".into()),
    }
    changed(&acct, Some(&chat));
    Ok(())
}

/// Whether people see when the user is online and typing. Off, WhatsApp doesn't say it of them either.
#[tauri::command(async)]
pub fn wa_online(app: AppHandle, on: bool) -> Result<(), String> {
    book(&app, |b| b.set_online(on))?;
    told(&app);
    Ok(())
}

/// The chat the user is at, or none: its account shows as online, as WhatsApp Web does, and the
/// others don't. While it does, WhatsApp says when the person in it is online.
#[tauri::command]
pub async fn wa_present(app: AppHandle, chat: Option<String>) -> Result<(), String> {
    static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _one = ONE.lock().await;
    let at = match &chat {
        Some(c) if book(&app, |b| Ok(b.online()))? => shown(&app, c).ok(),
        _ => None,
    };
    let running: Vec<_> = held(&RUNNING).iter().map(|on| Acct { app: app.clone(), on: on.clone() }).collect();
    for acct in running {
        let Ok(client) = acct.client() else { continue };
        let chat = at.as_ref().filter(|(a, _)| a.on.id == acct.on.id).map(|(_, c)| c);
        let want = (chat.is_some(), chat.filter(|c| !store::is_group(c)).map(|c| with(&acct, |s| s.address(c))).transpose()?);
        let was = acct.live().present.clone();
        let presence = client.presence();
        if want.0 != was.0 {
            said(presence.set(if want.0 { PresenceStatus::Available } else { PresenceStatus::Unavailable })).await?;
        }
        if want.1 != was.1 {
            if let Some(old) = &was.1 {
                said(presence.unsubscribe(&jid(old)?)).await?;
            }
            if let Some(new) = &want.1 {
                said(presence.subscribe(jid(new)?)).await?;
            }
        }
        acct.live().present = want;
    }
    Ok(())
}

/// The user is typing in a chat, recording, or stopped (empty).
#[tauri::command]
pub async fn wa_typing(app: AppHandle, chat: String, doing: String) -> Result<(), String> {
    let (acct, chat) = shown(&app, &chat)?;
    if !book(&app, |b| Ok(b.online()))? {
        return Ok(());
    }
    let to = jid(&with(&acct, |s| s.address(&chat))?)?;
    let state = match doing.as_str() {
        "typing" => ChatActivity::Typing,
        "recording" => ChatActivity::RecordingAudio,
        _ => ChatActivity::Idle,
    };
    said(acct.client()?.chatstate().send(&to, state)).await
}

/// React to a message, or take the reaction back with an empty `emoji`.
#[tauri::command]
pub async fn wa_react(app: AppHandle, chat: String, id: String, emoji: String) -> Result<(), String> {
    let (acct, chat) = shown(&app, &chat)?;
    let to = Target::get(&acct, &chat, &id)?;
    said(to.client.send_reaction_raw(to.peer.clone(), to.key(), &emoji)).await?;
    with(&acct, |s| s.react(&chat, &id, None, &emoji, read::now_ms()))?;
    changed(&acct, Some(&chat));
    Ok(())
}

/// Where the message that `id` answers is: its chat and id. None when it isn't kept here.
#[tauri::command(async)]
pub fn wa_answered(app: AppHandle, chat: String, id: String) -> Result<Option<(String, String)>, String> {
    let (acct, chat) = shown(&app, &chat)?;
    let raw = with(&acct, |s| s.raw(&chat, &id))?.ok_or("that message is gone")?.raw;
    let message = wa::Message::decode_from_slice(&raw).map_err(|e| e.to_string())?;
    let Some((other, id)) = read::answers(&message) else { return Ok(None) };
    let there = with(&acct, |s| s.canon(other.as_deref().unwrap_or(&chat)))?;
    Ok(with(&acct, |s| s.one(&there, &id))?.map(|_| (acct.label(&there), id)))
}

/// The people in a group, with their tags, which are kept for its messages.
#[tauri::command]
pub async fn wa_members(app: AppHandle, chat: String) -> Result<Vec<Member>, String> {
    let (acct, chat) = shown(&app, &chat)?;
    let group = acct.client()?.groups().fetch_metadata(&jid(&chat)?).await.map_err(|e| e.to_string())?;
    let members = with(&acct, |s| {
        s.batch(|s| {
            let mut out = Vec::with_capacity(group.participants.len());
            for p in &group.participants {
                let at = p.jid.to_string();
                for other in [&p.phone_number, &p.lid].into_iter().flatten().map(|j| j.to_string()) {
                    s.learn(&at, &other)?;
                    s.learn(&other, &at)?;
                }
                let tag = p.details.as_ref().and_then(|d| d.participant_label.as_ref().map(|l| (l.to_string(), d.participant_label_mtime)));
                match tag {
                    Some((l, when)) => s.set_tag(&chat, &at, &l, when.map_or_else(read::now, |t| read::seconds(t as i64)))?,
                    None => s.set_tag(&chat, &at, "", 0)?,
                }
                out.push(s.member(&chat, &at, p.is_admin())?);
            }
            Ok(out)
        })
    })?;
    changed(&acct, Some(&chat));
    Ok(members.into_iter().map(|m| Member { id: acct.label(&m.id), ..m }).collect())
}

/// Try a message that failed again.
#[tauri::command(async)]
pub fn wa_resend(app: AppHandle, chat: String, id: String) -> Result<(), String> {
    let (acct, chat) = shown(&app, &chat)?;
    with(&acct, |s| s.retry(&chat, &id))?;
    changed(&acct, Some(&chat));
    tauri::async_runtime::spawn(flush(acct));
    Ok(())
}

/// The user has the chat in front of them: clear its count and send read receipts.
#[tauri::command]
pub async fn wa_read(app: AppHandle, chat: String) -> Result<(), String> {
    // Without a connection the receipts couldn't go, so it stays unread until it is back.
    let (acct, chat) = shown(&app, &chat)?;
    let client = acct.client()?;
    let (marked, unread) = with(&acct, |s| Ok((s.marked_unread(&chat)?, s.read(&chat)?)))?;
    changed(&acct, Some(&chat));
    if marked {
        let to = jid(&with(&acct, |s| s.address(&chat))?)?;
        return said(client.chat_actions().mark_chat_as_read(&to, true, None)).await;
    }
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
    let (acct, chat) = shown(app, chat)?;
    let raw = with(&acct, |s| s.raw(&chat, id))?.ok_or("that message is gone")?.raw;
    let message = wa::Message::decode_from_slice(&raw).map_err(|e| e.to_string())?;
    let file = read::file(&message).ok_or("that message has no file")?;
    let client = acct.client()?;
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
    let (acct, jid) = find(&app, &jid)?;
    let kept = with(&acct, |s| s.picture(&jid))?;
    if let Some((data, true)) = kept {
        return Ok(data.map(show));
    }
    let old = kept.and_then(|(data, _)| data);
    let _turn = ASKING.acquire().await.map_err(|e| e.to_string())?;
    match ask_picture(&acct, &jid).await {
        Ok(new) => {
            with(&acct, |s| s.set_picture(&jid, new.as_deref()))?;
            Ok(new.map(show))
        }
        Err(e) => old.map(|b| Some(show(b))).ok_or(e),
    }
}

async fn ask_picture(acct: &Acct, id: &str) -> Result<Option<Vec<u8>>, String> {
    let (client, of) = (acct.client()?, jid(id)?);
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
    let clients: Vec<_> = held(&RUNNING)
        .iter()
        .filter_map(|r| {
            let mut l = held(&r.live);
            l.run += 1;
            l.client.take()
        })
        .collect();
    if clients.is_empty() {
        return;
    }
    tauri::async_runtime::block_on(async {
        // Together, so a second account doesn't make quitting slower.
        let all: Vec<_> = clients.into_iter().map(|c| tauri::async_runtime::spawn(async move { drop(tokio::time::timeout(Duration::from_secs(3), c.shutdown()).await) })).collect();
        for one in all {
            let _ = one.await;
        }
    });
}
