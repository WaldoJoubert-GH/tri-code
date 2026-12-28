// The WhatsApp Window (design/whatsapp.html, variant A): the chats beside the open conversation, or
// one of the two in a narrow window. Every account's chats are in one list, each marked with its
// account, with buttons to show just one (design/whatsapp-accounts.html, variant B). An account is
// linked as one of its own devices, like WhatsApp Web; until one is, the window shows the code to link
// it with. A chat whose account hides its messages asks for the PIN. whatsapp.ts keeps the chats.

import { For, Match, Show, Switch, createEffect, createMemo, createResource, createSignal, on, onCleanup, onMount, type JSX } from "solid-js";
import { open as openDialog, save } from "@tauri-apps/plugin-dialog";
import { type Project, type Tab, focusTab, space, tabName } from "../../shared/state/state";
import { appFocused, isField, onWindows } from "../../shared/screens";
import { Key } from "../../shared/keys/Keys";
import { copyText } from "../../shared/ui/clipboard";
import { type CtxItem, openCtxMenu } from "../../shared/ui/ctxmenu";
import { isEnter } from "../../shared/ui/enterkey";
import { Icon } from "../../shared/ui/lucide";
import { PinPad } from "../../shared/ui/PinPad";
import { ask, flash } from "../../shared/ui/ui";
import { agentTarget } from "../agents";
import { openExternal, openUrlInProject } from "../browser";
import { openNewIssue } from "../issues";
import { pasteText } from "../terminal";
import { AccountFields, Badge, unlinkAccount } from "./Accounts";
import { AskCard, AskForm } from "./Ask";
import { type Recording, type Voice, record } from "./voice";
import {
  accountById, accountsOpen, addAccount, answered, chatById, connect, deleteMessage, doing, drafts, editMessage, errorText, failed, fileUrl, hiddenChat, inUse, loadChat, loadOlder, loadTo, lock, lockNow, lookAt,
  lookAway, markRead, members, pictures, pin, pins, played, presence, react, readAgain, removeAccount, resend, retry, saveFile, sendFile, sendMessage, sendVoice, sayDoing, setAccountsOpen, setChat, setDrafts, setWanted, star, starred, startWhatsApp, tryPin,
  wa, wantMembers, wantPicture, wanted,
} from "./whatsapp";
import {
  type Account, type Chat, type Member, type Msg, DELIVERED, FAILED, READ, WAITING, accountOf, arrived, canEdit, canRevoke, dayOf, doingText, firstUnread, hueOf, inert, initials, isUnread, lengthOf, matches, mentionAt, mentionable, partsOf,
  placeOf, presenceText, quoted, said, sizeOf, timeOf, titleFrom, toLink, usable, whenOf,
} from "./whatsappdata";
import "./whatsapp.css";

/** Narrower than this, the window shows the chats or the conversation, not both. */
const NARROW = 640;
/** Pictures up to this size load as they are scrolled to; larger ones wait for a click. */
const AUTO_LOAD = 5e6;

/** Offered first when reacting, as in WhatsApp. */
const EMOJI = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

/** The open chat of each window, kept while its workspace is away. */
const opened = new Map<string, string>();
/** The account each window shows alone; none for all of them. */
const only = new Map<string, string>();

const problem = (what: string) => (e: unknown) => flash(`${what}: ${errorText(e)}`);

/** A person's or group's profile picture, or their initials until it is here or when they have none.
 *  Asked for once it is scrolled to, so a long list doesn't ask for everyone's at once. */
function Avatar(props: { name: string; jid: string }): JSX.Element {
  const [seen, setSeen] = createSignal(false);
  let el!: HTMLSpanElement;
  onMount(() => {
    const io = new IntersectionObserver((es) => {
      if (!es.some((e) => e.isIntersecting)) return;
      io.disconnect();
      setSeen(true);
    });
    io.observe(el);
    onCleanup(() => io.disconnect());
  });
  createEffect(() => {
    if (seen() && props.jid && pictures[props.jid] === undefined && accountById(accountOf(props.jid))?.status.phase === "online") wantPicture(props.jid);
  });
  return (
    <span class="wa-av" ref={el} style={{ "--hue": hueOf(props.name) }} aria-hidden="true">
      <Show when={pictures[props.jid]} fallback={initials(props.name)}>{(src) => <img src={src()} alt="" draggable={false} />}</Show>
    </span>
  );
}

function Tick(props: { status: number }): JSX.Element {
  return (
    <Switch fallback={<span title="Sent"><Icon name="check" size={12} /></span>}>
      <Match when={props.status === FAILED}><span class="wa-bad" title="Not sent"><Icon name="circle-alert" size={12} /></span></Match>
      <Match when={props.status === WAITING}><span title="Waiting to be sent"><Icon name="clock" size={12} /></span></Match>
      <Match when={props.status === DELIVERED}><span title="Delivered"><Icon name="check-check" size={12} /></span></Match>
      <Match when={props.status === READ}><span class="wa-seen" title="Read"><Icon name="check-check" size={12} /></span></Match>
    </Switch>
  );
}

/** A message's photo, sticker, video, voice note or file. */
function Attachment(props: { m: Msg; onOpen: (url: string) => void }): JSX.Element {
  const [url, setUrl] = createSignal<string>();
  const [state, setState] = createSignal<"idle" | "busy" | "failed">("idle");
  const [why, setWhy] = createSignal("");
  let el: HTMLElement | undefined;
  const picture = () => props.m.kind === "image" || props.m.kind === "sticker";

  async function load(): Promise<string | undefined> {
    if (url() || state() === "busy") return url();
    setState("busy");
    try {
      const u = await fileUrl(props.m);
      setUrl(u);
      setState("idle");
      return u;
    } catch (e) {
      setWhy(errorText(e));
      setState("failed");
    }
  }

  onMount(() => {
    if (!picture() || (props.m.size ?? 0) > AUTO_LOAD || !el) return;
    const seen = new IntersectionObserver((es) => {
      if (!es.some((e) => e.isIntersecting)) return;
      seen.disconnect();
      void load();
    });
    seen.observe(el);
    onCleanup(() => seen.disconnect());
  });

  async function saveAs() {
    try {
      const to = await save({ defaultPath: props.m.file ?? "file" });
      if (!to) return;
      setState("busy");
      await saveFile(props.m, to);
      flash(`saved ${to}`);
      setState("idle");
    } catch (e) {
      setWhy(errorText(e));
      setState("failed");
    }
  }

  const icon = () => (state() === "busy" ? "loader-circle" : { video: "play", voice: "mic", audio: "music", file: "file-text" }[props.m.kind as string] ?? "image");
  const label = () => (props.m.kind === "file" ? props.m.file ?? "File" : { video: "Video", voice: "Voice message", audio: "Audio" }[props.m.kind as string] ?? "Photo");
  const detail = () => [props.m.secs ? lengthOf(props.m.secs) : "", props.m.size ? sizeOf(props.m.size) : ""].filter(Boolean).join(", ");
  /** Its shape is known before it loads, so nothing jumps when it does. */
  const shape = () => (props.m.width && props.m.height ? { "aspect-ratio": `${props.m.width} / ${props.m.height}` } : undefined);

  return (
    <>
      <Show
        when={picture()}
        fallback={
          <Show
            when={url()}
            fallback={
              <button class="wa-att" onClick={() => void (props.m.kind === "file" ? saveAs() : load())} title={props.m.kind === "file" ? "Save as…" : "Play"}>
                <Icon name={icon()} size={16} class={state() === "busy" ? "wa-spin" : ""} />
                <span>{label()}<small>{detail()}</small></span>
              </button>
            }
          >
            <Show when={props.m.kind === "video"} fallback={<audio class="wa-audio" src={url()} controls autoplay onPlay={() => played(props.m)} />}>
              <video class="wa-pic" src={url()} style={shape()} controls autoplay />
            </Show>
          </Show>
        }
      >
        <button
          ref={(e) => (el = e)}
          class={props.m.kind === "sticker" ? "wa-sticker" : "wa-pic"}
          style={shape()}
          aria-label={props.m.kind === "sticker" ? "Sticker" : "Photo, open it larger"}
          onClick={async () => {
            const u = await load();
            if (u && props.m.kind === "image") props.onOpen(u);
          }}
        >
          <Show when={url() ?? props.m.thumb} fallback={<Icon name={icon()} size={18} class={state() === "busy" ? "wa-spin" : ""} />}>
            {(src) => <img src={src()} alt="" classList={{ "wa-blur": !url() }} draggable={false} />}
          </Show>
        </button>
      </Show>
      <Show when={state() === "failed"}><span class="wa-why">{why()}</span></Show>
    </>
  );
}

/** The code to link `account` with. `onCancel`: there are other accounts to go back to. */
function Linking(props: { account: Account; onCancel?: () => void }): JSX.Element {
  const status = () => props.account.status;
  const [byPhone, setByPhone] = createSignal(false);
  const [number, setNumber] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const start = async (phone?: string) => {
    if (busy()) return;
    setBusy(true);
    // A failure shows through the status.
    await connect(props.account.id, phone).catch(() => {});
    setBusy(false);
  };
  return (
    <div class="wa-link">
      <div>
        <div class="wa-qr">
          <Switch fallback={<span class="wa-wait"><Icon name="loader-circle" size={20} class="wa-spin" />Getting a code</span>}>
            <Match when={status().code}>{(c) => <output class="wa-code">{c().replace(/^(.{4})(.{4})$/, "$1-$2")}</output>}</Match>
            <Match when={status().qr}>{(q) => <div role="img" aria-label="QR code to scan with your phone" innerHTML={q()} />}</Match>
            <Match when={status().phase === "ended" && !busy()}><span class="wa-wait"><Icon name="qr-code" size={20} />{status().error ? "No code" : "The code has run out"}</span></Match>
          </Switch>
        </div>
        <div class="wa-steps">
          <h2>{props.onCancel ? (props.account.linked ? `Link ${props.account.name} again` : "Link another account") : "Link WhatsApp"}</h2>
          <AccountFields account={props.account} />
          <Show when={status().error}>{(e) => <p class="wa-err" role="alert">{e()}</p>}</Show>
          <ol>
            <li>{props.onCancel ? "Open WhatsApp on the phone with that number" : "Open WhatsApp on your phone"}</li>
            <li>Go to <b>Linked devices</b>, then <b>Link a device</b></li>
            <li>
              <Show when={status().code} fallback="Point the phone at this code">
                Choose <b>Link with phone number instead</b> and type this code
              </Show>
            </li>
          </ol>
          <Show
            when={byPhone()}
            fallback={
              <div class="wa-btns">
                <button class="wa-btn" onClick={() => setByPhone(true)}><Icon name="smartphone" size={13} />Use a phone number</button>
                <button class="wa-btn" disabled={busy()} onClick={() => void start()}><Icon name="refresh-cw" size={13} />New code</button>
                <Show when={props.onCancel}><button class="wa-btn" onClick={() => props.onCancel!()}>Cancel</button></Show>
              </div>
            }
          >
            <form class="wa-btns" onSubmit={(e) => { e.preventDefault(); void start(number()); }}>
              <input
                class="wa-num"
                type="tel"
                autocomplete="tel"
                aria-label="Your WhatsApp number with its country code"
                placeholder="+27 82 000 0000"
                value={number()}
                ref={(el) => requestAnimationFrame(() => el.focus())}
                onInput={(e) => setNumber(e.currentTarget.value)}
              />
              <button class="wa-btn wa-pri" disabled={busy()}>Get a code</button>
              <button type="button" class="wa-btn" onClick={() => { setByPhone(false); void start(); }}>Use the QR code</button>
            </form>
          </Show>
          <div class="wa-warn">
            <Icon name="triangle-alert" size={14} />
            <span>This is an unofficial client. WhatsApp may suspend a number that uses one, so try it with a spare number first.</span>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function WhatsAppPanel(props: { project: Project; tab: Tab; focused: boolean }): JSX.Element {
  const [cur, setCur] = createSignal<string | null>(opened.get(props.tab.id) ?? null);
  const [q, setQ] = createSignal("");
  const [archived, setArchived] = createSignal(false);
  const [narrow, setNarrow] = createSignal(false);
  /** Narrow windows: the conversation is showing instead of the chats. */
  const [reading, setReading] = createSignal(opened.has(props.tab.id));
  const [reply, setReply] = createSignal<Msg | null>(null);
  /** The message a reaction is being picked for. */
  const [picking, setPicking] = createSignal<string | null>(null);
  /** The message just jumped to, lit for a moment. */
  const [lit, setLit] = createSignal<string | null>(null);
  /** The end of the conversation is out of view. */
  const [away, setAway] = createSignal(false);
  /** The message under the "New" line. */
  const [mark, setMark] = createSignal<string | null>(null);
  const [full, setFull] = createSignal<string | null>(null);
  const [sending, setSending] = createSignal(false);
  /** The message being edited, and what was in the box before. */
  const [editing, setEditing] = createSignal<{ m: Msg; draft: string } | null>(null);
  /** The form for a new poll or event. */
  const [form, setForm] = createSignal<"poll" | "event" | null>(null);
  /** The chats' place shows the starred messages. */
  const [starring, setStarring] = createSignal(false);
  /** A voice note being recorded, on its way, or not sent. */
  const [voice, setVoice] = createSignal<{ chat: string; state: "on" | "busy" | "failed"; from: number; rec?: Recording; made?: Voice } | null>(null);

  const [filter, setFilter] = createSignal<string | null>(only.get(props.tab.id) ?? null);
  /** An account whose link was lost and is being made again. */
  const [again, setAgain] = createSignal<string | null>(null);

  let rootEl: HTMLDivElement | undefined;
  let findEl: HTMLInputElement | undefined;
  let logEl: HTMLDivElement | undefined;
  let rowsEl: HTMLDivElement | undefined;
  let boxEl: HTMLTextAreaElement | undefined;

  const linking = createMemo(() => toLink(wa.accounts, again()));
  createEffect(() => { const a = accountById(again()); if (a && arrived(a.status)) setAgain(null); });
  const linked = () => !linking() && wa.accounts.some((a) => a.status.phase !== "off");
  const several = () => wa.accounts.length > 1;
  /** The account shown alone, while there is another to tell it from. */
  const alone = () => (several() ? accountById(filter())?.id : undefined);
  function showOnly(id: string | null) {
    setFilter(id);
    if (id) only.set(props.tab.id, id);
    else only.delete(props.tab.id);
  }
  const chat = createMemo(() => chatById(cur()));
  const msgs = () => wa.msgs[cur() ?? ""] ?? [];
  /** The open chat needs the PIN. */
  const hidden = createMemo(() => hiddenChat(cur()));
  const mine = createMemo(() => { const id = alone(); return id ? wa.chats.filter((c) => accountOf(c.id) === id) : wa.chats; });
  const listed = createMemo(() => mine().filter((c) => (q().trim() ? matches(c, q()) : c.archived === archived())));
  const archivedCount = () => mine().filter((c) => c.archived).length;
  const unreadIn = (id: string) => wa.chats.filter((c) => accountOf(c.id) === id && isUnread(c) && !c.muted && !c.archived).length;
  const syncing = () => wa.accounts.find((a) => a.status.syncing != null)?.status.syncing;
  const showing = () => !!cur() && linked() && (!narrow() || reading());

  // ── opening a chat ─────────────────────────────────────────────────

  /** The conversation follows new messages while its end is in view. */
  let atEnd = true;
  const toEnd = () => { if (logEl) logEl.scrollTop = logEl.scrollHeight; };

  /** Whatever makes the conversation or its box taller or shorter (a message, a picture, the reply
   *  line), its end stays in view. */
  function follow(log: HTMLDivElement) {
    const ro = new ResizeObserver(() => atEnd && toEnd());
    ro.observe(log);
    queueMicrotask(() => log.firstElementChild && ro.observe(log.firstElementChild));
    onCleanup(() => ro.disconnect());
  }

  /** Put away what was being done in the open chat. */
  function put() {
    setPicking(null);
    setReply(null);
    setForm(null);
    stopEditing();
    dropVoice();
  }

  function show(id: string) {
    if (id !== cur()) {
      put();
      setMark(null);
      setCur(id);
      opened.set(props.tab.id, id);
    }
    fresh = true;
    atEnd = true;
    setAway(false);
    setReading(true);
    loadChat(id).then(() => requestAnimationFrame(toEnd), problem("couldn't open the chat"));
    requestAnimationFrame(() => rowsEl?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" }));
  }
  createEffect(on(hidden, (now, was) => {
    if (now) {
      put();
      setMark(null);
      setFull(null);
    } else if (was) {
      const id = cur();
      if (id) show(id);
    }
  }));
  function back() {
    setReading(false);
    setMark(null);
    requestAnimationFrame(() => rowsEl?.querySelector<HTMLElement>('[aria-current="true"]')?.focus());
  }

  /** Whether the next unread messages came while the user was elsewhere, and get a "New" line. */
  let fresh = true;
  const [awake, setAwake] = createSignal(appFocused());
  onCleanup(onWindows("focus", () => setAwake(true)));
  onCleanup(onWindows("blur", () => setAwake(appFocused())));
  const active = () => props.focused && awake() && showing();
  createEffect(() => {
    const c = chat();
    if (!active()) return void (fresh = true);
    const list = c && wa.msgs[c.id];
    if (!c?.unread || !list || hidden() || accountById(accountOf(c.id))?.status.phase !== "online") return;
    if (fresh) setMark(firstUnread(list, c.unread) ?? null);
    fresh = false;
    markRead(c.id).catch((e) => console.warn("couldn't mark the chat read:", e));
  });
  createEffect(() => lookAt(props.tab.id, props.project.id, props.focused && showing() ? cur() : null));
  createEffect(on(wanted, (w) => {
    if (w?.tabId !== props.tab.id) return;
    setWanted(null);
    show(w.chat);
  }));

  async function onScroll() {
    const el = logEl, id = cur();
    if (!el || !id) return;
    atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    setAway(el.scrollHeight - el.scrollTop - el.clientHeight > 400);
    if (el.scrollTop > 300) return;
    const tall = el.scrollHeight;
    // The messages in view stay where they are when older ones land above them.
    if (await loadOlder(id).catch(() => false)) el.scrollTop += el.scrollHeight - tall;
  }

  createEffect(() => {
    const c = chat();
    if (c?.group && showing() && !hidden() && accountById(accountOf(c.id))?.status.phase === "online") wantMembers(c.id);
  });

  /** Go to the message a reply answers, further back or in another chat. */
  async function toOriginal(m: Msg) {
    try {
      const at = await answered(m);
      if (!at) return flash("the original message isn't on this computer");
      await jump(...at);
    } catch (e) {
      problem("couldn't go to the original")(e);
    }
  }
  /** Show a message where it is in its chat. */
  async function jump(to: string, id: string) {
    try {
      if (to !== cur()) show(to);
      if (!(await loadTo(to, id))) return flash("that message is too far back");
      if (cur() !== to) return;
      atEnd = false;
      requestAnimationFrame(() => {
        logEl?.querySelector(`[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "center" });
        setLit(id);
        setTimeout(() => lit() === id && setLit(null), 1600);
      });
    } catch (e) {
      problem("couldn't go to the message")(e);
    }
  }
  /** Choosing the emoji that is already there takes it back. */
  function pick(m: Msg, emoji: string) {
    setPicking(null);
    react(m, m.reactions.some((r) => r.me && r.emoji === emoji) ? "" : emoji).catch(problem("couldn't react"));
  }

  // ── what a message can do ──────────────────────────────────────────

  function toAgent(c: Chat, list: Msg[]) {
    const p = props.project;
    const t = agentTarget(p, space(p).focus);
    if (!t) return flash("open an agent window first (the + menu)");
    if (!list.length) return flash("there is nothing to send yet");
    if (!pasteText(t.id, `${quoted(c, list)}\n`)) return flash(`${tabName(t)} isn't running`);
    focusTab(p.id, t.id);
    flash(`typed into ${tabName(t)}, not sent`);
  }
  /** The user may delete other people's messages in the open group. */
  const admin = () => {
    const id = cur(), number = id && accountById(accountOf(id))?.number;
    return !!number && !!members[id]?.some((x) => x.admin && x.id === `${accountOf(id)}/${number.slice(1)}@s.whatsapp.net`);
  };
  function startEditing(m: Msg) {
    stopEditing();
    setReply(null);
    setEditing({ m, draft: drafts[m.chat] ?? "" });
    setDrafts(m.chat, m.text);
    boxEl?.focus();
  }
  function stopEditing() {
    const e = editing();
    if (!e) return;
    setDrafts(e.m.chat, e.draft);
    setEditing(null);
  }
  async function remove(m: Msg, everyone: boolean) {
    if (!(await ask(everyone ? "Delete this message for everyone in the chat?" : "Delete this message for you? It goes from your phone too."))) return;
    if (editing()?.m.id === m.id) stopEditing();
    deleteMessage(m, everyone).catch(problem("couldn't delete it"));
  }
  const pinFor = (e: MouseEvent, m: Msg) => openCtxMenu(e, ([[1, "Pin for 24 hours"], [7, "Pin for 7 days"], [30, "Pin for 30 days"]] as const).map(([days, label]) => ({ label, run: () => void pin(m, days).catch(problem("couldn't pin it")) })));

  function messageMenu(e: MouseEvent, c: Chat, m: Msg) {
    const mine: CtxItem[] = [
      { label: "Delete for me", run: () => void remove(m, false) },
      ...(canRevoke(m, admin()) ? [{ label: "Delete for everyone", run: () => void remove(m, true) }] : []),
    ];
    if (inert(m)) return openCtxMenu(e, mine);
    openCtxMenu(e, [
      { label: "Reply", run: () => answer(m) },
      { label: "React", run: () => setPicking(m.id) },
      ...(m.quote ? [{ label: "Go to the original", run: () => void toOriginal(m) }] : []),
      ...(m.text ? [{ label: "Copy text", run: () => copyText(m.text) }] : []),
      ...(canEdit(m) ? [{ label: "Edit", run: () => startEditing(m) }] : []),
      { label: m.starred ? "Remove the star" : "Star", run: () => void star(m, !m.starred).catch(problem("couldn't star it")) },
      m.pinned ? { label: "Unpin", run: () => void pin(m, 0).catch(problem("couldn't unpin it")) } : { label: "Pin for everyone…", run: () => pinFor(e, m) },
      "sep",
      { label: "Send to agent", run: () => toAgent(c, [m]) },
      { label: "Make an issue", run: () => toIssue(c, m) },
      "sep",
      ...mine,
    ]);
  }

  function chatMenu(e: MouseEvent, c: Chat) {
    const set = (what: Parameters<typeof setChat>[1], value: number) => void setChat(c.id, what, value).catch(problem("couldn't change the chat"));
    const hours = (h: number) => set("mute", Date.now() + h * 3_600_000);
    openCtxMenu(e, [
      { label: c.pinned ? "Unpin chat" : "Pin chat", run: () => set("pin", c.pinned ? 0 : 1) },
      c.muted ? { label: "Unmute", run: () => set("mute", 0) } : {
        label: "Mute…",
        run: () => openCtxMenu(e, [
          { label: "Mute for 8 hours", run: () => hours(8) },
          { label: "Mute for a week", run: () => hours(24 * 7) },
          { label: "Mute always", run: () => set("mute", -1) },
        ]),
      },
      isUnread(c) ? { label: "Mark as read", disabled: hiddenChat(c.id), run: () => set("unread", 0) } : {
        label: "Mark as unread",
        run: () => {
          // Left open, it would be read again at once.
          if (c.id === cur()) {
            put();
            setCur(null);
            setReading(false);
            opened.delete(props.tab.id);
          }
          set("unread", 1);
        },
      },
      { label: c.archived ? "Unarchive" : "Archive", run: () => set("archive", c.archived ? 0 : 1) },
    ]);
  }

  // ── a voice note ───────────────────────────────────────────────────

  const [clock, setClock] = createSignal(Date.now());
  const counting = setInterval(() => {
    const v = voice();
    if (v?.state !== "on") return;
    setClock(Date.now());
    inUse();
    sayDoing(v.chat, "recording");
  }, 500);
  function dropVoice() {
    const v = voice();
    if (!v) return;
    v.rec?.cancel();
    sayDoing(v.chat, "");
    setVoice(null);
  }
  onCleanup(() => { clearInterval(counting); dropVoice(); });
  async function startVoice(chat: string) {
    if (voice()) return;
    setVoice({ chat, state: "busy", from: 0 });
    const waiting = voice();
    try {
      const rec = await record();
      // The chat was left while the webview asked for the microphone.
      if (voice() !== waiting) return rec.cancel();
      setClock(Date.now());
      setVoice({ chat, state: "on", from: Date.now(), rec });
    } catch (e) {
      if (voice() === waiting) setVoice(null);
      problem("can't record")(e);
    }
  }
  async function endVoice() {
    const v = voice();
    if (!v || v.state === "busy") return;
    const now = { ...v, state: "busy" as const };
    setVoice(now);
    let made = v.made;
    try {
      made ??= await v.rec!.done();
      sayDoing(v.chat, "");
      if (voice() !== now) return;
      await sendVoice(v.chat, made, reply()?.id ?? null);
      if (voice() !== now) return;
      setVoice(null);
      setReply(null);
      setMark(null);
      atEnd = true;
    } catch (e) {
      problem("not sent")(e);
      if (voice() === now) setVoice(made ? { ...now, state: "failed", made } : null);
    }
  }

  /** What the header's Send to agent takes: the messages under the "New" line, else the last few. */
  const recent = () => {
    const list = msgs().filter((m) => m.kind !== "deleted" && m.kind !== "call");
    const at = list.findIndex((m) => m.id === mark());
    return at >= 0 ? list.slice(at) : list.slice(-5);
  };
  const toIssue = (c: Chat, m: Msg) => openNewIssue(props.project, { title: titleFrom(m), description: quoted(c, [m]) });
  function answer(m: Msg) {
    stopEditing();
    setReply(m);
    boxEl?.focus();
  }

  /** Members picked after an @, by chat; the names still in the text when it is sent are mentions. */
  const picked = new Map<string, Member[]>();
  const mentions = (chat: string, text: string) => (picked.get(chat) ?? []).filter((m) => text.includes(`@${m.name}`)).map((m): [string, string] => [m.name, m.jid]);
  /** The @ being typed, and the member it is on. */
  const [at, setAt] = createSignal<{ from: number; q: string } | null>(null);
  const [atOn, setAtOn] = createSignal(0);
  const offered = createMemo(() => { const a = at(); return a ? mentionable(members[cur() ?? ""] ?? [], a.q) : []; });
  const lookForAt = () => {
    setAt(chat()?.group && boxEl ? mentionAt(boxEl.value, boxEl.selectionStart) : null);
    setAtOn(0);
  };
  function mention(m: Member) {
    const a = at(), id = cur();
    if (!a || !id || !boxEl) return;
    const text = boxEl.value, end = a.from + 1 + a.q.length, put = `@${m.name} `;
    if (!picked.get(id)?.some((x) => x.jid === m.jid)) picked.set(id, [...(picked.get(id) ?? []), m]);
    setDrafts(id, text.slice(0, a.from) + put + text.slice(end));
    setAt(null);
    boxEl.focus();
    boxEl.setSelectionRange(a.from + put.length, a.from + put.length);
  }
  /** Keys while members are offered. */
  function atKey(e: KeyboardEvent): boolean {
    const l = offered();
    if (!l.length) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") setAtOn((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + l.length) % l.length);
    else if (e.key === "Tab" || isEnter(e)) mention(l[atOn()] ?? l[0]);
    else if (e.key === "Escape") setAt(null);
    else return false;
    e.preventDefault();
    return true;
  }

  async function send() {
    const c = chat(), text = (drafts[cur() ?? ""] ?? "").trim();
    if (!c || !text || sending()) return;
    sayDoing(c.id, "");
    setSending(true);
    try {
      const e = editing();
      if (e) {
        if (text !== e.m.text) await editMessage(e.m, text, mentions(c.id, text));
        picked.delete(c.id);
        stopEditing();
        setSending(false);
        return void boxEl?.focus();
      }
      await sendMessage(c.id, text, reply()?.id ?? null, mentions(c.id, text));
      picked.delete(c.id);
      setDrafts(c.id, "");
      setReply(null);
      setMark(null);
      atEnd = true;
    } catch (e) {
      problem("not sent")(e);
    }
    setSending(false);
    boxEl?.focus();
  }
  async function attach() {
    const c = chat();
    if (!c || sending()) return;
    const path = await openDialog({ multiple: false, title: `Send a file to ${c.name}` });
    if (typeof path !== "string") return;
    setSending(true);
    try {
      // What is typed goes along as the file's caption.
      await sendFile(c.id, path, drafts[c.id] ?? "", reply()?.id ?? null, mentions(c.id, drafts[c.id] ?? ""));
      picked.delete(c.id);
      setDrafts(c.id, "");
      setReply(null);
      setMark(null);
      atEnd = true;
    } catch (e) {
      problem("not sent")(e);
    }
    setSending(false);
  }

  // The open chat's account was unlinked, here or from the accounts dialog.
  createEffect(() => {
    const id = cur();
    if (!id || !wa.accounts.length || accountById(accountOf(id))) return;
    setCur(null);
    setReading(false);
    opened.delete(props.tab.id);
  });

  // ── keys ───────────────────────────────────────────────────────────

  function onKey(e: KeyboardEvent) {
    if (!props.focused || accountsOpen() || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
    const t = e.target as HTMLElement;
    if (rootEl && t !== t.ownerDocument.body && !rootEl.contains(t)) return;
    if (e.key === "Escape") {
      if (full()) setFull(null);
      else if (picking()) setPicking(null);
      else if (t === findEl && q()) setQ("");
      else if (form()) setForm(null);
      else if (voice() && !isField(t)) dropVoice();
      else if (isField(t)) { if (t === boxEl && editing()) stopEditing(); else if (t === boxEl && reply()) setReply(null); else t.blur(); }
      else if (narrow() && reading()) back();
      else return;
      return e.preventDefault();
    }
    if (isField(t) || !linked()) return;
    if (e.key === "/") {
      e.preventDefault();
      setReading(false);
      requestAnimationFrame(() => findEl?.focus());
      return;
    }
    if (e.key === "r" && showing() && !hidden()) {
      e.preventDefault();
      const m = msgs().findLast((x) => !x.me && !inert(x));
      if (m) answer(m);
      return;
    }
    const by = ({ j: 1, ArrowDown: 1, k: -1, ArrowUp: -1 } as Record<string, number>)[e.key];
    // The conversation scrolls with the arrows once it has the focus.
    if (!by || (e.key.startsWith("Arrow") && logEl?.contains(t))) return;
    e.preventDefault();
    const l = listed(), i = l.findIndex((c) => c.id === cur());
    if (l.length) show(l[i < 0 ? 0 : Math.max(0, Math.min(l.length - 1, i + by))].id);
  }
  onCleanup(onWindows("keydown", onKey));

  onMount(() => {
    void startWhatsApp();
    const ro = new ResizeObserver(([en]) => setNarrow(en.contentRect.width <= NARROW));
    if (rootEl) ro.observe(rootEl);
    onCleanup(() => ro.disconnect());
    const id = cur();
    if (id) show(id);
  });
  onCleanup(() => lookAway(props.tab.id));

  // ── view ───────────────────────────────────────────────────────────

  const Text = (p: { text: string; names: string[] }) => (
    <For each={partsOf(p.text, p.names)}>
      {(x) => (
        <Switch fallback={x.text}>
          <Match when={x.url}>
            {(url) => (
              <a
                href={url()}
                onClick={(e) => {
                  e.preventDefault();
                  if (e.ctrlKey || e.metaKey) openExternal(url());
                  else openUrlInProject(props.project.id, url(), props.tab.id);
                }}
              >{x.text}</a>
            )}
          </Match>
          <Match when={x.as === "at"}><span class="wa-at" classList={{ "wa-at-me": x.text === "@You" }}>{x.text}</span></Match>
          <Match when={x.as === "b"}><b>{x.text}</b></Match>
          <Match when={x.as === "i"}><i>{x.text}</i></Match>
          <Match when={x.as === "s"}><s>{x.text}</s></Match>
          <Match when={x.as === "code"}><code>{x.text}</code></Match>
        </Switch>
      )}
    </For>
  );

  const Bubble = (p: { c: Chat; m: Msg; before: Msg | undefined }) => {
    const place = createMemo(() => placeOf(p.m, p.before));
    const isNew = () => mark() === p.m.id;
    const cont = () => place().cont && !isNew();
    return (
      <>
        <Show when={place().day}><div class="wa-day">{dayOf(p.m.at)}</div></Show>
        <Show when={isNew()}><div class="wa-new">New</div></Show>
        <div
          class="wa-m"
          data-id={p.m.id}
          classList={{ "wa-lit": lit() === p.m.id, "wa-me": p.m.me, "wa-cont": cont(), "wa-in": p.c.group && !p.m.me }}
          style={{ "--hue": hueOf(p.m.who) }}
          onContextMenu={(e) => {
            messageMenu(e, p.c, p.m);
          }}
        >
          <Show when={p.c.group && !p.m.me && !cont()}><Avatar name={p.m.who} jid={p.m.from} /><div class="wa-who">{p.m.who}<Show when={p.m.tag}><span class="wa-mtag">{p.m.tag}</span></Show></div></Show>
          <Show when={p.m.quote}>{(x) => <button class="wa-q" title="Go to the original" onClick={() => void toOriginal(p.m)}><Show when={x().who}><b>{x().who}</b></Show> {x().text}</button>}</Show>
          <Show when={["image", "sticker", "video", "voice", "audio", "file"].includes(p.m.kind)}><Attachment m={p.m} onOpen={setFull} /></Show>
          <Switch fallback={<Text text={p.m.text} names={p.m.mentions} />}>
            <Match when={p.m.ask}>{(a) => <AskCard m={p.m} ask={a()} />}</Match>
            <Match when={p.m.kind === "call"}><span class="wa-call"><Icon name="phone-missed" size={13} />Missed call</span></Match>
            <Match when={p.m.kind === "deleted" || p.m.kind === "other"}><i class="wa-dim">{said(p.m)}</i></Match>
          </Switch>
          <span class="wa-meta">
            <Show when={p.m.pinned}><span title="Pinned"><Icon name="pin" size={11} /></span></Show>
            <Show when={p.m.starred}><span title="Starred"><Icon name="star" size={11} /></span></Show>
            {p.m.edited ? "edited " : ""}{timeOf(p.m.at)}<Show when={p.m.me && p.m.kind !== "deleted"}><Tick status={p.m.status} /></Show></span>
          <Show when={p.m.me && p.m.status === FAILED}>
            <button class="wa-again" onClick={() => resend(p.m).catch(problem("not sent"))}>Not sent. Try again</button>
          </Show>
          <Show when={p.m.reactions.length}>
            <span class="wa-reacts">
              <For each={p.m.reactions}>
                {(r) => (
                  <button aria-pressed={r.me} title={r.who.join(", ")} aria-label={`${r.emoji} from ${r.who.join(", ")}`} onClick={() => pick(p.m, r.emoji)}>
                    {r.emoji}<Show when={r.who.length > 1}> {r.who.length}</Show>
                  </button>
                )}
              </For>
            </span>
          </Show>
          <Show when={picking() === p.m.id}>
            <span class="wa-acts wa-picking" role="group" aria-label="React">
              <For each={EMOJI}>{(x, i) => <button class="wa-ib" aria-label={`React ${x}`} ref={(el) => i() === 0 && requestAnimationFrame(() => el.focus())} onClick={() => pick(p.m, x)}>{x}</button>}</For>
              <input
                aria-label="React with another emoji"
                placeholder="Other"
                title={navigator.platform.startsWith("Win") ? "Type any emoji (Win + . opens the emoji keyboard)" : "Type any emoji"}
                onInput={(e) => {
                  const x = [...new Intl.Segmenter().segment(e.currentTarget.value.trim())][0]?.segment;
                  if (x && /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(x)) pick(p.m, x);
                }}
              />
              <button class="wa-ib" title="Close (Esc)" aria-label="Close" onClick={() => setPicking(null)}><Icon name="x" size={13} /></button>
            </span>
          </Show>
          <Show when={!inert(p.m) && picking() !== p.m.id}>
            <span class="wa-acts">
              <button class="wa-ib" title="React" aria-label="React" onClick={() => setPicking(p.m.id)}><Icon name="smile-plus" size={13} /></button>
              <button class="wa-ib" title="Reply" aria-label="Reply" onClick={() => answer(p.m)}><Icon name="reply" size={13} /></button>
              <button class="wa-ib" title="Send to agent" aria-label="Send to agent" onClick={() => toAgent(p.c, [p.m])}><Icon name="bot" size={13} /></button>
              <button class="wa-ib" title="Make an issue" aria-label="Make an issue" onClick={() => toIssue(p.c, p.m)}><Icon name="list-plus" size={13} /></button>
              <button class="wa-ib" title="More" aria-label="More" onClick={(e) => messageMenu(e, p.c, p.m)}><Icon name="ellipsis" size={13} /></button>
            </span>
          </Show>
        </div>
      </>
    );
  };

  /** The pinned messages over a conversation. A click goes to the one shown, and turns to the next. */
  const Pinned = (p: { list: Msg[] }) => {
    const [i, setI] = createSignal(0);
    const m = () => p.list[i() % p.list.length];
    return (
      <button class="wa-pinned" title="Go to the pinned message" onClick={() => { const at = m(); setI(i() + 1); void jump(at.chat, at.id); }}>
        <Icon name="pin" size={13} />
        <span class="wa-cut wa-grow"><b>{m().me ? "You" : m().who}</b> {said(m())}</span>
        <Show when={p.list.length > 1}><span class="wa-dim">{(i() % p.list.length) + 1} of {p.list.length}</span></Show>
      </button>
    );
  };

  const [stars] = createResource(() => starring() && `${readAgain()} ${lock().locked}`, () => starred().catch((e) => { problem("couldn't get the starred messages")(e); return []; }));
  const Starred = () => (
    <>
      <div class="wa-starhead"><b class="wa-grow">Starred messages</b><button class="wa-ib" title="Back to the chats" aria-label="Back to the chats" onClick={() => setStarring(false)}><Icon name="x" size={14} /></button></div>
      <div class="wa-rows">
        <For each={(stars.latest ?? []).filter((m) => !hiddenChat(m.chat) && (!alone() || accountOf(m.chat) === alone()))} fallback={<div class="wa-none">Star a message to find it here.</div>}>
          {(m) => (
            <button class="wa-row" onClick={() => void jump(m.chat, m.id)}>
              <span class="wa-grow">
                <span class="wa-l1"><span class="wa-nm wa-cut wa-grow">{chatById(m.chat)?.name ?? m.who}</span><time>{whenOf(m.at)}</time></span>
                <span class="wa-l2"><span class="wa-cut wa-grow">{m.me ? "You: " : chatById(m.chat)?.group ? `${m.who}: ` : ""}{said(m)}</span><Show when={several() && !alone()}><Tag id={m.chat} /></Show></span>
              </span>
            </button>
          )}
        </For>
      </div>
    </>
  );

  /** Which account a chat is in. */
  const Tag = (p: { id: string }) => (
    <Show when={accountById(accountOf(p.id))}>{(a) => <span class="wa-tag"><Badge account={a()} size={14} />{a().name}</span>}</Show>
  );

  const Row = (p: { c: Chat }) => (
    <button class="wa-row" classList={{ "wa-un": isUnread(p.c) && !p.c.muted }} aria-current={p.c.id === cur()} onClick={() => show(p.c.id)} onContextMenu={(e) => chatMenu(e, p.c)}>
      <Avatar name={p.c.name} jid={p.c.id} />
      <span class="wa-grow">
        <span class="wa-l1">
          <span class="wa-nm wa-cut wa-grow">{p.c.name}</span>
          <Show when={p.c.pinned}><Icon name="pin" size={11} class="wa-dim" /></Show>
          <Show when={p.c.last}>{(m) => <time>{whenOf(m().at)}</time>}</Show>
        </span>
        <span class="wa-l2">
          <Show when={doingText(doing[p.c.id], p.c.group)}>{(d) => <span class="wa-cut wa-grow wa-doing">{d()}</span>}</Show>
          <Show when={!doing[p.c.id]?.length && p.c.last}>
            {(m) => (
              <>
                <Show when={m().kind === "hidden"} fallback={<Show when={m().me && m().kind !== "deleted"}><Tick status={m().status} /></Show>}><Icon name="lock" size={11} /></Show>
                <span class="wa-cut wa-grow">{p.c.group && !m().me && m().kind !== "hidden" ? `${m().who}: ` : ""}{said(m())}</span>
              </>
            )}
          </Show>
          <Show when={several() && !alone()}><Tag id={p.c.id} /></Show>
          <Show when={p.c.muted}><Icon name="bell-off" size={12} /></Show>
          <Show when={isUnread(p.c)}><span class="wa-cnt" classList={{ "wa-quiet": p.c.muted }}>{p.c.unread > 0 ? p.c.unread : ""}<span class="wa-vh"> unread</span></span></Show>
        </span>
      </span>
    </button>
  );

  const Conversation = (p: { c: Chat }) => (
    <section class="wa-conv" aria-label={p.c.name}>
      <div class="wa-chead">
        <Show when={narrow()}><button class="wa-ib" title="Back to the chats (Esc)" aria-label="Back to the chats" onClick={back}><Icon name="arrow-left" size={14} /></button></Show>
        <Avatar name={p.c.name} jid={p.c.id} />
        <span class="wa-grow">
          <b class="wa-cut">{p.c.name}</b>
          <Show
            when={doingText(doing[p.c.id], p.c.group)}
            fallback={<Show when={p.c.group ? p.c.members && `${p.c.members} members` : presenceText(presence[p.c.id])}>{(t) => <small>{t()}</small>}</Show>}
          >{(d) => <small class="wa-doing">{d()}</small>}</Show>
        </span>
        <Show when={several()}><Tag id={p.c.id} /></Show>
        <Show when={!hidden()}>
          <button class="wa-ib" title="Type the new messages into an agent, without sending" aria-label="Send to agent" onClick={() => toAgent(p.c, recent())}>
            <Icon name="bot" size={14} /><Show when={!narrow()}>Send to agent</Show>
          </button>
        </Show>
        <button class="wa-ib" title="Pin, mute, archive" aria-label="Chat options" onClick={(e) => chatMenu(e, p.c)}><Icon name="ellipsis-vertical" size={14} /></button>
      </div>
      <Show when={!hidden()} fallback={
        <div class="wa-gate">
          <PinPad title={p.c.name} sub="Enter your PIN to show the messages" submit={tryPin} active={() => props.focused && !accountsOpen()}>
            <button type="button" class="wa-forgot" onClick={() => setAccountsOpen(true)}>Forgot it?</button>
          </PinPad>
        </div>
      }>
      <Show when={pins[p.c.id]?.length}>
        <Pinned list={pins[p.c.id]!} />
      </Show>
      <div class="wa-log" ref={(e) => { logEl = e; follow(e); }} tabindex="0" role="log" aria-label={`Messages in ${p.c.name}`} onScroll={() => void onScroll()}>
        <div class="wa-msgs">
          <Show when={wa.all[p.c.id]}><div class="wa-day">Older messages are on your phone</div></Show>
          <For each={msgs()}>{(m, i) => <Bubble c={p.c} m={m} before={msgs()[i() - 1]} />}</For>
        </div>
      </div>
      <div class="wa-comp">
        <Show when={away()}>
          <button class="wa-down" title="To the newest message" aria-label="To the newest message" onClick={() => { atEnd = true; setAway(false); toEnd(); }}><Icon name="arrow-down" size={14} /></button>
        </Show>
        <Show when={offered().length}>
          <div class="wa-ats" role="listbox" id="wa-ats" aria-label="Mention">
            <For each={offered()}>
              {(m, i) => (
                <button type="button" role="option" aria-selected={i() === atOn()} onPointerDown={(e) => e.preventDefault()} onClick={() => mention(m)}>
                  <Avatar name={m.name} jid={m.id} /><span class="wa-cut">{m.name}</span>
                  <Show when={m.tag}><span class="wa-mtag">{m.tag}</span></Show>
                  <Show when={m.admin}><span class="wa-dim">Admin</span></Show>
                </button>
              )}
            </For>
          </div>
        </Show>
        <Show when={several() && accountById(accountOf(p.c.id))}>
          {(a) => <div class="wa-as"><Badge account={a()} size={14} /><span class="wa-cut">Sending from {[a().name, a().number].filter(Boolean).join(", ")}</span></div>}
        </Show>
        <Show when={reply()}>
          {(m) => (
            <div class="wa-rq">
              <Icon name="reply" size={13} />
              <span class="wa-cut wa-grow">Replying to {m().me ? "yourself" : m().who}: {said(m())}</span>
              <button class="wa-ib" aria-label="Cancel the reply" title="Cancel the reply (Esc)" onClick={() => setReply(null)}><Icon name="x" size={13} /></button>
            </div>
          )}
        </Show>
        <Show when={editing()}>
          <div class="wa-rq">
            <Icon name="pencil" size={13} />
            <span class="wa-grow">Editing your message</span>
            <button class="wa-ib" aria-label="Stop editing" title="Stop editing (Esc)" onClick={() => stopEditing()}><Icon name="x" size={13} /></button>
          </div>
        </Show>
        <Show when={form()} keyed>
          {(kind) => <AskForm kind={kind} chat={p.c.id} done={(sent) => { setForm(null); if (sent) { atEnd = true; toEnd(); } boxEl?.focus(); }} />}
        </Show>
        <Show when={voice()}>
          {(v) => (
            <div class="wa-voice" role="status">
              <Switch>
                <Match when={v().state === "on"}><span class="wa-rec" /><span class="wa-grow">Recording {lengthOf(Math.max(0, clock() - v().from) / 1000)}</span></Match>
                <Match when={v().state === "busy"}><Icon name="loader-circle" size={14} class="wa-spin" /><span class="wa-grow">{v().from ? "Sending the voice note" : "Waiting for the microphone"}</span></Match>
                <Match when={v().state === "failed"}><Icon name="circle-alert" size={14} class="wa-bad" /><span class="wa-grow">The voice note wasn't sent</span></Match>
              </Switch>
              <button type="button" class="wa-ib" title="Throw it away" aria-label="Throw the voice note away" onClick={dropVoice}><Icon name="trash-2" size={14} /></button>
              <Show when={v().state !== "busy"}>
                <button type="button" class="wa-ib wa-send" title={v().state === "failed" ? "Try again" : "Send"} aria-label="Send the voice note" ref={(el) => requestAnimationFrame(() => el.focus())} onClick={() => void endVoice()}><Icon name="send" size={14} /></button>
              </Show>
            </div>
          )}
        </Show>
        <Show when={!voice() && !form()}>
        <form class="wa-cbox" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <button
            type="button" class="wa-ib" title="Send a file, a poll or an event" aria-label="Add" disabled={sending() || !!editing()}
            onClick={(e) => openCtxMenu(e, [
              { label: "Send a file…", run: () => void attach() },
              { label: "Ask a poll…", run: () => setForm("poll") },
              { label: "Plan an event…", run: () => setForm("event") },
            ])}
          >
            <Icon name={sending() ? "loader-circle" : "paperclip"} size={14} class={sending() ? "wa-spin" : ""} />
          </button>
          <textarea
            ref={(e) => (boxEl = e)}
            rows="1"
            aria-label={`Message ${p.c.name}`}
            placeholder={`Message ${p.c.name}`}
            value={drafts[p.c.id] ?? ""}
            onInput={(e) => { setDrafts(p.c.id, e.currentTarget.value); lookForAt(); if (!editing()) sayDoing(p.c.id, e.currentTarget.value.trim() ? "typing" : ""); }}
            onClick={lookForAt}
            onBlur={() => setAt(null)}
            onKeyDown={(e) => {
              if (atKey(e)) return;
              if (e.key !== "Enter" || e.shiftKey) return;
              // Enter that picks an IME's suggestion mustn't send.
              if (isEnter(e)) { e.preventDefault(); void send(); }
            }}
          />
          <Show when={(drafts[p.c.id] ?? "").trim() || editing()} fallback={
            <button type="button" class="wa-ib" title="Record a voice note" aria-label="Record a voice note" disabled={sending()} onClick={() => void startVoice(p.c.id)}><Icon name="mic" size={14} /></button>
          }>
            <button class="wa-ib wa-send" title={editing() ? "Save (Enter)" : "Send (Enter)"} aria-label={editing() ? "Save" : "Send"} disabled={sending() || !(drafts[p.c.id] ?? "").trim()}><Icon name={editing() ? "check" : "send"} size={14} /></button>
          </Show>
        </form>
        </Show>
      </div>
      </Show>
    </section>
  );

  return (
    <div class="wa-root" ref={rootEl} onPointerDown={inUse} onPointerMove={inUse} onKeyDown={inUse} onWheel={inUse}>
      <Show when={failed()}>
        {(e) => <div class="wa-off" role="alert"><Icon name="triangle-alert" size={14} /><span class="wa-grow">{e()}</span><button class="wa-btn" onClick={() => void startWhatsApp()}>Try again</button></div>}
      </Show>
      <Show when={linking()?.id} keyed>
        <Linking
          account={linking()!}
          onCancel={several() ? () => {
            const a = linking();
            if (a && !a.linked) removeAccount(a.id).catch(problem("couldn't cancel"));
            else setAgain(null);
          } : undefined}
        />
      </Show>
      <Show when={linked()}>
        <For each={wa.accounts.filter((a) => a.status.phase === "offline" || a.status.error || (a.linked && !usable(a.status) && a.status.phase !== "off"))}>
          {(a) => (
            <div class="wa-off" role="status">
              <Icon name="triangle-alert" size={14} />
              <span class="wa-grow">
                <Show when={several()}><b>{a.name}:</b> </Show>
                {a.status.error ?? (usable(a.status) ? "No connection. Messages you send now go out when it's back." : "It isn't linked any more.")}
              </span>
              <Show when={usable(a.status)} fallback={
                <>
                  <button class="wa-btn" onClick={() => { setAgain(a.id); void connect(a.id).catch(() => {}); }}>Link again</button>
                  <button class="wa-btn" onClick={() => void unlinkAccount(a)}>Remove…</button>
                </>
              }>
                <button class="wa-btn" onClick={() => retry(a.id).catch(problem("couldn't connect"))}>Try now</button>
              </Show>
            </div>
          )}
        </For>
        <div class="wa-body">
          <Show when={!narrow() || !reading()}>
            <nav class="wa-side" aria-label="Chats">
              <div class="wa-top">
                <label class="wa-find">
                  <Icon name="search" size={13} />
                  <input ref={(e) => (findEl = e)} aria-label="Search chats" placeholder={several() && !alone() ? "Search every account" : "Search chats"} value={q()} onInput={(e) => { setStarring(false); setQ(e.currentTarget.value); }}
                    onKeyDown={(e) => {
                      if (!isEnter(e) || !listed()[0]) return;
                      e.preventDefault();
                      show(listed()[0].id);
                      setQ("");
                      requestAnimationFrame(() => boxEl?.focus());
                    }} />
                  <Show when={!q()}><Key k="/" /></Show>
                </label>
                <Show when={lock().pin && !lock().locked}>
                  <button class="wa-ib" title="Hide the messages again" aria-label="Hide the messages again" onClick={() => void lockNow().catch(problem("couldn't lock"))}><Icon name="lock-open" size={14} /></button>
                </Show>
                <button
                  class="wa-ib"
                  title="More"
                  aria-label="More"
                  onClick={(e) => openCtxMenu(e, [
                    { label: archived() ? "Show the chats" : `Show archived chats (${archivedCount()})`, disabled: !archived() && !archivedCount(), run: () => { setStarring(false); setArchived(!archived()); } },
                    { label: "Starred messages", run: () => setStarring(true) },
                    "sep",
                    { label: "Link another account", run: () => void addAccount().catch(problem("couldn't add an account")) },
                    { label: "Accounts and hidden messages…", run: () => setAccountsOpen(true) },
                  ])}
                ><Icon name="ellipsis" size={14} /></button>
              </div>
              <Show when={several()}>
                <div class="wa-chips" role="group" aria-label="Accounts">
                  <button aria-pressed={!alone()} onClick={() => showOnly(null)}>All</button>
                  <For each={wa.accounts}>
                    {(a) => (
                      <button aria-pressed={alone() === a.id} onClick={() => showOnly(a.id)}>
                        <Badge account={a} size={14} /><span class="wa-cut">{a.name}</span>
                        <Show when={unreadIn(a.id)}>{(n) => <span class="wa-num2">{n()}<span class="wa-vh"> unread</span></span>}</Show>
                      </button>
                    )}
                  </For>
                </div>
              </Show>
              <Show when={!starring()} fallback={<Starred />}>
              <div class="wa-rows" ref={(e) => (rowsEl = e)}>
                <For
                  each={listed()}
                  fallback={
                    <div class="wa-none">
                      {q().trim() ? "No chat matches." : syncing() != null || wa.accounts.some((a) => a.status.phase === "connecting") ? "Your chats are on their way from the phone. Keep WhatsApp open on it." : archived() ? "No archived chats." : "No chats yet. New messages show up here."}
                    </div>
                  }
                >
                  {(c) => <Row c={c} />}
                </For>
              </div>
              </Show>
              <Show when={syncing() != null && wa.chats.length}><div class="wa-sync">Getting older messages, {syncing()}%</div></Show>
            </nav>
          </Show>
          <Show when={!narrow() || reading()}>
            <Show when={chat()} fallback={<div class="wa-none wa-grow">Pick a chat.</div>}>{(c) => <Conversation c={c()} />}</Show>
          </Show>
        </div>
      </Show>
      <Show when={full()}>
        {(u) => <button class="wa-full" aria-label="Close the photo" title="Close (Esc)" onClick={() => setFull(null)}><img src={u()} alt="" draggable={false} /></button>}
      </Show>
    </div>
  );
}
