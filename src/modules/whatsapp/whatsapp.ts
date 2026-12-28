// The linked WhatsApp account (src-tauri/src/whatsapp): one for the app, whichever project's window
// shows it. It connects when a WhatsApp Window first opens and stays connected until the app quits.

import { batch, createSignal } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { type Project, addTab, app, focusTab } from "../../shared/state/state";
import { appFocused } from "../../shared/screens";
import { notifyAbout } from "../signals";
import type { Chat, Msg, Status } from "./whatsappdata";

/** Messages in a page of a chat (`PAGE` in mod.rs). */
const PAGE = 60;

export const [status, setStatus] = createSignal<Status>({ phase: "off", qr: null, code: null, error: null, syncing: null });
const [wa, setWa] = createStore<{ chats: Chat[]; msgs: Record<string, Msg[]>; all: Record<string, boolean> }>({ chats: [], msgs: {}, all: {} });
export { wa };

export const chatById = (id: string | null) => wa.chats.find((c) => c.id === id);
/** Unread chats that aren't muted or archived, for the title bar. */
export const unreadChats = () => wa.chats.filter((c) => c.unread > 0 && !c.muted && !c.archived).length;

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
}
export const lookAway = (tabId: string) => void looking.delete(tabId);

const stale = new Set<string>();
let everything = false;
let timer: number | undefined;
let reading = false;

/** Read the changed chats again, together: a sync or a busy group says so many times a second. */
function later(chat: string | null) {
  if (chat) stale.add(chat);
  else everything = true;
  timer ??= window.setTimeout(() => void refresh(), 80);
}

async function refresh() {
  timer = undefined;
  if (reading) return void (timer = window.setTimeout(() => void refresh(), 80));
  reading = true;
  const ids = Object.keys(wa.msgs).filter((id) => everything || stale.has(id));
  stale.clear();
  everything = false;
  try {
    const [chats, ...lists] = await Promise.all([
      invoke<Chat[]>("wa_chats"),
      // As much as is showing, and room for what's new.
      ...ids.map((id) => invoke<Msg[]>("wa_messages", { chat: id, before: null, limit: Math.max(PAGE, wa.msgs[id].length + 20) })),
    ]);
    batch(() => {
      setWa("chats", reconcile(chats, { key: "id" }));
      ids.forEach((id, i) => {
        // The room left over holds older messages, which are for scrolling up to: put above the ones
        // on screen, they would push those down. A chat shown from its start takes them all, as the
        // history may only just have arrived.
        const from = wa.all[id] ? 0 : lists[i].findIndex((m) => m.id === wa.msgs[id][0]?.id);
        setWa("msgs", id, reconcile(lists[i].slice(Math.max(0, from)), { key: "id" }));
      });
    });
  } catch (e) {
    console.warn("couldn't read the WhatsApp chats:", e);
  } finally {
    reading = false;
  }
}

let started: Promise<void> | undefined;

/** Hear the account and connect. Later calls do nothing. */
export function startWhatsApp(): Promise<void> {
  return (started ??= (async () => {
    await Promise.all([
      listen<Status>("wa:status", (e) => setStatus(e.payload)),
      listen<string | null>("wa:changed", (e) => later(e.payload)),
      listen<string>("wa:picture", (e) => setPictures(e.payload, undefined)),
      listen<{ chat: string; name: string; text: string }>("wa:message", (e) => {
        const at = [...looking];
        if (!at.length || (appFocused() && at.some(([, l]) => l.chat === e.payload.chat))) return;
        if (app.notify.dnd || !app.notify.desktop) return;
        wanted = e.payload.chat;
        notifyAbout(at[0][1].projectId, at[0][0], e.payload.name, e.payload.text);
      }),
    ]);
    later(null);
    await connect(false);
    setStatus(await invoke<Status>("wa_status"));
  })().catch((e) => {
    const missing = /not found/i.test(String(e));
    setStatus({ phase: "ended", qr: null, code: null, error: missing ? "This build of tri-code was made without WhatsApp." : errorText(e), syncing: null });
  }));
}

/** The chat the last alert was about: what the window opens on when the alert brings it up. */
let wanted: string | null = null;
export function takeWanted(): string | null {
  const w = wanted;
  wanted = null;
  return w;
}

/** Connect, or show a code to link with: a QR code, or one to type for `phone`. */
export const connect = (again: boolean, phone?: string) => invoke<void>("wa_start", { phone: phone ?? null, again });
export const retry = () => invoke<void>("wa_retry");
export const unlink = () => invoke<void>("wa_unlink");

// ── a chat ──────────────────────────────────────────────────────────

export async function loadChat(id: string): Promise<void> {
  if (wa.msgs[id]) return;
  const list = await invoke<Msg[]>("wa_messages", { chat: id, before: null, limit: PAGE });
  batch(() => {
    setWa("msgs", id, list);
    setWa("all", id, list.length < PAGE);
  });
}

const older = new Set<string>();
/** Put the page before the oldest message in front of it. False when there was nothing to add. */
export async function loadOlder(id: string): Promise<boolean> {
  const first = wa.msgs[id]?.[0];
  if (!first || wa.all[id] || older.has(id)) return false;
  older.add(id);
  try {
    const page = await invoke<Msg[]>("wa_messages", { chat: id, before: [first.at, first.seq], limit: PAGE });
    batch(() => {
      const have = new Set(wa.msgs[id].map((m) => m.id));
      setWa("msgs", id, (l) => [...page.filter((m) => !have.has(m.id)), ...l]);
      if (page.length < PAGE) setWa("all", id, true);
    });
    return page.length > 0;
  } finally {
    older.delete(id);
  }
}

export const sendMessage = (chat: string, text: string, quote: string | null) => invoke<Msg>("wa_send", { chat, text, quote });
export const sendFile = (chat: string, path: string, caption: string, quote: string | null) => invoke<Msg>("wa_send_file", { chat, path, caption, quote });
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
