// The WhatsApp Window (design/whatsapp.html, variant A): the chats beside the open conversation, or
// one of the two in a narrow window. The account is linked as one of its own devices, like WhatsApp
// Web; until it is, the window shows the code to link it with. whatsapp.ts keeps the chats.

import { For, Match, Show, Switch, createEffect, createMemo, createSignal, on, onCleanup, onMount, type JSX } from "solid-js";
import { open as openDialog, save } from "@tauri-apps/plugin-dialog";
import { type Project, type Tab, focusTab, space, tabName } from "../../shared/state/state";
import { appFocused, isField, onWindows } from "../../shared/screens";
import { Key } from "../../shared/keys/Keys";
import { copyText } from "../../shared/ui/clipboard";
import { openCtxMenu } from "../../shared/ui/ctxmenu";
import { isEnter } from "../../shared/ui/enterkey";
import { Icon } from "../../shared/ui/lucide";
import { ask, flash } from "../../shared/ui/ui";
import { agentTarget } from "../agents";
import { openExternal, openUrlInProject } from "../browser";
import { openNewIssue } from "../issues";
import { pasteText } from "../terminal";
import {
  chatById, connect, drafts, errorText, fileUrl, loadChat, loadOlder, lookAt, lookAway, markRead, pictures, resend, retry, saveFile, sendFile,
  sendMessage, setDrafts, startWhatsApp, status, takeWanted, unlink, wa, wantPicture,
} from "./whatsapp";
import {
  type Chat, type Msg, DELIVERED, FAILED, READ, WAITING, dayOf, firstUnread, hueOf, initials, lengthOf, matches, partsOf, placeOf, quoted,
  said, sizeOf, timeOf, titleFrom, whenOf,
} from "./whatsappdata";
import "./whatsapp.css";

/** Narrower than this, the window shows the chats or the conversation, not both. */
const NARROW = 640;
/** Pictures up to this size load as they are scrolled to; larger ones wait for a click. */
const AUTO_LOAD = 5e6;

/** The open chat of each window, kept while its workspace is away. */
const opened = new Map<string, string>();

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
    if (seen() && props.jid && pictures[props.jid] === undefined && status().phase === "online") wantPicture(props.jid);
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
            <Show when={props.m.kind === "video"} fallback={<audio class="wa-audio" src={url()} controls autoplay />}>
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

function Linking(): JSX.Element {
  const [byPhone, setByPhone] = createSignal(false);
  const [number, setNumber] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const start = async (phone?: string) => {
    if (busy()) return;
    setBusy(true);
    // A failure shows through the status.
    await connect(true, phone).catch(() => {});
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
          <h2>Link WhatsApp</h2>
          <Show when={status().error}>{(e) => <p class="wa-err" role="alert">{e()}</p>}</Show>
          <ol>
            <li>Open WhatsApp on your phone</li>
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
  /** The message under the "New" line. */
  const [mark, setMark] = createSignal<string | null>(null);
  const [full, setFull] = createSignal<string | null>(null);
  const [sending, setSending] = createSignal(false);

  let rootEl: HTMLDivElement | undefined;
  let findEl: HTMLInputElement | undefined;
  let logEl: HTMLDivElement | undefined;
  let rowsEl: HTMLDivElement | undefined;
  let boxEl: HTMLTextAreaElement | undefined;

  const linked = () => ["connecting", "online", "offline"].includes(status().phase);
  const chat = createMemo(() => chatById(cur()));
  const msgs = () => wa.msgs[cur() ?? ""] ?? [];
  const listed = createMemo(() => wa.chats.filter((c) => (q().trim() ? matches(c, q()) : c.archived === archived())));
  const archivedCount = () => wa.chats.filter((c) => c.archived).length;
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

  function show(id: string) {
    if (id !== cur()) {
      setReply(null);
      setMark(null);
      setCur(id);
      opened.set(props.tab.id, id);
    }
    fresh = true;
    atEnd = true;
    setReading(true);
    loadChat(id).then(() => requestAnimationFrame(toEnd), problem("couldn't open the chat"));
    requestAnimationFrame(() => rowsEl?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" }));
  }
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
    if (!c?.unread || !list || status().phase !== "online") return;
    if (fresh) setMark(firstUnread(list, c.unread) ?? null);
    fresh = false;
    markRead(c.id).catch((e) => console.warn("couldn't mark the chat read:", e));
  });
  createEffect(() => lookAt(props.tab.id, props.project.id, props.focused && showing() ? cur() : null));
  createEffect(on(() => props.focused, (f) => {
    const w = f && takeWanted();
    if (w) show(w);
  }));

  async function onScroll() {
    const el = logEl, id = cur();
    if (!el || !id) return;
    atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    if (el.scrollTop > 300) return;
    const tall = el.scrollHeight;
    // The messages in view stay where they are when older ones land above them.
    if (await loadOlder(id).catch(() => false)) el.scrollTop += el.scrollHeight - tall;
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
  /** What the header's Send to agent takes: the messages under the "New" line, else the last few. */
  const recent = () => {
    const list = msgs().filter((m) => m.kind !== "deleted");
    const at = list.findIndex((m) => m.id === mark());
    return at >= 0 ? list.slice(at) : list.slice(-5);
  };
  const toIssue = (c: Chat, m: Msg) => openNewIssue(props.project, { title: titleFrom(m), description: quoted(c, [m]) });
  function answer(m: Msg) {
    setReply(m);
    boxEl?.focus();
  }

  async function send() {
    const c = chat(), text = (drafts[cur() ?? ""] ?? "").trim();
    if (!c || !text || sending()) return;
    setSending(true);
    try {
      await sendMessage(c.id, text, reply()?.id ?? null);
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
      await sendFile(c.id, path, drafts[c.id] ?? "", reply()?.id ?? null);
      setDrafts(c.id, "");
      setReply(null);
      setMark(null);
      atEnd = true;
    } catch (e) {
      problem("not sent")(e);
    }
    setSending(false);
  }

  async function unlinkThis() {
    if (!(await ask("Unlink tri-code from WhatsApp? Its copy of your chats is deleted from this computer. Your phone keeps everything."))) return;
    unlink().then(() => { setCur(null); opened.delete(props.tab.id); flash("WhatsApp is unlinked"); }, problem("couldn't unlink"));
  }

  // ── keys ───────────────────────────────────────────────────────────

  function onKey(e: KeyboardEvent) {
    if (!props.focused || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
    const t = e.target as HTMLElement;
    if (rootEl && t !== t.ownerDocument.body && !rootEl.contains(t)) return;
    if (e.key === "Escape") {
      if (full()) setFull(null);
      else if (t === findEl && q()) setQ("");
      else if (isField(t)) { if (t === boxEl && reply()) setReply(null); else t.blur(); }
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
    if (e.key === "r" && showing()) {
      e.preventDefault();
      const m = msgs().findLast((x) => !x.me && x.kind !== "deleted");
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

  const Text = (p: { text: string }) => (
    <For each={partsOf(p.text)}>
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
          classList={{ "wa-me": p.m.me, "wa-cont": cont(), "wa-in": p.c.group && !p.m.me }}
          style={{ "--hue": hueOf(p.m.who) }}
          onContextMenu={(e) => {
            if (p.m.kind === "deleted") return;
            openCtxMenu(e, [
              { label: "Reply", run: () => answer(p.m) },
              ...(p.m.text ? [{ label: "Copy text", run: () => copyText(p.m.text) }] : []),
              "sep",
              { label: "Send to agent", run: () => toAgent(p.c, [p.m]) },
              { label: "Make an issue", run: () => toIssue(p.c, p.m) },
            ]);
          }}
        >
          <Show when={p.c.group && !p.m.me && !cont()}><Avatar name={p.m.who} jid={p.m.from} /><div class="wa-who">{p.m.who}</div></Show>
          <Show when={p.m.quote}>{(x) => <span class="wa-q"><Show when={x().who}><b>{x().who}</b></Show> {x().text}</span>}</Show>
          <Show when={["image", "sticker", "video", "voice", "audio", "file"].includes(p.m.kind)}><Attachment m={p.m} onOpen={setFull} /></Show>
          <Show when={p.m.kind === "deleted" || p.m.kind === "other"} fallback={<Text text={p.m.text} />}><i class="wa-dim">{said(p.m)}</i></Show>
          <span class="wa-meta">{p.m.edited ? "edited " : ""}{timeOf(p.m.at)}<Show when={p.m.me && p.m.kind !== "deleted"}><Tick status={p.m.status} /></Show></span>
          <Show when={p.m.me && p.m.status === FAILED}>
            <button class="wa-again" onClick={() => resend(p.m).catch(problem("not sent"))}>Not sent. Try again</button>
          </Show>
          <Show when={p.m.kind !== "deleted"}>
            <span class="wa-acts">
              <button class="wa-ib" title="Reply" aria-label="Reply" onClick={() => answer(p.m)}><Icon name="reply" size={13} /></button>
              <button class="wa-ib" title="Send to agent" aria-label="Send to agent" onClick={() => toAgent(p.c, [p.m])}><Icon name="bot" size={13} /></button>
              <button class="wa-ib" title="Make an issue" aria-label="Make an issue" onClick={() => toIssue(p.c, p.m)}><Icon name="list-plus" size={13} /></button>
            </span>
          </Show>
        </div>
      </>
    );
  };

  const Row = (p: { c: Chat }) => (
    <button class="wa-row" classList={{ "wa-un": p.c.unread > 0 && !p.c.muted }} aria-current={p.c.id === cur()} onClick={() => show(p.c.id)}>
      <Avatar name={p.c.name} jid={p.c.id} />
      <span class="wa-grow">
        <span class="wa-l1">
          <span class="wa-nm wa-cut wa-grow">{p.c.name}</span>
          <Show when={p.c.pinned}><Icon name="pin" size={11} class="wa-dim" /></Show>
          <Show when={p.c.last}>{(m) => <time>{whenOf(m().at)}</time>}</Show>
        </span>
        <span class="wa-l2">
          <Show when={p.c.last}>
            {(m) => (
              <>
                <Show when={m().me && m().kind !== "deleted"}><Tick status={m().status} /></Show>
                <span class="wa-cut wa-grow">{p.c.group && !m().me ? `${m().who}: ` : ""}{said(m())}</span>
              </>
            )}
          </Show>
          <Show when={p.c.muted}><Icon name="bell-off" size={12} /></Show>
          <Show when={p.c.unread}><span class="wa-cnt" classList={{ "wa-quiet": p.c.muted }}>{p.c.unread}<span class="wa-vh"> unread</span></span></Show>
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
          <Show when={p.c.group && p.c.members}><small>{p.c.members} members</small></Show>
        </span>
        <button class="wa-ib" title="Type the new messages into an agent, without sending" aria-label="Send to agent" onClick={() => toAgent(p.c, recent())}>
          <Icon name="bot" size={14} /><Show when={!narrow()}>Send to agent</Show>
        </button>
      </div>
      <div class="wa-log" ref={(e) => { logEl = e; follow(e); }} tabindex="0" role="log" aria-label={`Messages in ${p.c.name}`} onScroll={() => void onScroll()}>
        <div class="wa-msgs">
          <Show when={wa.all[p.c.id]}><div class="wa-day">Older messages are on your phone</div></Show>
          <For each={msgs()}>{(m, i) => <Bubble c={p.c} m={m} before={msgs()[i() - 1]} />}</For>
        </div>
      </div>
      <div class="wa-comp">
        <Show when={reply()}>
          {(m) => (
            <div class="wa-rq">
              <Icon name="reply" size={13} />
              <span class="wa-cut wa-grow">Replying to {m().me ? "yourself" : m().who}: {said(m())}</span>
              <button class="wa-ib" aria-label="Cancel the reply" title="Cancel the reply (Esc)" onClick={() => setReply(null)}><Icon name="x" size={13} /></button>
            </div>
          )}
        </Show>
        <form class="wa-cbox" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <button type="button" class="wa-ib" title="Send a file" aria-label="Send a file" disabled={sending()} onClick={() => void attach()}>
            <Icon name={sending() ? "loader-circle" : "paperclip"} size={14} class={sending() ? "wa-spin" : ""} />
          </button>
          <textarea
            ref={(e) => (boxEl = e)}
            rows="1"
            aria-label={`Message ${p.c.name}`}
            placeholder={`Message ${p.c.name}`}
            value={drafts[p.c.id] ?? ""}
            onInput={(e) => setDrafts(p.c.id, e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey) return;
              // Enter that picks an IME's suggestion mustn't send.
              if (isEnter(e)) { e.preventDefault(); void send(); }
            }}
          />
          <button class="wa-ib wa-send" title="Send (Enter)" aria-label="Send" disabled={sending() || !(drafts[p.c.id] ?? "").trim()}><Icon name="send" size={14} /></button>
        </form>
      </div>
    </section>
  );

  return (
    <div class="wa-root" ref={rootEl}>
      <Show when={linked()} fallback={<Show when={status().phase !== "off"}><Linking /></Show>}>
        <Show when={status().phase === "offline" || status().error}>
          <div class="wa-off" role="status">
            <Icon name="triangle-alert" size={14} />
            <span class="wa-grow">{status().error ?? "No connection. Messages you send now go out when it's back."}</span>
            <button class="wa-btn" onClick={() => retry().catch(problem("couldn't connect"))}>Try now</button>
          </div>
        </Show>
        <div class="wa-body">
          <Show when={!narrow() || !reading()}>
            <nav class="wa-side" aria-label="Chats">
              <div class="wa-top">
                <label class="wa-find">
                  <Icon name="search" size={13} />
                  <input ref={(e) => (findEl = e)} aria-label="Search chats" placeholder="Search chats" value={q()} onInput={(e) => setQ(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (!isEnter(e) || !listed()[0]) return;
                      e.preventDefault();
                      show(listed()[0].id);
                      setQ("");
                      requestAnimationFrame(() => boxEl?.focus());
                    }} />
                  <Show when={!q()}><Key k="/" /></Show>
                </label>
                <button
                  class="wa-ib"
                  title="More"
                  aria-label="More"
                  onClick={(e) => openCtxMenu(e, [
                    { label: archived() ? "Show the chats" : `Show archived chats (${archivedCount()})`, disabled: !archived() && !archivedCount(), run: () => setArchived(!archived()) },
                    "sep",
                    { label: "Unlink WhatsApp…", run: () => void unlinkThis() },
                  ])}
                ><Icon name="ellipsis" size={14} /></button>
              </div>
              <div class="wa-rows" ref={(e) => (rowsEl = e)}>
                <For
                  each={listed()}
                  fallback={
                    <div class="wa-none">
                      {q().trim() ? "No chat matches." : status().syncing != null || status().phase === "connecting" ? "Your chats are on their way from the phone. Keep WhatsApp open on it." : archived() ? "No archived chats." : "No chats yet. New messages show up here."}
                    </div>
                  }
                >
                  {(c) => <Row c={c} />}
                </For>
              </div>
              <Show when={status().syncing != null && wa.chats.length}><div class="wa-sync">Getting older messages, {status().syncing}%</div></Show>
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
