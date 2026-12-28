// The pure parts of the WhatsApp Window: what src-tauri/src/whatsapp sends, and how it is worded.

export type Phase = "off" | "linking" | "ended" | "connecting" | "online" | "offline";
export type Status = {
  phase: Phase;
  /** The QR code to scan, as SVG. */
  qr: string | null;
  /** The code to type on the phone. */
  code: string | null;
  error: string | null;
  /** How much of the history has arrived, in percent, while it is arriving. */
  syncing: number | null;
};

export type Kind = "text" | "image" | "video" | "voice" | "audio" | "file" | "sticker" | "other" | "deleted";
export type Msg = {
  id: string;
  chat: string;
  seq: number;
  me: boolean;
  who: string;
  /** Their address, for their picture. */
  from: string;
  /** Unix ms. */
  at: number;
  kind: Kind;
  text: string;
  file: string | null;
  size: number | null;
  secs: number | null;
  width: number | null;
  height: number | null;
  thumb: string | null;
  quote: { who: string; text: string } | null;
  status: number;
  edited: boolean;
};
export type Chat = {
  id: string;
  name: string;
  group: boolean;
  members: number | null;
  unread: number;
  muted: boolean;
  archived: boolean;
  pinned: boolean;
  last: Msg | null;
};

/** Where a sent message has got to (`store.rs`). */
export const FAILED = 0, WAITING = 1, SENT = 2, DELIVERED = 3, READ = 4;

const KIND_TEXT: Partial<Record<Kind, string>> = {
  image: "Photo", video: "Video", voice: "Voice message", audio: "Audio", sticker: "Sticker", deleted: "This message was deleted",
};

/** A message in one line: its text, else what it is. */
export const said = (m: Pick<Msg, "kind" | "text" | "file">): string =>
  m.text || (m.kind === "file" ? m.file || "File" : KIND_TEXT[m.kind] ?? "Message");

/** The letters on a chat's tile. */
export function initials(name: string): string {
  const words = name.split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}]/gu, "")).filter(Boolean);
  return words.slice(0, 2).map((w) => [...w][0]).join("").toUpperCase() || "?";
}

/** A name's own hue. */
export const hueOf = (s: string): number => [...s].reduce((a, c) => (a * 31 + c.codePointAt(0)!) % 360, 7);

const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
export const timeOf = (at: number): string => clock.format(at);

const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0);
const daysAgo = (at: number, now: number) => Math.round((midnight(now) - midnight(at)) / 86_400_000);

/** The day over a stretch of messages: "Today", "Yesterday", a weekday, then a date. */
export function dayOf(at: number, now = Date.now()): string {
  const n = daysAgo(at, now);
  if (n <= 0) return "Today";
  if (n === 1) return "Yesterday";
  const d = new Date(at);
  if (n < 7) return d.toLocaleDateString("en", { weekday: "long" });
  return d.toLocaleDateString("en", { day: "numeric", month: "long", ...(d.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }) });
}

/** When a chat last had a message: the time today, else the day. */
export function whenOf(at: number, now = Date.now()): string {
  const n = daysAgo(at, now);
  if (n <= 0) return timeOf(at);
  return n < 7 ? dayOf(at, now) : new Date(at).toLocaleDateString("en", { day: "numeric", month: "short" });
}

export const lengthOf = (secs: number): string => `${Math.floor(secs / 60)}:${String(Math.round(secs % 60)).padStart(2, "0")}`;
export const sizeOf = (bytes: number): string =>
  bytes < 1000 ? `${bytes} B` : bytes < 1e6 ? `${Math.round(bytes / 1e3)} KB` : `${(bytes / 1e6).toFixed(1)} MB`;

/** What a message needs around it: the day over it, and whether it carries on the one before. */
export function placeOf(m: Msg, before: Msg | undefined): { day: boolean; cont: boolean } {
  const day = !before || midnight(before.at) !== midnight(m.at);
  return { day, cont: !day && before!.me === m.me && before!.who === m.who };
}

/** The first message that hasn't been read, of `unread` from other people. */
export const firstUnread = (msgs: Msg[], unread: number): string | undefined =>
  unread > 0 ? msgs.filter((m) => !m.me).slice(-unread)[0]?.id : undefined;

export const matches = (c: Chat, q: string): boolean => {
  const s = q.trim().toLowerCase();
  return !s || `${c.name} ${c.last ? said(c.last) : ""}`.toLowerCase().includes(s);
};

export type Part = { text: string; as?: "b" | "i" | "s" | "code"; url?: string };

const MARK: Record<string, Part["as"]> = { "*": "b", _: "i", "~": "s" };
const TOKEN = /```([\s\S]+?)```|`([^`\n]+)`|(https?:\/\/[^\s<>"]+)|(?<![\p{L}\p{N}])([*_~])(?=\S)([^\n]*?\S)\4(?![\p{L}\p{N}])/gu;

/** A message's text as links, WhatsApp's own *bold* _italic_ ~struck~ `code`, and plain text. */
export function partsOf(text: string): Part[] {
  const out: Part[] = [];
  let at = 0;
  const plain = (to: number) => to > at && out.push({ text: text.slice(at, to) });
  for (const m of text.matchAll(TOKEN)) {
    plain(m.index);
    at = m.index + m[0].length;
    if (m[3]) {
      // Punctuation after a link belongs to the sentence.
      const url = m[3].replace(/[.,;:!?'")\]*_~]+$/, "");
      at -= m[3].length - url.length;
      out.push({ text: url, url });
    } else if (m[4]) out.push({ text: m[5], as: MARK[m[4]] });
    else out.push({ text: m[1] ?? m[2], as: "code" });
  }
  plain(text.length);
  return out;
}

/** Without control characters: pasted into a terminal, an escape sequence in someone's message
 *  could end the paste and press Enter. */
// eslint-disable-next-line no-control-regex
const clean = (s: string) => s.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/g, " ");

/** Messages worded for an agent's prompt or an issue: who said what, marked as quoted. */
export function quoted(chat: Pick<Chat, "name" | "group">, msgs: Msg[]): string {
  const lines = msgs.map((m) => `> ${chat.group || m.me ? `${m.me ? "Me" : m.who}: ` : ""}${clean(said(m)).replace(/\n/g, "\n> ")}`);
  return `WhatsApp ${chat.group ? "messages in" : "from"} ${clean(chat.name).replace(/\n/g, " ")}:\n${lines.join("\n")}`;
}

/** An issue's title from a message: its first line, cut at a word. */
export function titleFrom(m: Msg): string {
  const line = clean(said(m)).trim().split("\n")[0];
  if (line.length <= 80) return line;
  const cut = line.slice(0, 80);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 50))}…`;
}
