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

/** An account linked here (`Shown` in mod.rs). */
export type Account = {
  id: string;
  name: string;
  /** A lucide icon. */
  icon: string;
  /** One of PROFILE_COLORS, or #rrggbb. */
  color: string;
  /** Its messages need the PIN. */
  hide: boolean;
  /** It has been linked, if only once. */
  linked: boolean;
  number: string | null;
  status: Status;
};
/** `online`: people see when the user is online and typing, and the user sees it of them. */
export type Accounts = { accounts: Account[]; pin: boolean; locked: boolean; relock: number; online: boolean };

/** Chats and people carry their account in front: `work/123@g.us`. */
export const accountOf = (id: string): string => id.slice(0, id.indexOf("/"));

/** Connected, or trying to be: its chats are worth showing. */
export const usable = (s: Status): boolean => ["connecting", "online", "offline"].includes(s.phase);
/** The phone has just linked it, so there is no more code to show. */
export const arrived = (s: Status): boolean => s.phase === "online" || s.syncing !== null;

/** The account to show the linking screen for, if any: one being added, one being linked again, or the
 *  first when none can be used. */
export function toLink(accounts: Account[], again: string | null): Account | undefined {
  const busy = (a: Account | undefined) => (a && !arrived(a.status) ? a : undefined);
  const added = accounts.some((a) => a.linked) ? accounts.find((a) => !a.linked) : undefined;
  return busy(added) ?? busy(accounts.find((a) => a.id === again)) ?? (accounts.some((a) => usable(a.status)) ? undefined : accounts.find((a) => a.status.phase !== "off"));
}

/** An account's colour as a CSS value. */
export const colorOf = (color: string): string => (color.startsWith("#") ? color : `var(--p-${color})`);

export type Kind = "hidden" | "text" | "image" | "video" | "voice" | "audio" | "file" | "sticker" | "poll" | "event" | "call" | "other" | "deleted";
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
  /** The writer's tag in the group. */
  tag: string | null;
  /** The people `text` mentions, as it names them after an @. */
  mentions: string[];
  reactions: Reaction[];
  starred: boolean;
  /** Pinned in the chat, for everyone. */
  pinned: boolean;
  ask: Asked | null;
};
/** What a poll or an event asks (`Ask` in store.rs). Times are Unix ms. */
export type Ask = { options: string[]; many: boolean; start: number | null; end: number | null; place: string | null; about: string | null; link: string | null; canceled: boolean };
export type Asked = Ask & { choices: { name: string; who: string[]; me: boolean }[] };
/** One emoji under a message, and who chose it ("You" for the user). */
export type Reaction = { emoji: string; who: string[]; me: boolean };
/** Someone in a group. `jid` is how a mention addresses them. */
export type Member = { id: string; jid: string; name: string; tag: string | null; admin: boolean };
export type Chat = {
  id: string;
  name: string;
  group: boolean;
  members: number | null;
  /** -1: marked unread by hand. */
  unread: number;
  muted: boolean;
  archived: boolean;
  pinned: boolean;
  last: Msg | null;
};

/** Where a sent message has got to (`store.rs`). */
export const FAILED = 0, WAITING = 1, SENT = 2, DELIVERED = 3, READ = 4;

export const isUnread = (c: Chat): boolean => c.unread !== 0;

const KIND_TEXT: Partial<Record<Kind, string>> = {
  image: "Photo", video: "Video", voice: "Voice message", audio: "Audio", sticker: "Sticker", deleted: "This message was deleted", hidden: "Message hidden", poll: "Poll", event: "Event", call: "Missed call",
};

/** A message in one line: its text, else what it is. */
export const said = (m: Pick<Msg, "kind" | "text" | "file">): string =>
  (m.text && (m.kind === "poll" || m.kind === "event") ? `${KIND_TEXT[m.kind]}: ${m.text}` : m.text) || (m.kind === "file" ? m.file || "File" : KIND_TEXT[m.kind] ?? "Message");

/** Nothing to answer, react to or star. */
export const inert = (m: Msg): boolean => ["deleted", "call", "hidden"].includes(m.kind);

/** WhatsApp takes an edit for 15 minutes, and a deletion for everyone for about two and a half days. */
export const canEdit = (m: Msg, now = Date.now()): boolean => m.me && m.kind === "text" && m.status >= SENT && now - m.at < 15 * 60_000;
export const canRevoke = (m: Msg, admin: boolean, now = Date.now()): boolean =>
  !inert(m) && (m.me ? m.status >= SENT && now - m.at < 60 * 3_600_000 : admin);

/** What someone is doing in a chat right now. */
export type Doing = { who: string; doing: "typing" | "recording" };
export function doingText(l: Doing[] | undefined, group: boolean): string {
  if (!l?.length) return "";
  const what = l.every((d) => d.doing === "recording") ? "recording…" : "typing…";
  if (!group) return what;
  return l.length === 1 ? `${l[0].who} is ${what}` : `${l[0].who} and ${l.length - 1} more are ${what}`;
}
export type Presence = { online: boolean; seen: number | null };
export function presenceText(p: Presence | undefined, now = Date.now()): string {
  if (!p) return "";
  if (p.online) return "online";
  if (!p.seen) return "";
  const day = dayOf(p.seen, now);
  return `last seen ${day === "Today" || day === "Yesterday" ? day.toLowerCase() : day} at ${timeOf(p.seen)}`;
}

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

/** When an event is. */
export function spanOf(start: number, end: number | null, now = Date.now()): string {
  const on = (t: number) => {
    const ahead = daysAgo(t, now);
    const day = ahead === 0 ? "Today" : ahead === -1 ? "Tomorrow" : new Date(t).toLocaleDateString("en", { weekday: "short", day: "numeric", month: "short", ...(new Date(t).getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }) });
    return `${day} at ${timeOf(t)}`;
  };
  if (!end) return on(start);
  return `${on(start)} to ${midnight(start) === midnight(end) ? timeOf(end) : on(end)}`;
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
  return !s || `${c.name} ${c.last && c.last.kind !== "hidden" ? said(c.last) : ""}`.toLowerCase().includes(s);
};

export type Part = { text: string; as?: "b" | "i" | "s" | "code" | "at"; url?: string };

const MARK: Record<string, Part["as"]> = { "*": "b", _: "i", "~": "s" };
const TOKEN = /```([\s\S]+?)```|`([^`\n]+)`|(https?:\/\/[^\s<>"]+)|(?<![\p{L}\p{N}])([*_~])(?=\S)([^\n]*?\S)\4(?![\p{L}\p{N}])/gu;

/** A message's text as links, @mentions of `names`, WhatsApp's own *bold* _italic_ ~struck~ `code`,
 *  and plain text. */
export function partsOf(text: string, names: string[] = []): Part[] {
  const out: Part[] = [];
  let at = 0;
  const ats = [...names].sort((a, b) => b.length - a.length).map((n) => `@${n}`);
  function plain(to: number) {
    for (let from = at, i = at; i <= to; i++) {
      const hit = i < to && text[i] === "@" ? ats.find((a) => text.startsWith(a, i) && i + a.length <= to) : undefined;
      if ((hit || i === to) && i > from) out.push({ text: text.slice(from, i) });
      if (!hit) continue;
      out.push({ text: hit, as: "at" });
      from = i + hit.length;
      i = from - 1;
    }
  }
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

/** The @ being typed just before `caret`: where it starts, and what follows it. */
export function mentionAt(text: string, caret: number): { from: number; q: string } | null {
  const m = /(?:^|[\s(])@([^\s@]*)$/.exec(text.slice(0, caret));
  return m ? { from: caret - m[1].length - 1, q: m[1].toLowerCase() } : null;
}

/** Members to offer for it: a word of their name, or their number, starts with what was typed. */
export const mentionable = (members: Member[], q: string): Member[] =>
  members.filter((m) => `${m.name} ${m.tag ?? ""}`.toLowerCase().split(/[\s+]+/).some((w) => w.startsWith(q))).slice(0, 6);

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
