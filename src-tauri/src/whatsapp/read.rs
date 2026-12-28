//! From WhatsApp's messages to what the window shows of them.

use whatsapp_rust::download::{Downloadable, MediaType};
use whatsapp_rust::prelude::*;

use super::store::{ANSWERS, Ask, DELIVERED, FAILED, Meta, Named, New, READ, SENT, Store, bare};

pub fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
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

/// The message this one reacts to, the emoji (empty: taken back) and when, in ms.
pub fn reaction(m: &wa::Message) -> Option<(String, String, i64)> {
    let r = m.get_base_message().reaction_message.as_option()?;
    Some((r.key.as_option()?.id.clone()?, r.text.clone().unwrap_or_default(), r.sender_timestamp_ms.unwrap_or_else(now_ms)))
}

/// The message this one pins or unpins (false), when, in ms, and for how many seconds (0: until unpinned).
pub fn pin(m: &wa::Message) -> Option<(String, bool, i64, i64)> {
    use wa::message::pin_in_chat_message::Type;
    let base = m.get_base_message();
    let p = base.pin_in_chat_message.as_option()?;
    let on = match p.r#type {
        Some(Type::PinForAll) => true,
        Some(Type::UnpinForAll) => false,
        _ => return None,
    };
    let secs = [m, base].into_iter().find_map(|m| m.message_context_info.as_option()?.message_add_on_duration_in_secs);
    Some((p.key.as_option()?.id.clone()?, on, p.sender_timestamp_ms.unwrap_or_else(now_ms), secs.map_or(PIN, i64::from)))
}
/// How long WhatsApp pins a message for unless told otherwise.
const PIN: i64 = 7 * 86_400;

/// An answer to a poll or an event: encrypted, as only those who have the question may read it.
pub struct Answer<'a> {
    pub id: &'a str,
    pub payload: &'a [u8],
    pub iv: &'a [u8],
    pub at: i64,
}

pub fn answer(m: &wa::Message) -> Option<Answer<'_>> {
    let base = m.get_base_message();
    if let Some(p) = base.poll_update_message.as_option() {
        let v = p.vote.as_option()?;
        return Some(Answer {
            id: p.poll_creation_message_key.as_option()?.id.as_deref()?,
            payload: v.enc_payload.as_deref()?,
            iv: v.enc_iv.as_deref()?,
            at: p.sender_timestamp_ms.unwrap_or_else(now_ms),
        });
    }
    let e = base.enc_event_response_message.as_option()?;
    Some(Answer { id: e.event_creation_message_key.as_option()?.id.as_deref()?, payload: e.enc_payload.as_deref()?, iv: e.enc_iv.as_deref()?, at: now_ms() })
}

/// The key the answers to a poll or an event are encrypted with.
pub fn secret(m: &wa::Message) -> Option<&[u8]> {
    [m, m.get_base_message()].into_iter().find_map(|m| m.message_context_info.as_option()?.message_secret.as_deref())
}

/// What an answer says, as names from `options`. The one who asked and the one who answers are each
/// known by one or more addresses, and only the pair the answer was made with opens it.
pub fn picks(m: &wa::Message, a: &Answer, asked_by: &[String], by: &[String], options: &[String]) -> Option<Vec<String>> {
    use whatsapp_rust::wacore::{event::decrypt_event_response_with_secret, poll::{PollVoteCiphertext, decrypt_poll_vote_with_secret}};
    let secret = secret(m)?;
    let event = m.get_base_message().event_message.is_set();
    asked_by.iter().flat_map(|c| by.iter().map(move |v| (c, v))).find_map(|(c, v)| {
        if event {
            let r = decrypt_event_response_with_secret(a.payload, a.iv, secret, a.id, c, v).ok()?;
            Some(answered(&r))
        } else {
            let chosen = decrypt_poll_vote_with_secret(PollVoteCiphertext { enc_payload: a.payload, enc_iv: a.iv }, secret, a.id, c, v).ok()?;
            Some(chosen_from(options, &chosen))
        }
    })
}

/// A vote names its options by their hashes.
fn chosen_from(options: &[String], hashes: &[Vec<u8>]) -> Vec<String> {
    options.iter().filter(|o| hashes.iter().any(|h| h[..] == whatsapp_rust::wacore::poll::compute_option_hash(o)[..])).cloned().collect()
}

fn answered(r: &wa::message::EventResponseMessage) -> Vec<String> {
    use wa::message::event_response_message::EventResponseType as E;
    let i = match r.response {
        Some(E::Going) => 0,
        Some(E::Maybe) => 1,
        Some(E::NotGoing) => 2,
        _ => return vec![],
    };
    vec![ANSWERS[i].into()]
}

/// A new poll or event, with the key its answers will need.
pub fn question(name: &str, ask: &Ask) -> Result<wa::Message, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("give it a name first".into());
    }
    let mut m = wa::Message::default();
    let some = |s: &Option<String>| s.as_ref().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    if let Some(start) = ask.start {
        let mut e = wa::message::EventMessage::default();
        e.name = Some(name.into());
        e.description = some(&ask.about);
        e.start_time = Some(start / 1000);
        e.end_time = ask.end.map(|t| t / 1000);
        if let Some(place) = some(&ask.place) {
            let mut l = wa::message::LocationMessage::default();
            l.name = Some(place);
            e.location = MessageField::some(l);
        }
        m.event_message = MessageField::some(e);
    } else {
        let mut options: Vec<String> = ask.options.iter().map(|o| o.trim().to_string()).filter(|o| !o.is_empty()).collect();
        let n = options.len();
        options.sort();
        options.dedup();
        if options.len() < n {
            return Err("two of the options are the same".into());
        }
        if !(2..=12).contains(&n) {
            return Err("a poll has 2 to 12 options".into());
        }
        let mut p = wa::message::PollCreationMessage::default();
        p.name = Some(name.into());
        p.options = ask
            .options
            .iter()
            .map(|o| o.trim())
            .filter(|o| !o.is_empty())
            .map(|o| {
                let mut x = wa::message::poll_creation_message::Option::default();
                x.option_name = Some(o.into());
                x
            })
            .collect();
        // 0 is as many as one likes; WhatsApp sends the two kinds in fields of their own.
        p.selectable_options_count = Some(u32::from(!ask.many));
        if ask.many { m.poll_creation_message = MessageField::some(p) } else { m.poll_creation_message_v3 = MessageField::some(p) }
    }
    let mut c = wa::MessageContextInfo::default();
    c.message_secret = Some(whatsapp_rust::wacore::reporting_token::generate_message_secret().to_vec());
    m.message_context_info = MessageField::some(c);
    Ok(m)
}

/// The people a message mentions, as their addresses.
pub fn mentioned(m: &wa::Message) -> Vec<String> {
    m.context_info().map(|c| c.mentioned_jid.clone()).unwrap_or_default()
}

/// Polls and events kept before they could be answered here.
pub fn upgrade(s: &Store) -> rusqlite::Result<()> {
    for (chat, id, raw) in s.old_asks()? {
        if let Some(v) = wa::Message::decode_from_slice(&raw).ok().and_then(|m| view(&m, &[])) {
            s.set_ask(&chat, &id, &v)?;
        }
    }
    s.got_asks()
}

/// The new tag its sender gave themselves in a group, and when.
pub fn tag(m: &wa::Message) -> Option<(String, i64)> {
    let l = m.get_base_message().protocol_message.as_option()?.member_label.as_option()?;
    Some((l.label.clone().unwrap_or_default(), l.label_timestamp.map_or_else(now, seconds)))
}

/// The message this one answers: its chat, when that is another one, and its id.
pub fn answers(m: &wa::Message) -> Option<(Option<String>, String)> {
    let c = m.context_info()?;
    c.quoted_message.as_option()?;
    Some((c.remote_jid.clone().filter(|j| !j.is_empty()), c.stanza_id.clone()?))
}

/// Mention people: `text` has each as @ and their name, WhatsApp wants @ and their number, with
/// their addresses beside it.
pub fn mention(mut text: String, people: &[(String, String)]) -> (String, Vec<String>) {
    // The longest first: "@Ann" is also the start of "@Anna".
    let mut people: Vec<_> = people.iter().filter(|(name, _)| !name.is_empty()).collect();
    people.sort_by_key(|(name, _)| std::cmp::Reverse(name.len()));
    let mut jids = Vec::new();
    for (name, jid) in people {
        let (from, user) = (format!("@{name}"), jid.split(['@', ':']).next().unwrap_or_default());
        if text.contains(&from) && !user.is_empty() {
            text = text.replace(&from, &format!("@{user}"));
            jids.push(bare(jid));
        }
    }
    (text, jids)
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
        v.kind = "poll";
        v.text = p.name.clone().unwrap_or_default();
        v.ask = Some(Ask {
            options: p.options.iter().filter_map(|o| o.option_name.clone()).collect(),
            many: p.selectable_options_count != Some(1),
            end: p.end_time.filter(|t| *t > 0).map(|t| seconds(t) * 1000),
            ..Ask::default()
        });
    } else {
        let e = base.event_message.as_option()?;
        v.kind = "event";
        v.text = e.name.clone().unwrap_or_default();
        let place = e.location.as_option().and_then(|l| l.name.clone().or_else(|| l.address.clone()));
        let when = |t: Option<i64>| t.filter(|t| *t > 0).map(|t| seconds(t) * 1000);
        v.ask = Some(Ask {
            options: ANSWERS.map(String::from).to_vec(),
            many: false,
            start: when(e.start_time),
            end: when(e.end_time),
            place: place.filter(|p| !p.is_empty()),
            about: e.description.clone().filter(|d| !d.is_empty()),
            link: e.join_link.clone().filter(|l| l.starts_with("https://")),
            canceled: e.is_canceled == Some(true),
        });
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
        return match kind {
            "poll" => format!("Poll: {text}"),
            "event" => format!("Event: {text}"),
            _ => text.to_string(),
        };
    }
    match kind {
        "poll" => "Poll",
        "event" => "Event",
        "call" => "Missed call",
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
                unread: match c.unread_count.unwrap_or(0) {
                    0 if c.marked_as_unread == Some(true) => -1,
                    n => i64::from(n),
                },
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
        for p in &c.participant {
            if let Some(l) = p.member_label.as_option() {
                s.set_tag(&c.id, &p.user_jid, l.label.as_deref().unwrap_or_default(), seconds(l.label_timestamp.unwrap_or(0)))?;
            }
        }
        for w in c.messages.iter().filter_map(|m| m.message.as_option()) {
            if let Some(id) = w.key.as_option().and_then(|k| k.id.as_ref()) {
                for r in &w.reactions {
                    let Some(by) = r.key.as_option() else { continue };
                    let who = (by.from_me != Some(true)).then(|| by.participant.as_ref().or(by.remote_jid.as_ref()).unwrap_or(&c.id).as_str());
                    s.react(&c.id, id, who, r.text.as_deref().unwrap_or_default(), r.sender_timestamp_ms.unwrap_or(0))?;
                }
            }
            let (Some(key), Some(m)) = (w.key.as_option(), w.message.as_option()) else { continue };
            if let Some((of, on, at, secs)) = pin(m) {
                s.pin(&c.id, &of, on, at, secs)?;
            }
            let (Some(id), Some(v)) = (key.id.clone(), view(m, &[])) else { continue };
            if w.starred == Some(true) {
                s.star(&c.id, &id, true)?;
            }
            let who = |k: Option<&wa::MessageKey>| {
                let k = k?;
                Some((k.from_me != Some(true)).then(|| k.participant.clone().or_else(|| k.remote_jid.clone()).unwrap_or_else(|| c.id.clone())))
            };
            if let Some(ask) = &v.ask {
                for u in &w.poll_updates {
                    let (Some(who), Some(vote)) = (who(u.poll_update_message_key.as_option()), u.vote.as_option()) else { continue };
                    s.vote(&c.id, &id, who.as_deref(), &chosen_from(&ask.options, &vote.selected_options), u.sender_timestamp_ms.unwrap_or(0))?;
                }
                for r in &w.event_responses {
                    let (Some(who), Some(a)) = (who(r.event_response_message_key.as_option()), r.event_response_message.as_option()) else { continue };
                    s.vote(&c.id, &id, who.as_deref(), &answered(a), r.timestamp_ms.unwrap_or(0))?;
                }
            }
            // History gives the key for a poll's answers beside the message rather than in it.
            let raw = match &w.message_secret {
                Some(k) if v.ask.is_some() && secret(m).is_none() => {
                    let mut m = m.clone();
                    m.message_context_info.get_or_insert_default().message_secret = Some(k.clone());
                    m.encode_to_vec()
                }
                _ => m.encode_to_vec(),
            };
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
                    raw,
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
    fn a_poll_is_made_and_its_votes_read() {
        use whatsapp_rust::wacore::poll::{compute_option_hash, encrypt_poll_vote_with_secret};
        let ask = Ask { options: vec!["Tea".into(), " Coffee ".into(), "".into()], ..Ask::default() };
        let m = question("Drink?", &ask).unwrap();
        let v = view(&m, &[]).unwrap();
        let options = v.ask.unwrap().options;
        assert_eq!((v.kind, v.text.as_str(), &options[..]), ("poll", "Drink?", &["Tea".to_string(), "Coffee".into()][..]));
        let (payload, iv) = encrypt_poll_vote_with_secret(&[compute_option_hash("Coffee").to_vec()], secret(&m).unwrap(), "P1", "1@lid", "2@lid").unwrap();
        let a = Answer { id: "P1", payload: &payload, iv: &iv, at: 0 };
        let (by_pn, by_both) = (vec!["1@s.whatsapp.net".to_string()], vec!["1@s.whatsapp.net".to_string(), "1@lid".into()]);
        assert_eq!(picks(&m, &a, &by_both, &["2@lid".into()], &options), Some(vec!["Coffee".into()]));
        assert_eq!(picks(&m, &a, &by_pn, &["2@lid".into()], &options), None);
        assert!(question("Drink?", &Ask { options: vec!["Tea".into(), "Tea".into()], ..Ask::default() }).is_err());
        let e = view(&question("Launch", &Ask { start: Some(5000), place: Some("Office".into()), ..Ask::default() }).unwrap(), &[]).unwrap();
        assert_eq!((e.kind, e.ask.as_ref().unwrap().start, e.ask.unwrap().place.as_deref()), ("event", Some(5000), Some("Office")));
    }

    #[test]
    fn mentions_go_out_as_numbers() {
        let people = [("Ann".to_string(), "11111@lid".to_string()), ("Anna B".into(), "22222:3@lid".into()), ("Gone".into(), "3@lid".into())];
        assert_eq!(mention("@Anna B and @Ann".into(), &people), ("@22222 and @11111".into(), vec!["22222@lid".into(), "11111@lid".into()]));
    }

    #[test]
    fn a_reply_and_a_reaction_say_which_message() {
        let c = with(|c: &mut wa::ContextInfo| {
            c.stanza_id = Some("A1".into());
            c.quoted_message = MessageField::some(wa::Message::text("before"));
        });
        assert_eq!(answers(&wa::Message::text_with_context("after", c)), Some((None, "A1".into())));
        assert_eq!(answers(&wa::Message::text("x")), None);
        let mut m = wa::Message::default();
        m.reaction_message = MessageField::some(with(|r: &mut wa::message::ReactionMessage| {
            r.key = MessageField::some(with(|k: &mut wa::MessageKey| k.id = Some("A1".into())));
            r.text = Some("👍".into());
            r.sender_timestamp_ms = Some(5);
        }));
        assert_eq!(reaction(&m), Some(("A1".into(), "👍".into(), 5)));
        assert!(view(&m, &[]).is_none());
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
