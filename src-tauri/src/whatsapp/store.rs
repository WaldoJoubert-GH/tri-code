//! What the WhatsApp Window shows: chats, messages and names, in `whatsapp/chats.db`. The client
//! library keeps only its keys and session (`session.db`), so history has to be kept here.
//!
//! WhatsApp knows a person by two addresses, a phone number (`…@s.whatsapp.net`) and a LID
//! (`…@lid`), and a chat can arrive under either. Everything here is filed under the phone number
//! once it is known (`learn`), so one person is one chat.

use std::path::Path;

use base64::Engine;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

/// Where a sent message has got to. Kept in order, so a status only ever moves up.
pub const FAILED: i64 = 0;
pub const WAITING: i64 = 1;
pub const SENT: i64 = 2;
pub const DELIVERED: i64 = 3;
pub const READ: i64 = 4;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Chat {
    pub id: String,
    pub name: String,
    pub group: bool,
    /// People in a group, when known.
    pub members: Option<i64>,
    pub unread: i64,
    pub muted: bool,
    pub archived: bool,
    pub pinned: bool,
    /// The last message, for the list.
    pub last: Option<Msg>,
}

/// One emoji under a message, and who chose it.
#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Reaction {
    pub emoji: String,
    /// Names; the user's own is "You".
    pub who: Vec<String>,
    pub me: bool,
}

/// What a poll or an event asks. An event's options are the answers in `ANSWERS`.
#[derive(Serialize, Deserialize, Debug, Clone, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    pub options: Vec<String>,
    /// More than one may be chosen.
    pub many: bool,
    /// When an event starts, and when either ends. Unix ms.
    pub start: Option<i64>,
    pub end: Option<i64>,
    pub place: Option<String>,
    pub about: Option<String>,
    pub link: Option<String>,
    pub canceled: bool,
}

/// The answers to an event: going, maybe, not going.
pub const ANSWERS: [&str; 3] = ["Going", "Maybe", "Not going"];

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Choice {
    pub name: String,
    pub who: Vec<String>,
    pub me: bool,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Asked {
    #[serde(flatten)]
    pub ask: Ask,
    pub choices: Vec<Choice>,
}

/// Someone in a group, to mention.
#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Member {
    pub id: String,
    /// The address the group knows them by, which a mention has to use.
    pub jid: String,
    pub name: String,
    pub tag: Option<String>,
    pub admin: bool,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Quote {
    pub who: String,
    pub text: String,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Msg {
    pub id: String,
    pub chat: String,
    /// Its place in the store; with `at`, where the page before it starts.
    pub seq: i64,
    pub me: bool,
    pub who: String,
    /// Who wrote it, for their picture; empty for the user's own.
    pub from: String,
    /// Unix ms.
    pub at: i64,
    /// text, image, video, voice, audio, file, sticker, poll, event, call (a missed one), other or deleted; hidden for one that needs the PIN.
    pub kind: String,
    pub text: String,
    pub file: Option<String>,
    pub size: Option<i64>,
    pub secs: Option<i64>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    /// The small picture WhatsApp sends along, as a data: URL.
    pub thumb: Option<String>,
    pub quote: Option<Quote>,
    pub status: i64,
    pub edited: bool,
    /// The writer's tag in the group ("Treasurer").
    pub tag: Option<String>,
    /// The people `text` mentions, as it names them after an @.
    pub mentions: Vec<String>,
    pub reactions: Vec<Reaction>,
    pub starred: bool,
    /// Pinned in the chat, for everyone.
    pub pinned: bool,
    /// A poll's or an event's question, and who chose what.
    pub ask: Option<Asked>,
}

impl Msg {
    /// All of it that may be said while the account's messages are hidden: who, and when.
    pub fn hidden(self) -> Self {
        Msg { kind: "hidden".into(), text: String::new(), file: None, size: None, secs: None, width: None, height: None, thumb: None, quote: None, edited: false, tag: None, mentions: vec![], reactions: vec![], starred: false, pinned: false, ask: None, ..self }
    }
}

/// A message to keep. `raw` is the message as WhatsApp encodes it: quoting it and fetching its
/// file need more than the window shows.
#[derive(Default, Debug, Clone)]
pub struct New {
    pub id: String,
    pub me: bool,
    /// Who wrote it, as it arrived: receipts and quotes have to say it the same way.
    pub sender: String,
    /// The chat's address as it arrived.
    pub peer: String,
    pub push_name: String,
    /// Unix seconds.
    pub at: i64,
    pub kind: &'static str,
    pub text: String,
    pub file: Option<String>,
    pub size: Option<i64>,
    pub secs: Option<i64>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub thumb: Option<Vec<u8>>,
    pub quote: Option<(String, String)>,
    pub ask: Option<Ask>,
    pub status: i64,
    /// Seconds until it disappears, in a chat with disappearing messages.
    pub expiry: Option<u32>,
    pub raw: Vec<u8>,
}

/// What history says about a chat.
#[derive(Default, Debug, Clone)]
pub struct Meta {
    pub name: Option<String>,
    pub unread: i64,
    pub muted_until: i64,
    pub archived: bool,
    pub pinned: bool,
    /// Locked behind a code on the phone: never listed here.
    pub locked: bool,
    pub expiry: u32,
    pub at: i64,
}

/// What the user set for a chat, on any of their devices. WhatsApp sends these apart from the
/// history, before or after it and even for chats with no messages, so they are kept apart too, and
/// beat what the history says (the view `listed`).
#[derive(Clone, Copy)]
pub enum Setting {
    /// Unix seconds, -1 for good, 0 for not muted.
    Mute,
    Archive,
    Pin,
    Lock,
}

/// How a name was learned: a contact's name beats the one people give themselves.
#[derive(Clone, Copy)]
pub enum Named {
    Push = 1,
    Contact = 2,
}

pub struct Raw {
    pub peer: String,
    pub sender: String,
    pub me: bool,
    pub raw: Vec<u8>,
}

/// An unread message to send a receipt for.
#[derive(Debug, PartialEq)]
pub struct Unread {
    pub peer: String,
    pub sender: String,
    pub id: String,
}

pub struct Store {
    db: Connection,
}

type Res<T> = rusqlite::Result<T>;

const SCHEMA: &str = "
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
CREATE TABLE IF NOT EXISTS chats (
  jid TEXT PRIMARY KEY, name TEXT, members INTEGER, at INTEGER NOT NULL DEFAULT 0,
  unread INTEGER NOT NULL DEFAULT 0, muted_until INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0, pinned INTEGER NOT NULL DEFAULT 0,
  locked INTEGER NOT NULL DEFAULT 0, expiry INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS msgs (
  seq INTEGER PRIMARY KEY, chat TEXT NOT NULL, id TEXT NOT NULL, me INTEGER NOT NULL,
  sender TEXT NOT NULL, peer TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
  file TEXT, size INTEGER, secs INTEGER, width INTEGER, height INTEGER, thumb BLOB,
  quote_who TEXT, quote_text TEXT, status INTEGER NOT NULL, edited INTEGER NOT NULL DEFAULT 0,
  expires INTEGER NOT NULL DEFAULT 0, raw BLOB NOT NULL,
  UNIQUE (chat, id)
);
CREATE INDEX IF NOT EXISTS msgs_at ON msgs (chat, at, seq);
CREATE TABLE IF NOT EXISTS names (jid TEXT PRIMARY KEY, name TEXT NOT NULL, rank INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pictures (jid TEXT PRIMARY KEY, at INTEGER NOT NULL, data BLOB);
CREATE TABLE IF NOT EXISTS lids (lid TEXT PRIMARY KEY, pn TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS reactions (
  chat TEXT NOT NULL, msg TEXT NOT NULL, who TEXT NOT NULL, emoji TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (chat, msg, who)
);
CREATE TABLE IF NOT EXISTS stars (chat TEXT NOT NULL, msg TEXT NOT NULL, PRIMARY KEY (chat, msg));
CREATE TABLE IF NOT EXISTS pins (
  chat TEXT NOT NULL, msg TEXT NOT NULL, on_ INTEGER NOT NULL, at INTEGER NOT NULL, until INTEGER NOT NULL, PRIMARY KEY (chat, msg)
);
CREATE TABLE IF NOT EXISTS asks (chat TEXT NOT NULL, msg TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (chat, msg));
CREATE TABLE IF NOT EXISTS votes (
  chat TEXT NOT NULL, msg TEXT NOT NULL, who TEXT NOT NULL, picks TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (chat, msg, who)
);
CREATE TABLE IF NOT EXISTS tags (chat TEXT NOT NULL, jid TEXT NOT NULL, tag TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (chat, jid));
CREATE TABLE IF NOT EXISTS settings (jid TEXT NOT NULL, key TEXT NOT NULL, value INTEGER NOT NULL, PRIMARY KEY (jid, key));
CREATE VIEW IF NOT EXISTS listed AS SELECT jid, name, members, at, unread,
  coalesce((SELECT value FROM settings s WHERE s.jid = c.jid AND key = 'mute'), muted_until) AS muted_until,
  coalesce((SELECT value FROM settings s WHERE s.jid = c.jid AND key = 'archive'), archived) AS archived,
  coalesce((SELECT value FROM settings s WHERE s.jid = c.jid AND key = 'pin'), pinned) AS pinned,
  coalesce((SELECT value FROM settings s WHERE s.jid = c.jid AND key = 'lock'), locked) AS locked
  FROM chats c;
";

/// The tables with something about a message, by its `chat` and `msg`.
const ABOUT: [&str; 5] = ["reactions", "stars", "pins", "asks", "votes"];

pub fn is_group(jid: &str) -> bool {
    jid.ends_with("@g.us")
}

/// An address without its device: `123:4@lid` is `123@lid`.
pub fn bare(jid: &str) -> String {
    match jid.split_once('@') {
        Some((user, server)) => format!("{}@{server}", user.split([':', '.']).next().unwrap_or(user)),
        None => jid.to_string(),
    }
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

const MSG: &str = "seq, chat, id, me, sender, at, kind, text, file, size, secs, width, height, thumb, quote_who, quote_text, status, edited";

impl Store {
    pub fn open(path: &Path) -> Res<Self> {
        Self::with(Connection::open(path)?)
    }

    fn with(db: Connection) -> Res<Self> {
        db.execute_batch(SCHEMA)?;
        Ok(Self { db })
    }

    /// Run `f` as one transaction: history arrives thousands of messages at a time.
    pub fn batch<T>(&mut self, f: impl FnOnce(&Store) -> Res<T>) -> Res<T> {
        self.db.execute_batch("BEGIN")?;
        match f(self) {
            Ok(v) => {
                self.db.execute_batch("COMMIT")?;
                Ok(v)
            }
            Err(e) => {
                let _ = self.db.execute_batch("ROLLBACK");
                Err(e)
            }
        }
    }

    // ── addresses and names ─────────────────────────────────────────

    /// The address a person or chat is filed under.
    pub fn canon(&self, jid: &str) -> Res<String> {
        let jid = bare(jid);
        if !jid.ends_with("@lid") {
            return Ok(jid);
        }
        let pn = self.db.query_row("SELECT pn FROM lids WHERE lid = ?1", [&jid], |r| r.get(0)).optional()?;
        Ok(pn.unwrap_or(jid))
    }

    /// `lid` and `pn` are one person: remember it, and join what was kept under both.
    pub fn learn(&self, lid: &str, pn: &str) -> Res<()> {
        let (lid, pn) = (bare(lid), bare(pn));
        if !lid.ends_with("@lid") || !pn.ends_with("@s.whatsapp.net") {
            return Ok(());
        }
        if self.db.execute("INSERT INTO lids VALUES (?1, ?2) ON CONFLICT DO UPDATE SET pn = ?2 WHERE pn <> ?2", [&lid, &pn])? == 0 {
            return Ok(());
        }
        self.db.execute("UPDATE OR IGNORE msgs SET chat = ?2 WHERE chat = ?1", [&lid, &pn])?;
        self.db.execute("DELETE FROM msgs WHERE chat = ?1", [&lid])?;
        self.db.execute(
            "INSERT INTO chats SELECT ?2, name, members, at, unread, muted_until, archived, pinned, locked, expiry FROM chats WHERE jid = ?1
             ON CONFLICT DO UPDATE SET at = max(at, excluded.at), unread = max(unread, 0) + max(excluded.unread, 0), locked = max(locked, excluded.locked)",
            [&lid, &pn],
        )?;
        self.db.execute("DELETE FROM chats WHERE jid = ?1", [&lid])?;
        self.db.execute(
            "INSERT INTO names SELECT ?2, name, rank FROM names WHERE jid = ?1
             ON CONFLICT DO UPDATE SET name = excluded.name, rank = excluded.rank WHERE excluded.rank > rank",
            [&lid, &pn],
        )?;
        self.db.execute("DELETE FROM names WHERE jid = ?1", [&lid])?;
        for (table, column) in ABOUT.map(|t| (t, "chat")).into_iter().chain([("reactions", "who"), ("votes", "who"), ("tags", "jid")]) {
            self.db.execute(&format!("UPDATE OR IGNORE {table} SET {column} = ?2 WHERE {column} = ?1"), [&lid, &pn])?;
            self.db.execute(&format!("DELETE FROM {table} WHERE {column} = ?1"), [&lid])?;
        }
        self.db.execute("UPDATE OR IGNORE settings SET jid = ?2 WHERE jid = ?1", [&lid, &pn])?;
        self.db.execute("DELETE FROM settings WHERE jid = ?1", [&lid])?;
        Ok(())
    }

    pub fn name(&self, jid: &str, name: &str, how: Named) -> Res<()> {
        let name = name.trim();
        if name.is_empty() {
            return Ok(());
        }
        self.db.execute(
            "INSERT INTO names VALUES (?1, ?2, ?3) ON CONFLICT DO UPDATE SET name = ?2, rank = ?3 WHERE ?3 >= rank",
            params![self.canon(jid)?, name, how as i64],
        )?;
        Ok(())
    }

    pub fn group(&self, jid: &str, subject: Option<&str>, members: Option<i64>) -> Res<()> {
        self.db.execute(
            "INSERT INTO chats (jid, name, members) VALUES (?1, ?2, ?3)
             ON CONFLICT DO UPDATE SET name = coalesce(?2, name), members = coalesce(?3, members)",
            params![bare(jid), subject, members],
        )?;
        Ok(())
    }

    /// Every address a person is known by, this one first.
    pub fn aliases(&self, jid: &str) -> Res<Vec<String>> {
        let mut out = vec![bare(jid)];
        let mut stmt = self.db.prepare_cached("SELECT lid, pn FROM lids WHERE lid = ?1 OR pn = ?1")?;
        for pair in stmt.query_map([bare(jid)], |r| Ok([r.get::<_, String>(0)?, r.get(1)?]))? {
            out.extend(pair?.into_iter().filter(|j| *j != out[0]).collect::<Vec<_>>());
        }
        Ok(out)
    }

    /// A person's name, else their number.
    pub fn person(&self, jid: &str) -> Res<String> {
        let jid = self.canon(jid)?;
        let name = self.db.query_row("SELECT name FROM names WHERE jid = ?1", [&jid], |r| r.get(0)).optional()?;
        Ok(name.unwrap_or_else(|| match jid.split_once('@') {
            Some((n, "s.whatsapp.net")) => format!("+{n}"),
            _ => "Unknown".into(),
        }))
    }

    /// This account's own number, kept for what is read before it connects.
    pub fn set_own(&self, pn: &str) -> Res<()> {
        self.db.execute("INSERT OR REPLACE INTO names VALUES ('own', ?1, 0)", [bare(pn)])?;
        Ok(())
    }

    fn is_own(&self, jid: &str) -> Res<bool> {
        let own: Option<String> = self.db.prepare_cached("SELECT name FROM names WHERE jid = 'own'")?.query_row([], |r| r.get(0)).optional()?;
        Ok(own.as_deref() == Some(jid))
    }

    /// Who a mention's number is, when they are known.
    fn mentioned(&self, digits: &str) -> Res<Option<String>> {
        for server in ["s.whatsapp.net", "lid"] {
            let jid = self.canon(&format!("{digits}@{server}"))?;
            if self.is_own(&jid)? {
                return Ok(Some("You".into()));
            }
            let name: Option<String> = self.db.prepare_cached("SELECT name FROM names WHERE jid = ?1")?.query_row([&jid], |r| r.get(0)).optional()?;
            if name.is_some() {
                return Ok(name);
            }
            // Their number says more than the LID does.
            if server == "lid" && !jid.ends_with("@lid") {
                return Ok(Some(self.person(&jid)?));
            }
        }
        Ok(None)
    }

    /// WhatsApp writes a mention as @ and the person's number: put their name there. The names used
    /// come along, for the window to mark.
    pub fn name_mentions(&self, text: &str) -> Res<(String, Vec<String>)> {
        let (mut out, mut names) = (String::with_capacity(text.len()), Vec::new());
        let mut rest = text;
        while let Some(i) = rest.find('@') {
            out.push_str(&rest[..=i]);
            let after = &rest[i + 1..];
            let n = after.bytes().take_while(u8::is_ascii_digit).count();
            rest = after;
            // Not the @ of an e-mail address.
            let starts = !out[..out.len() - 1].ends_with(char::is_alphanumeric);
            if (5..=20).contains(&n) && starts && let Some(name) = self.mentioned(&after[..n])? {
                out.push_str(&name);
                if !names.contains(&name) {
                    names.push(name);
                }
                rest = &after[n..];
            }
        }
        out.push_str(rest);
        Ok((out, names))
    }

    /// What a chat is called, for an alert.
    pub fn title(&self, chat: &str) -> Res<String> {
        if is_group(chat) {
            let name: Option<String> = self.db.query_row("SELECT name FROM chats WHERE jid = ?1", [chat], |r| r.get(0)).optional()?.flatten();
            return Ok(name.unwrap_or_else(|| "Group".into()));
        }
        self.person(chat)
    }

    // ── writing ─────────────────────────────────────────────────────

    /// A chat as history gives it. One already here keeps its unread count, which is newer.
    pub fn chat(&self, jid: &str, m: &Meta) -> Res<()> {
        self.db.execute(
            "INSERT INTO chats (jid, name, at, unread, muted_until, archived, pinned, locked, expiry) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT DO UPDATE SET name = coalesce(?2, name), at = max(at, ?3), muted_until = ?5, archived = ?6, pinned = ?7, locked = ?8, expiry = ?9",
            params![self.canon(jid)?, m.name, m.at, m.unread, m.muted_until, m.archived, m.pinned, m.locked, m.expiry],
        )?;
        Ok(())
    }

    /// Keep a message. `live` ones count as unread. False when it was already here.
    pub fn add(&self, chat: &str, m: &New, live: bool) -> Res<bool> {
        let chat = self.canon(chat)?;
        if !m.me && !m.push_name.is_empty() {
            self.name(&m.sender, &m.push_name, Named::Push)?;
        }
        let expires = m.expiry.filter(|s| *s > 0).map_or(0, |s| m.at + i64::from(s));
        let quote = m.quote.as_ref();
        let ask = m.ask.as_ref().map(|a| serde_json::to_string(a).unwrap_or_default());
        let added = self.db.execute(
            "INSERT OR IGNORE INTO msgs (chat, id, me, sender, peer, at, kind, text, file, size, secs, width, height, thumb, quote_who, quote_text, status, expires, raw)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)",
            params![
                chat, m.id, m.me, m.sender, m.peer, m.at, m.kind, m.text, m.file, m.size, m.secs, m.width, m.height, m.thumb,
                quote.map(|q| &q.0), quote.map(|q| &q.1), m.status, expires, m.raw
            ],
        )? > 0;
        if added {
            if let Some(ask) = ask {
                self.db.execute("INSERT OR REPLACE INTO asks VALUES (?1, ?2, ?3)", params![chat, m.id, ask])?;
            }
            // Answering, here or on the phone, means the chat was read.
            self.db.execute(
                "INSERT INTO chats (jid, at, unread) VALUES (?1, ?2, ?3)
                 ON CONFLICT DO UPDATE SET at = max(at, ?2), unread = CASE WHEN ?4 THEN 0 WHEN ?3 = 0 THEN unread ELSE max(unread, 0) + ?3 END",
                params![chat, m.at, i64::from(live && !m.me), live && m.me],
            )?;
            if live && !m.me && self.account("unarchive")? == Some(1) {
                self.set(&chat, Setting::Archive, 0)?;
            }
            if live && let Some(s) = m.expiry {
                self.db.execute("UPDATE chats SET expiry = ?2 WHERE jid = ?1", params![chat, s])?;
            }
        }
        Ok(added)
    }

    /// Someone edited a message of theirs.
    pub fn edit(&self, chat: &str, id: &str, text: &str) -> Res<()> {
        self.db.execute("UPDATE msgs SET text = ?3, edited = 1 WHERE chat = ?1 AND id = ?2 AND kind <> 'deleted'", params![self.canon(chat)?, id, text])?;
        Ok(())
    }

    /// Someone reacted to a message (`who` is None for the user), or took it back with an empty
    /// `emoji`. That is kept too, so an older one arriving late doesn't bring it back. `at` is in ms.
    pub fn react(&self, chat: &str, id: &str, who: Option<&str>, emoji: &str, at: i64) -> Res<()> {
        let who = match who {
            Some(w) => self.canon(w)?,
            None => String::new(),
        };
        self.db.execute(
            "INSERT INTO reactions VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT DO UPDATE SET emoji = ?4, at = ?5 WHERE ?5 >= at",
            params![self.canon(chat)?, id, who, emoji, at],
        )?;
        Ok(())
    }

    pub fn star(&self, chat: &str, id: &str, on: bool) -> Res<()> {
        let sql = if on { "INSERT OR IGNORE INTO stars VALUES (?1, ?2)" } else { "DELETE FROM stars WHERE chat = ?1 AND msg = ?2" };
        self.db.execute(sql, params![self.canon(chat)?, id])?;
        Ok(())
    }

    /// A message was pinned in its chat for `secs` (0: until it is unpinned), or unpinned. `at` is in ms.
    pub fn pin(&self, chat: &str, id: &str, on: bool, at: i64, secs: i64) -> Res<()> {
        let until = if secs > 0 { at / 1000 + secs } else { 0 };
        self.db.execute(
            "INSERT INTO pins VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT DO UPDATE SET on_ = ?3, at = ?4, until = ?5 WHERE ?4 >= at",
            params![self.canon(chat)?, id, on, at, until],
        )?;
        Ok(())
    }

    /// What someone chose in a poll or answered to an event (`who` is None for the user). `at` is in ms.
    pub fn vote(&self, chat: &str, id: &str, who: Option<&str>, picks: &[String], at: i64) -> Res<()> {
        let who = match who {
            Some(w) => self.canon(w)?,
            None => String::new(),
        };
        self.db.execute(
            "INSERT INTO votes VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT DO UPDATE SET picks = ?4, at = ?5 WHERE ?5 >= at",
            params![self.canon(chat)?, id, who, serde_json::to_string(picks).unwrap_or_default(), at],
        )?;
        Ok(())
    }

    /// What a poll or an event asks.
    pub fn ask(&self, chat: &str, id: &str) -> Res<Option<Ask>> {
        let data: Option<String> = self.db.prepare_cached("SELECT data FROM asks WHERE chat = ?1 AND msg = ?2")?.query_row(params![self.canon(chat)?, id], |r| r.get(0)).optional()?;
        Ok(data.and_then(|d| serde_json::from_str(&d).ok()))
    }

    fn asked(&self, chat: &str, id: &str) -> Res<Option<Asked>> {
        let Some(ask) = self.ask(chat, id)? else { return Ok(None) };
        let mut choices: Vec<Choice> = ask.options.iter().map(|o| Choice { name: o.clone(), who: vec![], me: false }).collect();
        let mut stmt = self.db.prepare_cached("SELECT who, picks FROM votes WHERE chat = ?1 AND msg = ?2 ORDER BY at")?;
        let mut rows = stmt.query([chat, id])?;
        while let Some(r) = rows.next()? {
            let (who, picks): (String, String) = (r.get(0)?, r.get(1)?);
            let picks: Vec<String> = serde_json::from_str(&picks).unwrap_or_default();
            let name = if who.is_empty() { "You".into() } else { self.person(&who)? };
            for c in choices.iter_mut().filter(|c| picks.contains(&c.name)) {
                c.who.push(name.clone());
                c.me |= who.is_empty();
            }
        }
        Ok(Some(Asked { ask, choices }))
    }

    /// Polls and events kept by a version that only showed their names: chat, id and the message.
    pub fn old_asks(&self) -> Res<Vec<(String, String, Vec<u8>)>> {
        if self.account("asks")? == Some(1) {
            return Ok(vec![]);
        }
        self.db
            .prepare("SELECT chat, id, raw FROM msgs WHERE kind = 'other' AND (text LIKE 'Poll: %' OR text LIKE 'Event. %')")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect()
    }
    pub fn set_ask(&self, chat: &str, id: &str, new: &New) -> Res<()> {
        let Some(ask) = &new.ask else { return Ok(()) };
        self.db.execute("UPDATE msgs SET kind = ?3, text = ?4 WHERE chat = ?1 AND id = ?2", params![chat, id, new.kind, new.text])?;
        self.db.execute("INSERT OR REPLACE INTO asks VALUES (?1, ?2, ?3)", params![chat, id, serde_json::to_string(ask).unwrap_or_default()])?;
        Ok(())
    }
    pub fn got_asks(&self) -> Res<()> {
        self.put("", "asks", 1)
    }

    /// The user deleted a message for themselves.
    pub fn forget(&self, chat: &str, id: &str) -> Res<()> {
        let chat = self.canon(chat)?;
        self.forget_about(&chat, id)?;
        self.db.execute("DELETE FROM msgs WHERE chat = ?1 AND id = ?2", params![chat, id])?;
        Ok(())
    }

    fn forget_about(&self, chat: &str, id: &str) -> Res<()> {
        for table in ABOUT {
            self.db.execute(&format!("DELETE FROM {table} WHERE chat = ?1 AND msg = ?2"), [chat, id])?;
        }
        Ok(())
    }

    /// A member's tag in a group, empty for none. `at` is in seconds.
    pub fn set_tag(&self, chat: &str, jid: &str, tag: &str, at: i64) -> Res<()> {
        self.db.execute(
            "INSERT INTO tags VALUES (?1, ?2, ?3, ?4) ON CONFLICT DO UPDATE SET tag = ?3, at = ?4 WHERE ?4 >= at",
            params![bare(chat), self.canon(jid)?, tag.trim(), at],
        )?;
        Ok(())
    }

    /// Someone in a group as the window shows them. `jid` is as the group has it.
    pub fn member(&self, chat: &str, jid: &str, admin: bool) -> Res<Member> {
        let id = self.canon(jid)?;
        Ok(Member { name: self.person(&id)?, tag: self.tag(chat, &id)?, jid: bare(jid), admin, id })
    }

    fn tag(&self, chat: &str, jid: &str) -> Res<Option<String>> {
        self.db.prepare_cached("SELECT tag FROM tags WHERE chat = ?1 AND jid = ?2 AND tag <> ''")?.query_row([chat, jid], |r| r.get(0)).optional()
    }

    fn reactions(&self, chat: &str, id: &str) -> Res<Vec<Reaction>> {
        let mut stmt = self.db.prepare_cached("SELECT who, emoji FROM reactions WHERE chat = ?1 AND msg = ?2 AND emoji <> '' ORDER BY at")?;
        let mut rows = stmt.query([chat, id])?;
        let mut out: Vec<Reaction> = Vec::new();
        while let Some(r) = rows.next()? {
            let (who, emoji): (String, String) = (r.get(0)?, r.get(1)?);
            let me = who.is_empty();
            let name = if me { "You".into() } else { self.person(&who)? };
            match out.iter_mut().find(|x| x.emoji == emoji) {
                Some(x) => {
                    x.who.push(name);
                    x.me |= me;
                }
                None => out.push(Reaction { emoji, who: vec![name], me }),
            }
        }
        Ok(out)
    }

    /// Whether a group knows its people by LID rather than by number.
    pub fn by_lid(&self, chat: &str) -> Res<bool> {
        self.db.query_row("SELECT EXISTS (SELECT 1 FROM msgs WHERE chat = ?1 AND NOT me AND sender LIKE '%@lid')", [bare(chat)], |r| r.get(0))
    }

    /// Someone deleted a message for everyone: nothing of it is kept.
    pub fn revoke(&self, chat: &str, id: &str) -> Res<()> {
        self.forget_about(&self.canon(chat)?, id)?;
        self.db.execute(
            "UPDATE msgs SET kind = 'deleted', text = '', file = NULL, size = NULL, secs = NULL, thumb = NULL, quote_who = NULL, quote_text = NULL, raw = x''
             WHERE chat = ?1 AND id = ?2",
            params![self.canon(chat)?, id],
        )?;
        Ok(())
    }

    /// A sent message got further. In a group one person's receipt isn't everyone's, so it stops
    /// at delivered.
    pub fn status(&self, chat: &str, ids: &[String], status: i64) -> Res<()> {
        let chat = self.canon(chat)?;
        let status = if is_group(&chat) { status.min(DELIVERED) } else { status };
        for id in ids {
            self.db.execute("UPDATE msgs SET status = ?3 WHERE chat = ?1 AND id = ?2 AND me AND status < ?3", params![chat, id, status])?;
        }
        Ok(())
    }

    pub fn failed(&self, chat: &str, id: &str) -> Res<()> {
        self.db.execute("UPDATE msgs SET status = ?3 WHERE chat = ?1 AND id = ?2 AND status = ?4", params![self.canon(chat)?, id, FAILED, WAITING])?;
        Ok(())
    }

    /// A failed message is to be tried again.
    pub fn retry(&self, chat: &str, id: &str) -> Res<()> {
        self.db.execute("UPDATE msgs SET status = ?3 WHERE chat = ?1 AND id = ?2 AND status = ?4", params![self.canon(chat)?, id, WAITING, FAILED])?;
        Ok(())
    }

    pub fn set(&self, jid: &str, what: Setting, value: i64) -> Res<()> {
        let key = match what {
            Setting::Mute => "mute",
            Setting::Archive => "archive",
            Setting::Pin => "pin",
            Setting::Lock => "lock",
        };
        self.put(&self.canon(jid)?, key, value)
    }

    fn put(&self, jid: &str, key: &str, value: i64) -> Res<()> {
        self.db.execute("INSERT OR REPLACE INTO settings VALUES (?1, ?2, ?3)", params![jid, key, value])?;
        Ok(())
    }

    /// A setting of the whole account, kept under no address.
    fn account(&self, key: &str) -> Res<Option<i64>> {
        self.db.query_row("SELECT value FROM settings WHERE jid = '' AND key = ?1", [key], |r| r.get(0)).optional()
    }

    /// Whether a new message takes its chat out of the archive ("Keep chats archived" is off).
    pub fn set_unarchive(&self, on: bool) -> Res<()> {
        self.put("", "unarchive", i64::from(on))
    }

    /// Whether every chat's settings were asked for since linking.
    pub fn has_settings(&self) -> Res<bool> {
        // 2: with the stars.
        Ok(self.account("synced")? == Some(2))
    }
    pub fn got_settings(&self) -> Res<()> {
        self.put("", "synced", 2)
    }

    pub fn delete_chat(&self, jid: &str) -> Res<()> {
        let jid = self.canon(jid)?;
        self.db.execute("DELETE FROM msgs WHERE chat = ?1", [&jid])?;
        for table in ABOUT {
            self.db.execute(&format!("DELETE FROM {table} WHERE chat = ?1"), [&jid])?;
        }
        self.db.execute("DELETE FROM chats WHERE jid = ?1", [&jid])?;
        Ok(())
    }

    /// The chat was read: its unread messages, to send receipts for.
    pub fn read(&self, chat: &str) -> Res<Vec<Unread>> {
        let chat = self.canon(chat)?;
        let n: i64 = self.db.query_row("SELECT unread FROM chats WHERE jid = ?1", [&chat], |r| r.get(0)).optional()?.unwrap_or(0);
        if n == 0 {
            return Ok(vec![]);
        }
        self.db.execute("UPDATE chats SET unread = 0 WHERE jid = ?1", [&chat])?;
        // A missed call counts, but has no receipt.
        self.db
            .prepare_cached(
                "SELECT peer, sender, id FROM (SELECT * FROM msgs WHERE chat = ?1 AND NOT me ORDER BY at DESC, seq DESC LIMIT ?2)
                 WHERE kind <> 'call' ORDER BY at DESC, seq DESC",
            )?
            .query_map(params![chat, n.max(0)], |r| Ok(Unread { peer: r.get(0)?, sender: r.get(1)?, id: r.get(2)? }))?
            .collect()
    }

    /// The user marked the chat unread, on any device: its count is -1 until it is opened.
    pub fn mark_unread(&self, chat: &str) -> Res<()> {
        self.db.execute("UPDATE chats SET unread = -1 WHERE jid = ?1 AND unread = 0", [self.canon(chat)?])?;
        Ok(())
    }
    pub fn marked_unread(&self, chat: &str) -> Res<bool> {
        Ok(self.db.query_row("SELECT unread FROM chats WHERE jid = ?1", [self.canon(chat)?], |r| r.get::<_, i64>(0)).optional()?.is_some_and(|n| n < 0))
    }

    /// The address WhatsApp itself uses for a chat: the one its messages arrive under.
    pub fn address(&self, chat: &str) -> Res<String> {
        let chat = self.canon(chat)?;
        let peer: Option<String> =
            self.db.query_row("SELECT peer FROM msgs WHERE chat = ?1 AND kind <> 'call' ORDER BY me, at DESC LIMIT 1", [&chat], |r| r.get(0)).optional()?;
        Ok(peer.map_or(chat, |p| bare(&p)))
    }

    /// The newest message WhatsApp knows of: its id and when, in Unix seconds.
    pub fn newest(&self, chat: &str) -> Res<Option<(String, i64)>> {
        self.db
            .query_row(
                "SELECT id, at FROM msgs WHERE chat = ?1 AND kind <> 'call' AND status >= ?2 ORDER BY at DESC, seq DESC LIMIT 1",
                params![self.canon(chat)?, SENT],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
    }

    /// It was read on another device.
    pub fn read_elsewhere(&self, chat: &str) -> Res<()> {
        self.db.execute("UPDATE chats SET unread = 0 WHERE jid = ?1", [self.canon(chat)?])?;
        Ok(())
    }

    /// A profile picture (None: they have none, or keep it private), as asked for just now.
    pub fn set_picture(&self, jid: &str, data: Option<&[u8]>) -> Res<()> {
        self.db.execute("INSERT OR REPLACE INTO pictures VALUES (?1, ?2, ?3)", params![self.canon(jid)?, now(), data])?;
        Ok(())
    }

    pub fn forget_picture(&self, jid: &str) -> Res<()> {
        self.db.execute("DELETE FROM pictures WHERE jid = ?1", [self.canon(jid)?])?;
        Ok(())
    }

    /// The kept picture, and whether it is recent enough not to ask again.
    pub fn picture(&self, jid: &str) -> Res<Option<(Option<Vec<u8>>, bool)>> {
        let kept: Option<(i64, Option<Vec<u8>>)> =
            self.db.query_row("SELECT at, data FROM pictures WHERE jid = ?1", [self.canon(jid)?], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
        // WhatsApp says when a contact's changes, but not everyone's, nor while the app was closed.
        Ok(kept.map(|(at, data)| {
            let good = if data.is_some() { 7 * 86_400 } else { 86_400 };
            (data, now() - at < good)
        }))
    }

    // ── reading ─────────────────────────────────────────────────────

    /// Disappearing messages whose time is up.
    fn purge(&self) -> Res<()> {
        let done: Vec<(String, String)> = self
            .db
            .prepare_cached("SELECT chat, id FROM msgs WHERE expires > 0 AND expires <= ?1")?
            .query_map([now()], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Res<_>>()?;
        for (chat, id) in done {
            self.forget(&chat, &id)?;
        }
        Ok(())
    }

    fn msg(&self, r: &Row) -> Res<Msg> {
        let sender: String = r.get(4)?;
        let me: bool = r.get(3)?;
        let quote_who: Option<String> = r.get(14)?;
        let (chat, id): (String, String) = (r.get(1)?, r.get(2)?);
        let kind: String = r.get(6)?;
        let (text, mentions) = self.name_mentions(&r.get::<_, String>(7)?)?;
        let has = |sql: &str| self.db.prepare_cached(sql)?.exists([&chat, &id]);
        Ok(Msg {
            seq: r.get(0)?,
            tag: if me || !is_group(&chat) { None } else { self.tag(&chat, &self.canon(&sender)?)? },
            reactions: self.reactions(&chat, &id)?,
            starred: has("SELECT 1 FROM stars WHERE chat = ?1 AND msg = ?2")?,
            pinned: has("SELECT 1 FROM pins WHERE chat = ?1 AND msg = ?2 AND on_ AND (until = 0 OR until > unixepoch())")?,
            ask: if kind == "poll" || kind == "event" { self.asked(&chat, &id)? } else { None },
            mentions,
            chat,
            id,
            me,
            who: if me { String::new() } else { self.person(&sender)? },
            from: if me { String::new() } else { self.canon(&sender)? },
            at: r.get::<_, i64>(5)? * 1000,
            kind,
            text,
            file: r.get(8)?,
            size: r.get(9)?,
            secs: r.get(10)?,
            width: r.get(11)?,
            height: r.get(12)?,
            thumb: r.get::<_, Option<Vec<u8>>>(13)?.map(|b| format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(b))),
            quote: match quote_who {
                Some(w) => Some(Quote {
                    who: if w.is_empty() || self.is_own(&self.canon(&w)?)? { "You".into() } else { self.person(&w)? },
                    text: self.name_mentions(&r.get::<_, Option<String>>(15)?.unwrap_or_default())?.0,
                }),
                None => None,
            },
            status: r.get(16)?,
            edited: r.get(17)?,
        })
    }

    /// Every chat with something in it, pinned first and then the newest. `own` is this account.
    pub fn chats(&self, own: Option<&str>) -> Res<Vec<Chat>> {
        self.purge()?;
        let own = own.map(|j| self.canon(j)).transpose()?;
        let mut stmt = self.db.prepare_cached(
            "SELECT jid, name, members, unread, muted_until, archived, pinned FROM listed
             WHERE NOT locked AND EXISTS (SELECT 1 FROM msgs WHERE chat = jid) ORDER BY pinned DESC, at DESC",
        )?;
        let mut last = self.db.prepare_cached(&format!("SELECT {MSG} FROM msgs WHERE chat = ?1 ORDER BY at DESC, seq DESC LIMIT 1"))?;
        let mut rows = stmt.query([])?;
        let mut out = Vec::new();
        while let Some(r) = rows.next()? {
            let id: String = r.get(0)?;
            let group = is_group(&id);
            let named: Option<String> = r.get(1)?;
            let muted: i64 = r.get(4)?;
            out.push(Chat {
                name: if group {
                    named.unwrap_or_else(|| "Group".into())
                } else if own.as_deref() == Some(&id) {
                    "Message yourself".into()
                } else {
                    self.person(&id)?
                },
                group,
                members: r.get(2)?,
                unread: r.get(3)?,
                // -1 is muted for good.
                muted: muted < 0 || muted > now(),
                archived: r.get(5)?,
                pinned: r.get(6)?,
                last: last.query_row([&id], |m| self.msg(m)).optional()?.map(|m| Msg { thumb: None, ..m }),
                id,
            });
        }
        Ok(out)
    }

    /// A page of a chat, oldest first: the latest, or what comes before `(at, seq)`.
    pub fn messages(&self, chat: &str, before: Option<(i64, i64)>, limit: usize) -> Res<Vec<Msg>> {
        self.purge()?;
        let (at, seq) = before.map_or((i64::MAX, i64::MAX), |(at, seq)| (at / 1000, seq));
        let mut out = self
            .db
            .prepare_cached(&format!("SELECT {MSG} FROM msgs WHERE chat = ?1 AND (at, seq) < (?2, ?3) ORDER BY at DESC, seq DESC LIMIT ?4"))?
            .query_map(params![self.canon(chat)?, at, seq, limit as i64], |r| self.msg(r))?
            .collect::<Res<Vec<_>>>()?;
        out.reverse();
        Ok(out)
    }

    /// The user's starred messages, newest first.
    pub fn starred(&self, limit: usize) -> Res<Vec<Msg>> {
        self.purge()?;
        self.db
            .prepare_cached(&format!(
                "SELECT {MSG} FROM msgs m WHERE EXISTS (SELECT 1 FROM stars s WHERE s.chat = m.chat AND s.msg = m.id)
                 AND NOT EXISTS (SELECT 1 FROM listed WHERE jid = m.chat AND locked) ORDER BY at DESC, seq DESC LIMIT ?1"
            ))?
            .query_map([limit as i64], |r| self.msg(r))?
            .collect()
    }

    /// The messages pinned in a chat, the last one pinned first.
    pub fn pinned(&self, chat: &str) -> Res<Vec<Msg>> {
        self.purge()?;
        self.db
            .prepare_cached(&format!(
                "SELECT {MSG} FROM msgs m WHERE chat = ?1 AND EXISTS (SELECT 1 FROM pins p WHERE p.chat = m.chat AND p.msg = m.id AND on_ AND (until = 0 OR until > unixepoch()))
                 ORDER BY (SELECT p.at FROM pins p WHERE p.chat = m.chat AND p.msg = m.id) DESC"
            ))?
            .query_map([self.canon(chat)?], |r| self.msg(r))?
            .collect()
    }

    pub fn one(&self, chat: &str, id: &str) -> Res<Option<Msg>> {
        self.db.query_row(&format!("SELECT {MSG} FROM msgs WHERE chat = ?1 AND id = ?2"), params![self.canon(chat)?, id], |r| self.msg(r)).optional()
    }

    pub fn raw(&self, chat: &str, id: &str) -> Res<Option<Raw>> {
        self.db
            .query_row("SELECT peer, sender, me, raw FROM msgs WHERE chat = ?1 AND id = ?2", params![self.canon(chat)?, id], |r| {
                Ok(Raw { peer: r.get(0)?, sender: r.get(1)?, me: r.get(2)?, raw: r.get(3)? })
            })
            .optional()
    }

    /// Seconds after which messages sent to the chat disappear, when it has that on.
    pub fn expiry(&self, chat: &str) -> Res<Option<u32>> {
        let s: Option<u32> = self.db.query_row("SELECT expiry FROM chats WHERE jid = ?1", [self.canon(chat)?], |r| r.get(0)).optional()?;
        Ok(s.filter(|s| *s > 0))
    }

    /// Messages still to be sent, oldest first: chat, id and the encoded message.
    pub fn waiting(&self) -> Res<Vec<(String, String, Vec<u8>)>> {
        self.db
            .prepare_cached("SELECT chat, id, raw FROM msgs WHERE me AND status = ?1 ORDER BY at, seq")?
            .query_map([WAITING], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect()
    }

    /// Whether a new message in the chat should alert: not when muted, archived or locked.
    pub fn alerts(&self, chat: &str) -> Res<bool> {
        let quiet = self
            .db
            .query_row("SELECT locked OR archived OR muted_until < 0 OR muted_until > ?2 FROM listed WHERE jid = ?1", params![self.canon(chat)?, now()], |r| r.get::<_, bool>(0))
            .optional()?;
        Ok(!quiet.unwrap_or(false))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PN: &str = "27820000001@s.whatsapp.net";
    const LID: &str = "9001@lid";
    const GROUP: &str = "123-456@g.us";

    fn store() -> Store {
        Store::with(Connection::open_in_memory().unwrap()).unwrap()
    }
    fn msg(id: &str, at: i64, text: &str) -> New {
        New { id: id.into(), sender: PN.into(), peer: PN.into(), at, kind: "text", text: text.into(), ..New::default() }
    }
    fn mine(id: &str, at: i64) -> New {
        New { me: true, status: WAITING, ..msg(id, at, "mine") }
    }

    #[test]
    fn one_person_under_two_addresses_is_one_chat() {
        let s = store();
        s.add(LID, &New { sender: "9001:3@lid".into(), push_name: "Priya".into(), ..msg("a", 10, "hi") }, true).unwrap();
        s.add(PN, &msg("b", 20, "again"), true).unwrap();
        // The same message under both isn't kept twice.
        s.add(PN, &msg("a", 10, "hi"), false).unwrap();
        s.learn("9001:3@lid", PN).unwrap();
        let chats = s.chats(None).unwrap();
        assert_eq!(chats.len(), 1);
        assert_eq!((chats[0].id.as_str(), chats[0].name.as_str(), chats[0].unread), (PN, "Priya", 2));
        assert_eq!(s.messages(LID, None, 10).unwrap().iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["a", "b"]);
        // From now on its LID files under the number.
        s.add(LID, &msg("c", 30, "more"), true).unwrap();
        assert_eq!(s.chats(None).unwrap().len(), 1);
    }

    #[test]
    fn unread_counts_live_messages_until_read_or_answered() {
        let s = store();
        s.add(PN, &msg("old", 1, "history"), false).unwrap();
        for (i, id) in ["a", "b"].iter().enumerate() {
            assert!(s.add(PN, &msg(id, 10 + i as i64, "x"), true).unwrap());
            assert!(!s.add(PN, &msg(id, 10, "x"), true).unwrap(), "a repeat counts once");
        }
        assert_eq!(s.chats(None).unwrap()[0].unread, 2);
        assert_eq!(s.read(PN).unwrap().iter().map(|u| u.id.as_str()).collect::<Vec<_>>(), ["b", "a"]);
        assert_eq!(s.read(PN).unwrap(), [], "receipts go out once");
        s.add(PN, &msg("c", 20, "x"), true).unwrap();
        s.add(PN, &mine("d", 21), true).unwrap();
        assert_eq!(s.chats(None).unwrap()[0].unread, 0);
    }

    #[test]
    fn a_status_only_moves_up_and_a_group_stops_at_delivered() {
        let s = store();
        for chat in [PN, GROUP] {
            s.add(chat, &mine("m", 1), true).unwrap();
            s.status(chat, &["m".into()], READ).unwrap();
            s.status(chat, &["m".into()], SENT).unwrap();
        }
        assert_eq!(s.one(PN, "m").unwrap().unwrap().status, READ);
        assert_eq!(s.one(GROUP, "m").unwrap().unwrap().status, DELIVERED);
        s.failed(PN, "m").unwrap();
        assert_eq!(s.one(PN, "m").unwrap().unwrap().status, READ, "what went out can't fail");
    }

    #[test]
    fn pages_run_backwards_through_messages_of_the_same_second() {
        let s = store();
        for i in 0..5 {
            s.add(PN, &msg(&i.to_string(), 100, "x"), false).unwrap();
        }
        let ids = |ms: &[Msg]| ms.iter().map(|m| m.id.clone()).collect::<Vec<_>>();
        let last = s.messages(PN, None, 2).unwrap();
        assert_eq!(ids(&last), ["3", "4"]);
        let before = s.messages(PN, Some((last[0].at, last[0].seq)), 2).unwrap();
        assert_eq!(ids(&before), ["1", "2"]);
        assert_eq!(ids(&s.messages(PN, Some((before[0].at, before[0].seq)), 2).unwrap()), ["0"]);
    }

    #[test]
    fn deleted_and_disappearing_messages_leave_nothing_behind() {
        let s = store();
        s.add(PN, &New { raw: vec![1, 2], thumb: Some(vec![3]), ..msg("a", now(), "secret") }, true).unwrap();
        s.edit(PN, "a", "changed").unwrap();
        assert!(s.one(PN, "a").unwrap().unwrap().edited);
        s.revoke(PN, "a").unwrap();
        s.edit(PN, "a", "back again").unwrap();
        let m = s.one(PN, "a").unwrap().unwrap();
        assert_eq!((m.kind.as_str(), m.text.as_str(), m.thumb), ("deleted", "", None));
        assert!(s.raw(PN, "a").unwrap().unwrap().raw.is_empty());
        s.add(PN, &New { expiry: Some(60), ..msg("gone", now() - 61, "x") }, true).unwrap();
        s.add(PN, &New { expiry: Some(60), ..msg("here", now(), "x") }, true).unwrap();
        assert_eq!(s.messages(PN, None, 10).unwrap().iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["a", "here"]);
        assert_eq!(s.expiry(PN).unwrap(), Some(60));
    }

    #[test]
    fn a_hidden_message_says_only_who_and_when() {
        let s = store();
        let quote = Some((PN.to_string(), "secret".to_string()));
        s.add(PN, &New { kind: "file", file: Some("secret.pdf".into()), thumb: Some(vec![1]), size: Some(5), quote, ..msg("a", 10, "secret") }, true).unwrap();
        let m = s.one(PN, "a").unwrap().unwrap().hidden();
        assert_eq!((m.kind.as_str(), m.who.as_str(), m.at), ("hidden", "+27820000001", 10_000));
        let json = serde_json::to_string(&m).unwrap();
        assert!(!json.contains("secret") && m.thumb.is_none() && m.size.is_none(), "{json}");
    }

    #[test]
    fn a_reaction_is_one_for_each_person_and_can_be_taken_back() {
        let s = store();
        s.add(PN, &msg("a", 1, "x"), true).unwrap();
        s.react(PN, "a", Some(LID), "👍", 10).unwrap();
        s.react(PN, "a", None, "👍", 11).unwrap();
        s.learn(LID, PN).unwrap();
        s.name(PN, "Priya", Named::Contact).unwrap();
        let seen = |s: &Store| s.one(PN, "a").unwrap().unwrap().reactions;
        assert_eq!(seen(&s), [Reaction { emoji: "👍".into(), who: vec!["Priya".into(), "You".into()], me: true }]);
        s.react(PN, "a", Some(PN), "❤️", 20).unwrap();
        s.react(PN, "a", None, "", 21).unwrap();
        s.react(PN, "a", None, "👍", 11).unwrap();
        assert_eq!(seen(&s), [Reaction { emoji: "❤️".into(), who: vec!["Priya".into()], me: false }], "a late one changes nothing");
        assert!(s.one(PN, "a").unwrap().unwrap().hidden().reactions.is_empty());
        s.revoke(PN, "a").unwrap();
        assert!(seen(&s).is_empty());
    }

    #[test]
    fn a_poll_counts_each_persons_last_vote() {
        let s = store();
        let ask = Ask { options: vec!["Tea".into(), "Coffee".into()], ..Ask::default() };
        s.add(LID, &New { kind: "poll", ask: Some(ask), ..msg("p", 1, "Drink?") }, true).unwrap();
        s.vote(LID, "p", Some(LID), &["Tea".into()], 10).unwrap();
        s.vote(LID, "p", None, &["Coffee".into()], 11).unwrap();
        s.learn(LID, PN).unwrap();
        s.name(PN, "Priya", Named::Contact).unwrap();
        s.vote(PN, "p", Some(PN), &["Coffee".into()], 12).unwrap();
        s.vote(PN, "p", Some(PN), &["Tea".into()], 9).unwrap();
        let got = s.one(PN, "p").unwrap().unwrap().ask.unwrap().choices;
        assert_eq!(got[0], Choice { name: "Tea".into(), who: vec![], me: false });
        assert_eq!(got[1], Choice { name: "Coffee".into(), who: vec!["You".into(), "Priya".into()], me: true });
        assert!(s.one(PN, "p").unwrap().unwrap().hidden().ask.is_none());
        assert_eq!(s.aliases(PN).unwrap(), [PN, LID]);
        assert_eq!(s.aliases(LID).unwrap(), [LID, PN]);
    }

    #[test]
    fn stars_and_pins() {
        let s = store();
        for id in ["a", "b", "c"] {
            s.add(PN, &msg(id, now(), id), true).unwrap();
        }
        let ids = |l: Vec<Msg>| l.into_iter().map(|m| m.id).collect::<Vec<_>>();
        let ms = now() * 1000;
        s.star(PN, "b", true).unwrap();
        s.pin(PN, "a", true, ms, 86_400).unwrap();
        s.pin(PN, "b", true, ms + 1, 0).unwrap();
        s.pin(PN, "c", true, ms - 90_000_000, 86_400).unwrap();
        assert_eq!((ids(s.starred(9).unwrap()), ids(s.pinned(PN).unwrap())), (vec!["b".into()], vec!["b".into(), "a".into()]));
        let b = s.one(PN, "b").unwrap().unwrap();
        assert!(b.starred && b.pinned && !b.clone().hidden().starred);
        s.star(PN, "b", false).unwrap();
        s.pin(PN, "b", false, ms + 2, 0).unwrap();
        s.pin(PN, "b", true, ms, 0).unwrap();
        s.forget(PN, "a").unwrap();
        assert!(s.starred(9).unwrap().is_empty() && s.pinned(PN).unwrap().is_empty() && s.one(PN, "a").unwrap().is_none());
    }

    #[test]
    fn marked_unread_and_missed_calls() {
        let s = store();
        s.add(PN, &msg("a", 1, "x"), false).unwrap();
        s.mark_unread(PN).unwrap();
        assert!(s.marked_unread(PN).unwrap());
        s.add(PN, &msg("old", 0, "x"), false).unwrap();
        assert_eq!(s.chats(None).unwrap()[0].unread, -1);
        s.add(PN, &New { kind: "call", ..msg("call", 5, "") }, true).unwrap();
        s.add(PN, &New { peer: LID.into(), ..msg("b", 6, "x") }, true).unwrap();
        assert_eq!(s.chats(None).unwrap()[0].unread, 2);
        assert_eq!(s.read(PN).unwrap().iter().map(|u| u.id.as_str()).collect::<Vec<_>>(), ["b"]);
        s.mark_unread(PN).unwrap();
        assert!(s.read(PN).unwrap().is_empty() && !s.marked_unread(PN).unwrap());
        s.add(PN, &mine("m", 9), true).unwrap();
        assert_eq!((s.address(PN).unwrap().as_str(), s.newest(PN).unwrap()), (LID, None));
    }

    #[test]
    fn a_mention_shows_the_name() {
        let s = store();
        s.learn("900100@lid", PN).unwrap();
        s.name(PN, "Priya", Named::Contact).unwrap();
        s.set_own("27820000002:4@s.whatsapp.net").unwrap();
        let named = |t: &str| s.name_mentions(t).unwrap();
        assert_eq!(named("hi @900100, ask @27820000002"), ("hi @Priya, ask @You".into(), vec!["Priya".into(), "You".into()]));
        for t in ["me@27820000001.com", "@55555 @ and é@", "@everyone"] {
            assert_eq!(named(t), (t.to_string(), vec![]));
        }
    }

    #[test]
    fn a_group_member_has_a_tag() {
        let s = store();
        s.add(GROUP, &New { sender: "9001:3@lid".into(), ..msg("a", 1, "x") }, true).unwrap();
        s.set_tag(GROUP, LID, "Treasurer", 5).unwrap();
        s.set_tag(GROUP, LID, "Old", 4).unwrap();
        s.learn(LID, PN).unwrap();
        assert_eq!(s.one(GROUP, "a").unwrap().unwrap().tag.as_deref(), Some("Treasurer"));
        let m = s.member(GROUP, LID, true).unwrap();
        assert_eq!((m.id.as_str(), m.jid.as_str(), m.tag.as_deref()), (PN, LID, Some("Treasurer")));
        assert!(s.by_lid(GROUP).unwrap());
        s.set_tag(GROUP, PN, "", 6).unwrap();
        assert_eq!(s.one(GROUP, "a").unwrap().unwrap().tag, None);
    }

    #[test]
    fn settings_hold_whenever_they_arrive() {
        let s = store();
        // Before the chat, under its other address, and then a history that knows nothing of them.
        s.set(LID, Setting::Mute, -1).unwrap();
        s.set(LID, Setting::Pin, 1).unwrap();
        s.learn(LID, PN).unwrap();
        s.chat(PN, &Meta::default()).unwrap();
        s.add(PN, &msg("a", 1, "x"), true).unwrap();
        let c = &s.chats(None).unwrap()[0];
        assert!(c.muted && c.pinned && !s.alerts(PN).unwrap());
        // Muted for a while, and the while is over.
        s.set(PN, Setting::Mute, now() + 60).unwrap();
        assert!(!s.alerts(PN).unwrap());
        s.set(PN, Setting::Mute, now() - 1).unwrap();
        assert!(s.alerts(PN).unwrap() && !s.chats(None).unwrap()[0].muted);
    }

    #[test]
    fn an_archived_chat_stays_quiet_unless_new_messages_bring_it_back() {
        let s = store();
        s.set(PN, Setting::Archive, 1).unwrap();
        s.add(PN, &msg("a", 1, "x"), true).unwrap();
        assert!(s.chats(None).unwrap()[0].archived && !s.alerts(PN).unwrap());
        s.set_unarchive(true).unwrap();
        s.add(PN, &msg("b", 2, "x"), true).unwrap();
        assert!(!s.chats(None).unwrap()[0].archived && s.alerts(PN).unwrap());
        s.set(PN, Setting::Lock, 1).unwrap();
        assert!(s.chats(None).unwrap().is_empty() && !s.alerts(PN).unwrap());
    }

    #[test]
    fn a_picture_is_kept_until_it_changes() {
        let s = store();
        assert_eq!(s.picture(PN).unwrap(), None);
        s.learn(LID, PN).unwrap();
        s.set_picture(LID, Some(&[1, 2])).unwrap();
        assert_eq!(s.picture(PN).unwrap(), Some((Some(vec![1, 2]), true)));
        s.db.execute("UPDATE pictures SET at = at - 8 * 86400", []).unwrap();
        assert_eq!(s.picture(PN).unwrap(), Some((Some(vec![1, 2]), false)), "old: shown, but asked for again");
        s.set_picture(PN, None).unwrap();
        assert_eq!(s.picture(PN).unwrap(), Some((None, true)));
        s.forget_picture(PN).unwrap();
        assert_eq!(s.picture(PN).unwrap(), None);
    }

    #[test]
    fn names_and_quiet_chats() {
        let s = store();
        s.add(PN, &msg("a", 1, "x"), true).unwrap();
        assert_eq!(s.chats(None).unwrap()[0].name, "+27820000001");
        s.name(PN, "Priya N", Named::Contact).unwrap();
        s.name(PN, "pri", Named::Push).unwrap();
        assert_eq!(s.chats(None).unwrap()[0].name, "Priya N");
        assert_eq!(s.chats(Some(PN)).unwrap()[0].name, "Message yourself");
        assert!(s.alerts(PN).unwrap());
        s.set(PN, Setting::Mute, -1).unwrap();
        assert!(!s.alerts(PN).unwrap());
        s.chat(PN, &Meta { locked: true, ..Meta::default() }).unwrap();
        assert!(s.chats(None).unwrap().is_empty(), "a locked chat isn't listed");
    }
}
