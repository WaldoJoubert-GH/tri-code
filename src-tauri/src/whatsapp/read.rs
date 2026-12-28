//! From WhatsApp's messages to what the window shows of them.

use whatsapp_rust::download::{Downloadable, MediaType};
use whatsapp_rust::prelude::*;

use super::store::{DELIVERED, FAILED, Meta, Named, New, READ, SENT, Store, bare};

pub fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// WhatsApp gives some times in seconds and some in milliseconds. Below zero is for ever.
pub fn seconds(t: i64) -> i64 {
    if t < 0 { -1 } else if t > 100_000_000_000 { t / 1000 } else { t }
}

/// A person or a group, rather than statuses, channels and broadcast lists.
pub fn is_chat(jid: &str) -> bool {
    ["@s.whatsapp.net", "@lid", "@g.us"].iter().any(|s| jid.ends_with(s))
}

/// The earlier message this one edits (with its new text) or deletes (None).
pub fn change(m: &wa::Message) -> Option<(String, Option<String>)> {
    use wa::message::protocol_message::Type;
    let p = m.get_base_message().protocol_message.as_option()?;
    let id = p.key.as_option()?.id.clone()?;
    match p.r#type {
        Some(Type::REVOKE) => Some((id, None)),
        Some(Type::MESSAGE_EDIT) => {
            let e = p.edited_message.as_option()?;
            Some((id, Some(e.text_content().or_else(|| e.get_caption())?.to_string())))
        }
        _ => None,
    }
}

/// What to show of a message: None for the ones that only carry keys, reactions and the like.
/// `own` is this account, so a quote of the user's own message says so.
pub fn view(m: &wa::Message, own: &[String]) -> Option<New> {
    let base = m.get_base_message();
    let mut v = New { kind: "other", ..New::default() };
    let num = |n: Option<u32>| n.map(i64::from);
    let size = |n: Option<u64>| n.map(|n| n as i64);
    let caption = || m.get_caption().unwrap_or_default().to_string();
    if m.is_view_once() {
        // Meant to be seen once, on a phone.
        v.text = "View-once message. Open it on your phone.".into();
    } else if let Some(t) = m.text_content() {
        v.kind = "text";
        v.text = t.to_string();
    } else if let Some(i) = base.image_message.as_option() {
        v.kind = "image";
        v.text = caption();
        (v.size, v.width, v.height, v.thumb) = (size(i.file_length), num(i.width), num(i.height), i.jpeg_thumbnail.clone());
    } else if let Some(i) = base.video_message.as_option().or(base.ptv_message.as_option()) {
        v.kind = "video";
        v.text = caption();
        (v.size, v.secs, v.width, v.height, v.thumb) = (size(i.file_length), num(i.seconds), num(i.width), num(i.height), i.jpeg_thumbnail.clone());
    } else if let Some(a) = base.audio_message.as_option() {
        v.kind = if a.ptt == Some(true) { "voice" } else { "audio" };
        (v.size, v.secs) = (size(a.file_length), num(a.seconds));
    } else if let Some(d) = base.document_message.as_option() {
        v.kind = "file";
        v.text = caption();
        v.file = Some(d.file_name.clone().or_else(|| d.title.clone()).filter(|n| !n.is_empty()).unwrap_or_else(|| "file".into()));
        v.size = size(d.file_length);
    } else if let Some(s) = base.sticker_message.as_option() {
        v.kind = "sticker";
        (v.size, v.width, v.height) = (size(s.file_length), num(s.width), num(s.height));
    } else if base.location_message.is_set() || base.live_location_message.is_set() {
        v.text = "Location. Open it on your phone.".into();
    } else if let Some(c) = base.contact_message.as_option() {
        v.text = format!("Contact: {}", c.display_name.as_deref().unwrap_or("unnamed"));
    } else if base.contacts_array_message.is_set() {
        v.text = "Contacts. Open them on your phone.".into();
    } else if let Some(p) = [&base.poll_creation_message, &base.poll_creation_message_v2, &base.poll_creation_message_v3, &base.poll_creation_message_v5].into_iter().find_map(|p| p.as_option()) {
        v.text = format!("Poll: {}", p.name.as_deref().unwrap_or("vote on your phone"));
    } else if base.event_message.is_set() {
        v.text = "Event. Open it on your phone.".into();
    } else {
        return None;
    }
    v.quote = m.context_info().and_then(|c| {
        let q = view_quoted(c.quoted_message.as_option()?)?;
        let who = c.participant.as_deref().map(bare).unwrap_or_default();
        Some((if own.contains(&who) { String::new() } else { who }, q))
    });
    Some(v)
}

fn view_quoted(m: &wa::Message) -> Option<String> {
    let mut m = m.clone();
    // A quote's own quote isn't shown, and following them down has no end.
    if let Some(t) = m.extended_text_message.as_option_mut() {
        t.context_info = Default::default();
    }
    let base = m.get_base_message();
    let v = if base.context_info().is_some_and(|c| c.quoted_message.is_set()) { None } else { view(base, &[]) };
    Some(match v {
        Some(v) => line(v.kind, &v.text, v.file.as_deref()),
        None => m.text_content().or_else(|| m.get_caption()).unwrap_or("Message").to_string(),
    })
}

/// A message in one line, for a quote or an alert.
pub fn line(kind: &str, text: &str, file: Option<&str>) -> String {
    if !text.is_empty() {
        return text.to_string();
    }
    match kind {
        "image" => "Photo",
        "video" => "Video",
        "voice" => "Voice message",
        "audio" => "Audio",
        "sticker" => "Sticker",
        "file" => file.unwrap_or("File"),
        _ => "Message",
    }
    .to_string()
}

/// The part of a message that can be downloaded.
pub fn file(m: &wa::Message) -> Option<&dyn Downloadable> {
    let b = m.get_base_message();
    if m.is_view_once() {
        return None;
    }
    if let Some(x) = b.image_message.as_option() {
        Some(x)
    } else if let Some(x) = b.video_message.as_option().or(b.ptv_message.as_option()) {
        Some(x)
    } else if let Some(x) = b.audio_message.as_option() {
        Some(x)
    } else if let Some(x) = b.document_message.as_option() {
        Some(x)
    } else {
        b.sticker_message.as_option().map(|x| x as &dyn Downloadable)
    }
}

/// How a file is sent, by its name.
pub fn media_type(name: &str) -> (MediaType, &'static str) {
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    match ext.as_str() {
        "jpg" | "jpeg" => (MediaType::Image, "image/jpeg"),
        "png" => (MediaType::Image, "image/png"),
        "mp4" => (MediaType::Video, "video/mp4"),
        "pdf" => (MediaType::Document, "application/pdf"),
        "txt" | "log" | "md" => (MediaType::Document, "text/plain"),
        "csv" => (MediaType::Document, "text/csv"),
        "json" => (MediaType::Document, "application/json"),
        "zip" => (MediaType::Document, "application/zip"),
        "docx" => (MediaType::Document, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        "xlsx" => (MediaType::Document, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        _ => (MediaType::Document, "application/octet-stream"),
    }
}

/// A piece of the history the phone sends after linking.
pub fn history(s: &Store, h: &wa::HistorySync) -> rusqlite::Result<()> {
    use wa::web_message_info::Status;
    for m in &h.phone_number_to_lid_mappings {
        if let (Some(lid), Some(pn)) = (&m.lid_jid, &m.pn_jid) {
            s.learn(lid, pn)?;
        }
    }
    for p in &h.pushnames {
        if let (Some(id), Some(name)) = (&p.id, &p.pushname) {
            s.name(id, name, Named::Push)?;
        }
    }
    for c in h.conversations.iter().filter(|c| is_chat(&c.id)) {
        if let (Some(lid), Some(pn)) = (c.lid_jid.as_ref().or(Some(&c.id)), c.pn_jid.as_ref().or(Some(&c.id))) {
            s.learn(lid, pn)?;
        }
        let group = super::store::is_group(&c.id);
        let name = c.name.clone().or_else(|| c.display_name.clone()).filter(|n| !n.is_empty());
        let at = c.conversation_timestamp.or(c.last_msg_timestamp).unwrap_or(0) as i64;
        s.chat(
            &c.id,
            &Meta {
                name: name.clone().filter(|_| group),
                unread: i64::from(c.unread_count.unwrap_or(0)),
                muted_until: seconds(c.mute_end_time.unwrap_or(0) as i64),
                archived: c.archived == Some(true),
                pinned: c.pinned.unwrap_or(0) > 0,
                locked: c.locked == Some(true),
                expiry: c.ephemeral_expiration.unwrap_or(0),
                at,
            },
        )?;
        if let (Some(n), false) = (&name, group) {
            s.name(&c.id, n, Named::Contact)?;
        }
        for w in c.messages.iter().filter_map(|m| m.message.as_option()) {
            let (Some(key), Some(m)) = (w.key.as_option(), w.message.as_option()) else { continue };
            let (Some(id), Some(v)) = (key.id.clone(), view(m, &[])) else { continue };
            let me = key.from_me == Some(true);
            let sender = w.participant.as_ref().or(key.participant.as_ref()).unwrap_or(&c.id).clone();
            s.add(
                &c.id,
                &New {
                    id,
                    me,
                    sender,
                    peer: key.remote_jid.clone().unwrap_or_else(|| c.id.clone()),
                    push_name: w.push_name.clone().unwrap_or_default(),
                    at: w.message_timestamp.unwrap_or(0) as i64,
                    status: match w.status {
                        Some(Status::ERROR) if me => FAILED,
                        Some(Status::DELIVERY_ACK) => DELIVERED,
                        Some(Status::READ | Status::PLAYED) => READ,
                        _ => SENT,
                    },
                    expiry: w.ephemeral_duration.or_else(|| m.context_info().and_then(|c| c.expiration)),
                    raw: m.encode_to_vec(),
                    ..v
                },
                false,
            )?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// WhatsApp's types can only be made empty and then filled in.
    fn with<T: Default>(f: impl FnOnce(&mut T)) -> T {
        let mut t = T::default();
        f(&mut t);
        t
    }

    #[test]
    fn text_files_and_what_to_skip() {
        let v = view(&wa::Message::text("hello"), &[]).unwrap();
        assert_eq!((v.kind, v.text.as_str()), ("text", "hello"));
        assert!(view(&wa::Message::default(), &[]).is_none());
        let mut m = wa::Message::default();
        m.document_message = MessageField::some(with(|d: &mut wa::message::DocumentMessage| d.file_name = Some("a.pdf".into())));
        let v = view(&m, &[]).unwrap();
        assert_eq!((v.kind, v.file.as_deref()), ("file", Some("a.pdf")));
        assert_eq!(line(v.kind, &v.text, v.file.as_deref()), "a.pdf");
        assert!(file(&m).is_some());
    }

    #[test]
    fn a_quote_names_the_person_or_you() {
        let quote = |who: &str| {
            with(|c: &mut wa::ContextInfo| {
                c.participant = Some(who.into());
                c.quoted_message = MessageField::some(wa::Message::text("before"));
            })
        };
        let own = vec!["1@s.whatsapp.net".to_string()];
        let v = view(&wa::Message::text_with_context("after", quote("1:5@s.whatsapp.net")), &own).unwrap();
        assert_eq!((v.text.as_str(), v.quote), ("after", Some((String::new(), "before".into()))));
        let v = view(&wa::Message::text_with_context("after", quote("2@s.whatsapp.net")), &own).unwrap();
        assert_eq!(v.quote, Some(("2@s.whatsapp.net".into(), "before".into())));
    }

    #[test]
    fn a_view_once_photo_is_neither_shown_nor_fetched() {
        let mut m = wa::Message::default();
        m.image_message = MessageField::some(with(|i: &mut wa::message::ImageMessage| {
            i.view_once = Some(true);
            i.jpeg_thumbnail = Some(vec![1]);
        }));
        let v = view(&m, &[]).unwrap();
        assert_eq!((v.kind, v.thumb), ("other", None));
        assert!(file(&m).is_none());
    }

    #[test]
    fn times_and_chats() {
        assert_eq!((seconds(-1), seconds(1_700_000_000), seconds(1_700_000_000_000)), (-1, 1_700_000_000, 1_700_000_000));
        assert!(is_chat("1@lid") && is_chat("1-2@g.us"));
        assert!(!is_chat("status@broadcast") && !is_chat("1@newsletter"));
        assert_eq!(media_type("a.JPG").1, "image/jpeg");
        assert_eq!(media_type("Makefile").1, "application/octet-stream");
    }
}
