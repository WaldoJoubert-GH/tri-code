// The linked WhatsApp accounts (src-tauri/src/whatsapp): the app's, whichever project's window shows
// them. They connect when a WhatsApp Window first opens and stay connected until the app quits.

import { batch, createSignal } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { PROFILE_COLORS, type Project, addTab, app, focusTab } from "../../shared/state/state";
import { appFocused } from "../../shared/screens";
import { notifyAbout, onNotifyClick } from "../signals";
import type { Voice } from "./voice";
import { type Account, type Accounts, type Ask, type Chat, type Doing, type Member, type Msg, type Presence, type Status, accountOf, isUnread } from "./whatsappdata";

/** Messages in a page of a chat (`PAGE` in mod.rs). */
const PAGE = 60;

/** Why the accounts couldn't be opened at all. */
export const [failed, setFailed] = createSignal<string | null>(null);
/** The PIN over hidden messages: whether there is one, whether it is needed now, and the minutes
 *  without use after which it is needed again. */
export const [lock, setLock] = createSignal({ pin: false, locked: false, relock: 5 });
/** Whether people see when the user is online and typing. */
export const [online, setOnline] = createSignal(true);
const [wa, setWa] = createStore<{ accounts: Account[]; chats: Chat[]; msgs: Record<string, Msg[]>; all: Record<string, boolean> }>({ accounts: [], chats: [], msgs: {}, all: {} });
export { wa };

export const accountById = (id: string | null) => wa.accounts.find((a) => a.id === id);
/** A chat's messages need the PIN now. */
export const hiddenChat = (chat: string | null) => !!chat && lock().locked && !!accountById(accountOf(chat))?.hide;

export const chatById = (id: string | null) => wa.chats.find((c) => c.id === id);
/** Unread chats that aren't muted or archived, for the title bar. */
export const unreadChats = () => wa.chats.filter((c) => isUnread(c) && !c.muted && !c.archived).length;

/** Text typed but not sent, by chat. */
export const [drafts, setDrafts] = createStore<Record<string, string>>({});

export const errorText = (e: unknown) => String(e).replace(/^Error: /, "");

/** Open or focus the project's WhatsApp Window. */
export function openWhatsAppPanel(project: Project): string {
  const existing = project.tabs.find((t) => t.kind === "whatsapp");
  const id = existing?.id ?? addTab(project.id, "whatsapp");
  focusTab(project.id, id);
  return id;
}

// ── keeping up ──────────────────────────────────────────────────────

/** Chats on screen, by window: no alert for a message the user is looking at. */
const looking = new Map<string, { projectId: string; chat: string | null }>();
export function lookAt(tabId: string, projectId: string, chat: string | null) {
  looking.set(tabId, { projectId, chat });
  if (chat) present();
}
export const lookAway = (tabId: string) => void looking.delete(tabId);

// ── who is online and typing ────────────────────────────────────────

/** The user stops showing as online after this long without use. */
const AWAY = 3 * 60_000;
/** What WhatsApp was last told, so it is told again only when that changes. */
let told = "";
/** Show the user as online in the account of the chat they are at, as WhatsApp Web does. */
function present() {
  const chat = appFocused() && Date.now() - used < AWAY ? [...looking.values()].find((l) => l.chat)?.chat : undefined;
  const phase = chat && accountById(accountOf(chat))?.status.phase;
  const now = chat && phase === "online" && online() && !hiddenChat(chat) ? chat : "";
  const say = `${now}\n${phase}\n${online()}`;
  if (say === told) return;
  told = say;
  invoke<void>("wa_present", { chat: now || null }).catch((e) => console.warn("couldn't say who is online:", e));
}

/** By chat: who is typing there. */
const [doing, setDoing] = createStore<Record<string, Doing[] | undefined>>({});
/** By a person's chat: whether they are online, once WhatsApp says. */
const [presence, setPresence] = createStore<Record<string, Presence | undefined>>({});
export { doing, presence };
const ends = new Map<string, number>();
function heard(e: { chat: string; who: string; doing: "typing" | "recording" | "" }) {
  const key = `${e.chat}\n${e.who}`;
  const others = (l: Doing[] | undefined) => (l ?? []).filter((d) => d.who !== e.who);
  clearTimeout(ends.get(key));
  ends.delete(key);
  setDoing(e.chat, (l) => (e.doing ? [...others(l), { who: e.who, doing: e.doing }] : others(l)));
  // The word that they stopped can get lost.
  if (e.doing) ends.set(key, window.setTimeout(() => { ends.delete(key); setDoing(e.chat, others); }, 25_000));
}

let saying = { chat: "", doing: "", at: 0 };
let quiet: number | undefined;
/** Say in `chat` that the user is typing or recording, or stopped (""). WhatsApp forgets it after a
 *  while, so it is said again as long as it goes on. */
export function sayDoing(chat: string, what: "typing" | "recording" | "") {
  clearTimeout(quiet);
  if (what === "typing") quiet = window.setTimeout(() => sayDoing(chat, ""), 5000);
  if (!online() || accountById(accountOf(chat))?.status.phase !== "online") return;
  const same = saying.chat === chat && saying.doing === what;
  if (same && (!what || Date.now() - saying.at < 8000)) return;
  if (!what && saying.chat !== chat) return;
  saying = { chat, doing: what, at: Date.now() };
  invoke<void>("wa_typing", { chat, doing: what }).catch(() => {});
}

const stale = new Set<string>();
let everything = false;
/** Counts what takes messages away (a lock, an unlinked account): what was asked for before is dropped. */
let gone = 0;
let timer: number | undefined;
let reading = false;

/** Read the changed chats again, together: a sync or a busy group says so many times a second. */
function later(chat: string | null) {
  if (chat) stale.add(chat);
  else everything = true;
  timer ??= window.setTimeout(() => void refresh(), 80);
}

/** Counts the times the chats were read again. */
const [readAgain, setRead] = createSignal(0);
export { readAgain };

async function refresh() {
  timer = undefined;
  if (reading) return void (timer = window.setTimeout(() => void refresh(), 80));
  reading = true;
  const ids = Object.keys(wa.msgs).filter((id) => everything || stale.has(id));
  stale.clear();
  everything = false;
  const asked = gone;
  try {
    const [chats, ...lists] = await Promise.all([
      invoke<Chat[]>("wa_chats"),
      // As much as is showing, and room for what's new.
      ...ids.map((id) => invoke<Msg[]>("wa_messages", { chat: id, before: null, limit: Math.max(PAGE, wa.msgs[id].length + 20) })),
    ]);
    if (asked !== gone) return later(null);
    batch(() => {
      setWa("chats", reconcile(chats, { key: "id" }));
      ids.forEach((id, i) => {
        // The room left over holds older messages, which are for scrolling up to: put above the ones
        // on screen, they would push those down. A chat shown from its start takes them all, as the
        // history may only just have arrived.
        const from = wa.all[id] ? 0 : lists[i].findIndex((m) => m.id === wa.msgs[id][0]?.id);
        setWa("msgs", id, reconcile(lists[i].slice(Math.max(0, from)), { key: "id" }));
      });
      setRead((n) => n + 1);
    });
    ids.forEach(loadPins);
  } catch (e) {
    console.warn("couldn't read the WhatsApp chats:", e);
  } finally {
    reading = false;
  }
}

/** What the accounts are now. Messages that mustn't be shown any more are let go of. */
function took(a: Accounts) {
  batch(() => {
    setWa("accounts", reconcile(a.accounts, { key: "id" }));
    if (lock().locked && !a.locked) used = Date.now();
    setLock({ pin: a.pin, locked: a.locked, relock: a.relock });
    setOnline(a.online);
    const kept = (id: string) => !!accountById(accountOf(id)) && !hiddenChat(id);
    for (const id of Object.keys(wa.msgs)) {
      if (kept(id)) continue;
      setWa("msgs", id, undefined!);
      setWa("all", id, undefined!);
      setPins(id, undefined);
    }
    for (const [key, url] of files) {
      if (kept(key)) continue;
      files.delete(key);
      url.then(URL.revokeObjectURL, () => {});
    }
  });
  gone++;
}

let used = Date.now();
/** The user is at a WhatsApp Window: the messages stay open. */
export const inUse = () => void (used = Date.now());

let started: Promise<void> | undefined;
let listening: Promise<unknown> | undefined;

/** Hear the accounts and connect them. Later calls do nothing, unless it failed. */
export function startWhatsApp(): Promise<void> {
  return (started ??= (async () => {
    setFailed(null);
    await (listening ??= Promise.all([
      listen<{ account: string; status: Status }>("wa:status", (e) => setWa("accounts", (a) => a.id === e.payload.account, "status", e.payload.status)),
      listen<Accounts>("wa:accounts", (e) => took(e.payload)),
      listen<string | null>("wa:changed", (e) => later(e.payload)),
      listen<Parameters<typeof heard>[0]>("wa:typing", (e) => heard(e.payload)),
      listen<{ chat: string } & Presence>("wa:presence", (e) => setPresence(e.payload.chat, { online: e.payload.online, seen: e.payload.seen })),
      listen<string>("wa:picture", (e) => setPictures(e.payload, undefined)),
      listen<{ chat: string; name: string; text: string }>("wa:message", (e) => {
        const at = [...looking];
        if (!at.length || (appFocused() && at.some(([, l]) => l.chat === e.payload.chat))) return;
        if (app.notify.dnd || !app.notify.desktop) return;
        notifyAbout(at[0][1].projectId, at[0][0], e.payload.chat, e.payload.name, e.payload.text);
      }),
    ]).then(() => {
      setInterval(() => {
        present();
        const l = lock();
        if (l.pin && !l.locked && Date.now() - used > l.relock * 60_000) void lockNow().catch((e) => console.warn("couldn't lock WhatsApp:", e));
      }, 5000);
    }));
    await invoke<void>("wa_open");
    later(null);
  })().catch((e) => {
    started = undefined;
    setFailed(/not found/i.test(String(e)) ? "This build of tri-code was made without WhatsApp." : errorText(e));
  }));
}

/** The chat of the alert that was clicked, for its window to open. */
export const [wanted, setWanted] = createSignal<{ tabId: string; chat: string } | null>(null);
onNotifyClick((tabId, chat) => setWanted({ tabId, chat }));

/** Connect anew, or show a code to link with: a QR code, or one to type for `phone`. */
export const connect = (account: string, phone?: string) => invoke<void>("wa_start", { account, phone: phone ?? null });
export const retry = (account: string) => invoke<void>("wa_retry", { account });

// ── the accounts and their PIN ──────────────────────────────────────

/** The accounts dialog, over the whole app. */
export const [accountsOpen, setAccountsOpen] = createSignal(false);
export const closeAccounts = () => setAccountsOpen(false);

/** Start linking another account; the windows show its code (`toLink`). */
export async function addAccount(): Promise<void> {
  const n = wa.accounts.length;
  const color = PROFILE_COLORS.find((c) => !wa.accounts.some((a) => a.color === c)) ?? PROFILE_COLORS[0];
  const id = await invoke<string>("wa_account_add", { name: n === 1 ? "Work" : `Account ${n + 1}`, icon: n === 1 ? "briefcase" : "message-circle", color });
  // A failure shows through the status.
  await connect(id).catch(() => {});
}
export const editAccount = (a: Account, patch: Partial<Pick<Account, "name" | "icon" | "color" | "hide">>) =>
  invoke<void>("wa_account_set", { account: a.id, name: a.name, icon: a.icon, color: a.color, hide: a.hide, ...patch });
/** Unlink it, and delete its chats here. */
export const removeAccount = (id: string) => invoke<void>("wa_account_remove", { account: id });

/** Set the PIN and hide `account`'s messages behind it, or change it from `current`. */
export const setPin = (pin: string, current: string | null, account: string | null) => invoke<void>("wa_pin_set", { pin, current, account });
export const lockNow = () => invoke<void>("wa_lock");
export const showOnline = (on: boolean) => invoke<void>("wa_online", { on });
export const setRelock = (minutes: number) => invoke<void>("wa_relock", { minutes });
/** Show the hidden messages. Returns what is wrong with the PIN, else "". */
export const tryPin = (pin: string): Promise<string> => invoke<void>("wa_unlock", { pin }).then(() => "", errorText);

// ── a chat ──────────────────────────────────────────────────────────

export async function loadChat(id: string): Promise<void> {
  if (wa.msgs[id] || hiddenChat(id)) return;
  const asked = gone;
  const list = await invoke<Msg[]>("wa_messages", { chat: id, before: null, limit: PAGE });
  if (asked !== gone) return loadChat(id);
  batch(() => {
    setWa("msgs", id, list);
    setWa("all", id, list.length < PAGE);
  });
  loadPins(id);
}

/** By chat: its pinned messages, the last one pinned first. */
const [pins, setPins] = createStore<Record<string, Msg[] | undefined>>({});
export { pins };
function loadPins(id: string) {
  const asked = gone;
  invoke<Msg[]>("wa_pinned", { chat: id }).then((l) => asked === gone && setPins(id, l), () => {});
}
/** Every account's starred messages, newest first. */
export const starred = () => invoke<Msg[]>("wa_starred");

const older = new Map<string, Promise<boolean>>();
/** Put the page before the oldest message in front of it. False when there was nothing to add. */
export async function loadOlder(id: string, limit = PAGE): Promise<boolean> {
  if (older.has(id)) return false;
  const run = addOlder(id, limit).finally(() => older.delete(id));
  older.set(id, run);
  return run;
}
async function addOlder(id: string, limit: number): Promise<boolean> {
  const first = wa.msgs[id]?.[0];
  if (!first || wa.all[id]) return false;
  const asked = gone;
  const page = await invoke<Msg[]>("wa_messages", { chat: id, before: [first.at, first.seq], limit });
  if (asked !== gone) return false;
  batch(() => {
    const have = new Set(wa.msgs[id].map((m) => m.id));
    setWa("msgs", id, (l) => [...page.filter((m) => !have.has(m.id)), ...l]);
    if (page.length < limit) setWa("all", id, true);
  });
  return page.length > 0;
}

/** How far back a reply's original is looked for. */
const FAR = 4000;
/** Load `chat` back to a message. False when it is too far back, or not kept here. */
export async function loadTo(chat: string, id: string): Promise<boolean> {
  await loadChat(chat);
  // A page that scrolling asked for comes first.
  await older.get(chat)?.catch(() => false);
  const here = () => !!wa.msgs[chat]?.some((m) => m.id === id);
  while (!here() && (wa.msgs[chat]?.length ?? FAR) < FAR && (await loadOlder(chat, 500)));
  return here();
}
/** Where the message that `m` answers is, or null when it isn't kept here. */
export const answered = (m: Msg) => invoke<[chat: string, id: string] | null>("wa_answered", { chat: m.chat, id: m.id });
/** React to a message; an empty `emoji` takes it back. */
export const react = (m: Msg, emoji: string) => invoke<void>("wa_react", { chat: m.chat, id: m.id, emoji });

export const editMessage = (m: Msg, text: string, mentions: Mentions) => invoke<void>("wa_edit", { chat: m.chat, id: m.id, text, mentions });
export const deleteMessage = (m: Msg, everyone: boolean) => invoke<void>("wa_delete", { chat: m.chat, id: m.id, everyone });
export const star = (m: Msg, on: boolean) => invoke<void>("wa_star", { chat: m.chat, id: m.id, on });
/** Pin it in its chat for everyone for 1, 7 or 30 days, or unpin it (0). */
export const pin = (m: Msg, days: number) => invoke<void>("wa_pin", { chat: m.chat, id: m.id, days });
/** All that is chosen now in a poll, or the answer to an event. */
export const vote = (m: Msg, picks: string[]) => invoke<void>("wa_vote", { chat: m.chat, id: m.id, picks });
export const sendAsk = (chat: string, name: string, ask: Ask) => invoke<Msg>("wa_ask", { chat, name, ask });
/** Change a chat on all the user's devices: 0 or 1, or for `mute` -1 for always or until when. */
export const setChat = (chat: string, what: "pin" | "archive" | "unread" | "mute", value: number) => invoke<void>("wa_chat_set", { chat, what, value });

const heardNotes = new Set<string>();
/** Tell whoever sent a voice note that it was played, once. */
export function played(m: Msg) {
  const key = `${m.chat}\n${m.id}`;
  if (m.me || m.kind !== "voice" || heardNotes.has(key)) return;
  heardNotes.add(key);
  invoke<void>("wa_played", { chat: m.chat, id: m.id }).catch(() => heardNotes.delete(key));
}
export function sendVoice(chat: string, v: Voice, quote: string | null) {
  let data = "";
  for (let i = 0; i < v.ogg.length; i += 0x8000) data += String.fromCharCode(...v.ogg.subarray(i, i + 0x8000));
  return invoke<Msg>("wa_send_voice", { chat, data: btoa(data), secs: v.secs, wave: v.wave, quote });
}

/** The people in each group opened since the app started, for its tags and mentions. */
const [members, setMembers] = createStore<Record<string, Member[] | undefined>>({});
export { members };
const counting = new Set<string>();
export function wantMembers(chat: string): void {
  if (members[chat] || counting.has(chat)) return;
  counting.add(chat);
  invoke<Member[]>("wa_members", { chat })
    .then((m) => setMembers(chat, m))
    .catch((e) => console.warn("couldn't get the group's members:", e))
    .finally(() => counting.delete(chat));
}

/** `mentions`: the name written after each @, and the address it stands for. */
type Mentions = [name: string, jid: string][];
export const sendMessage = (chat: string, text: string, quote: string | null, mentions: Mentions) => invoke<Msg>("wa_send", { chat, text, quote, mentions });
export const sendFile = (chat: string, path: string, caption: string, quote: string | null, mentions: Mentions) => invoke<Msg>("wa_send_file", { chat, path, caption, quote, mentions });
export const resend = (m: Msg) => invoke<void>("wa_resend", { chat: m.chat, id: m.id });
export const markRead = (chat: string) => invoke<void>("wa_read", { chat });
export const saveFile = (m: Msg, to: string) => invoke<void>("wa_save", { chat: m.chat, id: m.id, to });

// ── profile pictures ────────────────────────────────────────────────

/** By address: the picture as a data: URL, or null for none (or one kept private). Unset until asked for. */
const [pictures, setPictures] = createStore<Record<string, string | null | undefined>>({});
export { pictures };
const asking = new Set<string>();

/** Ask for a person's or group's picture, once. Without a connection it is asked for again later. */
export function wantPicture(jid: string): void {
  if (pictures[jid] !== undefined || asking.has(jid)) return;
  asking.add(jid);
  invoke<string | null>("wa_picture", { jid })
    .then((p) => setPictures(jid, p))
    .catch((e) => console.warn("couldn't get a profile picture:", e))
    .finally(() => asking.delete(jid));
}

// ── photos, videos and voice notes ──────────────────────────────────

/** Fetched files as blob: URLs, newest last. Kept in memory only, so nothing of a chat is left
 *  lying around on disk. */
const files = new Map<string, Promise<string>>();
const MAX_FILES = 80;

export function fileUrl(m: Msg): Promise<string> {
  const key = `${m.chat}\n${m.id}`;
  let p = files.get(key);
  if (p) files.delete(key);
  else {
    const type = m.kind === "video" ? "video/mp4" : m.kind === "voice" ? "audio/ogg" : "";
    p = invoke<ArrayBuffer>("wa_media", { chat: m.chat, id: m.id }).then((b) => URL.createObjectURL(new Blob([b], { type })));
    p.catch(() => files.delete(key));
  }
  files.set(key, p);
  if (files.size > MAX_FILES) {
    const [old, url] = files.entries().next().value!;
    files.delete(old);
    url.then(URL.revokeObjectURL, () => {});
  }
  return p;
}
