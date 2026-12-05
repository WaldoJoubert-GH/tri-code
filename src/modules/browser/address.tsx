// The address field of a browser window with its suggestions (Favourites and history), and the
// History view its clock button opens. Chosen from design/browser-history.html (variant A): the
// list drops over the page, which shows as a still picture meanwhile (Canvas.tsx), since a native
// webview paints above HTML.

import { For, Show, createEffect, createMemo, createSignal, createUniqueId, on, onCleanup } from "solid-js";
import { type Project, isRemote } from "../../shared/state/state";
import { ago } from "../../shared/text/ago";
import { Key } from "../../shared/keys/Keys";
import { isEnter } from "../../shared/ui/enterkey";
import { hostHue, monogram } from "../../shared/ui/favicons";
import { Icon } from "../../shared/ui/lucide";
import { flash } from "../../shared/ui/ui";
import { addressToUrl, isAddress } from "./browsers";
import { type Suggestion, type Visit, bareUrl, openableOn, suggest, words } from "./histmatch";
import { clearHistory, forgetVisit, historyOn, visitsOf } from "./history";

/** A row's icon: the one its page declared, else its letter. Never guessed, so listing pages asks no site for anything new. */
function RowIcon(props: { url: string; title: string; icon?: string }) {
  const [bad, setBad] = createSignal(false);
  return (
    <Show
      when={props.icon && !bad()}
      fallback={<i class="ico" style={{ "--c": `hsl(${hostHue(props.url)} 55% 68%)` }} aria-hidden="true">{monogram(props.url) || (props.title[0] ?? "?").toUpperCase()}</i>}
    >
      <img class="ico img" src={props.icon} alt="" loading="lazy" referrerPolicy="no-referrer" draggable={false} onError={() => setBad(true)} />
    </Show>
  );
}

/** Text with the typed words marked. */
function Marked(props: { text: string; q: string }) {
  const parts = createMemo(() => {
    const ws = words(props.q).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    return ws.length ? props.text.split(new RegExp(`(${ws.join("|")})`, "ig")) : [props.text];
  });
  return <For each={parts()}>{(p, i) => (i() % 2 ? <mark>{p}</mark> : p)}</For>;
}

export function AddressField(props: {
  project: Project;
  /** The page it belongs to; another page closes the list. */ pageId: string;
  /** The shown address, "" on a blank page. */ url: string;
  profileId: string;
  /** Room under the field, in px. */ room: number;
  ref: (el: HTMLInputElement) => void;
  onGo: (url: string, here?: boolean) => void;
  /** The list opened or closed. */ onOpen: (open: boolean) => void;
}) {
  let el!: HTMLInputElement;
  const listId = createUniqueId();
  const [open, setOpenSig] = createSignal(false);
  const [q, setQ] = createSignal("");
  const [complete, setComplete] = createSignal(false);
  const [sel, setSel] = createSignal(-1);
  const [say, setSay] = createSignal("");
  let sayTimer: ReturnType<typeof setTimeout> | undefined;

  const setOpen = (v: boolean) => {
    if (open() === v) return;
    setOpenSig(v);
    props.onOpen(v);
  };
  onCleanup(() => {
    clearTimeout(sayTimer);
    if (open()) props.onOpen(false);
  });

  const result = createMemo(() => {
    if (!open()) return { rows: [] as Suggestion[], text: undefined };
    const target = addressToUrl(q());
    return suggest({
      q: q(), visits: openableOn(visitsOf(props.profileId), props.project.host), favs: props.project.favs, project: props.project.id,
      now: Date.now(), target, isSearch: !isAddress(q()), complete: complete(),
    });
  });
  const rows = () => result().rows;
  const firstRecent = () => (q() ? -1 : rows().findIndex((r) => r.kind === "hist"));
  const announce = () => {
    clearTimeout(sayTimer);
    sayTimer = setTimeout(() => setSay(`${rows().length} suggestion${rows().length === 1 ? "" : "s"}`), 500);
  };

  // The page moved on: show its address, unless one is being typed.
  createEffect(() => {
    const u = props.url;
    if (!open()) el.value = u;
  });
  createEffect(on(() => props.pageId, () => setOpen(false), { defer: true }));

  const start = () => {
    setQ("");
    setSel(-1);
    setComplete(false);
    setOpen(true);
    announce();
  };
  const close = () => {
    setOpen(false);
    el.value = props.url;
  };
  const go = (url: string, here?: boolean) => {
    if (!url) return;
    setOpen(false);
    props.onGo(url, here);
    el.blur();
  };
  const onInput = (e: InputEvent & { currentTarget: HTMLInputElement }) => {
    const text = el.value.trim();
    setComplete(!e.isComposing && !e.inputType.startsWith("delete") && el.selectionEnd === el.value.length && !/\s$/.test(el.value));
    setQ(text);
    setOpen(true);
    setSel(text ? 0 : -1);
    const done = result().text;
    if (done && done.length > text.length) {
      el.value = done;
      el.setSelectionRange(text.length, done.length);
    }
    announce();
  };
  const choose = (i: number) => {
    setSel(i);
    const r = rows()[i];
    if (r) el.value = r.kind === "search" ? q() : r.url;
    document.getElementById(`${listId}-${i}`)?.scrollIntoView({ block: "nearest" });
  };
  const remove = async (i: number) => {
    const v = rows()[i]?.visit;
    if (!v) return;
    el.value = q();
    setComplete(false);
    await forgetVisit(props.profileId, v);
    setSel(Math.min(i, rows().length - 1));
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    const n = rows().length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open()) return start();
      if (n) choose(e.key === "ArrowDown" ? (sel() + 1) % n : (Math.max(sel(), 0) - 1 + n) % n);
    } else if (isEnter(e)) {
      // In a remote project localhost is the remote's; Alt+Enter opens this machine's instead.
      const row = open() ? rows()[sel()] : undefined;
      go(row ? row.url : addressToUrl(el.value), isRemote(props.project) ? e.altKey : undefined);
    } else if (e.key === "Escape") {
      close();
      el.blur();
    } else if (e.key === "Delete" && e.shiftKey && rows()[sel()]?.visit) {
      e.preventDefault();
      void remove(sel());
    }
  };

  return (
    <>
      <input
        class="url"
        spellcheck={false}
        autocomplete="off"
        role="combobox"
        aria-label="Address"
        aria-autocomplete="both"
        aria-expanded={open()}
        aria-controls={listId}
        aria-activedescendant={open() && sel() >= 0 ? `${listId}-${sel()}` : undefined}
        ref={(e) => { el = e; props.ref(e); }}
        onKeyDown={onKey}
        onInput={onInput}
        onFocus={() => {
          if (open()) return;
          el.select();
          // A blank page shows its favourites already; its list waits for typing.
          if (props.url) start();
        }}
        onBlur={close}
      />
      <Show when={open() && rows().length}>
        <div class="urlsug" style={{ "max-height": `${Math.max(90, props.room)}px` }} onMouseDown={(e) => e.preventDefault()}>
          <div id={listId} role="listbox" aria-label="Suggestions">
            <Show when={!q() && props.project.favs.length}><div class="us-lbl" role="presentation">Favourites</div></Show>
            <For each={rows()}>
              {(r, i) => (
                <>
                  <Show when={i() === firstRecent()}><div class="us-lbl" role="presentation">Recent</div></Show>
                  <div
                    class="us-row"
                    role="option"
                    id={`${listId}-${i()}`}
                    aria-selected={i() === sel()}
                    title={r.url}
                    onClick={(e) => go(r.url, isRemote(props.project) ? e.altKey : undefined)}
                  >
                    <Show when={r.kind === "fav" || r.kind === "hist"} fallback={<span class="us-lead"><Icon name={r.kind === "search" ? "search" : "globe"} size={14} /></span>}>
                      <RowIcon url={r.url} title={r.title} icon={r.icon} />
                    </Show>
                    <span class="us-t">
                      <Show when={r.kind === "fav" || r.kind === "hist"} fallback={r.kind === "search" ? `Search Google for “${r.title}”` : `Go to ${r.title}`}>
                        <Marked text={r.title || bareUrl(r.url)} q={q()} />
                      </Show>
                    </span>
                    <span class="us-a"><Show when={r.kind === "fav" || r.kind === "hist"}><Marked text={bareUrl(r.url)} q={q()} /></Show></span>
                    <Show when={r.kind === "fav"}><span class="us-k fav"><Icon name="star" size={12} class="fill" /> Favourite</span></Show>
                    <Show when={r.visit}>
                      <span class="us-k"><Icon name="history" size={12} /> {ago(r.at!)}</span>
                      <span class="us-rm" title="Remove from history (Shift+Delete)" aria-hidden="true" onClick={(e) => { e.stopPropagation(); void remove(i()); }}><Icon name="x" size={13} /></span>
                    </Show>
                  </div>
                </>
              )}
            </For>
          </div>
          <div class="us-foot" aria-hidden="true">
            <span><Key k="↑" /><Key k="↓" /> choose</span>
            <span><Key k="Enter" /> open</span>
            <span><Key k="Shift" /><Key k="Del" /> remove from history</span>
            <span><Key k="Esc" /> close</span>
          </div>
        </div>
      </Show>
      <span class="us-say" aria-live="polite">{open() ? say() : ""}</span>
    </>
  );
}

const DAY = 86_400_000;
const midnight = (t: number) => new Date(t).setHours(0, 0, 0, 0);

function dayName(t: number): string {
  const d = Math.round((midnight(Date.now()) - midnight(t)) / DAY);
  return d <= 0 ? "Today" : d === 1 ? "Yesterday" : new Date(t).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
}

/** How many rows are drawn at first, and how many Show more adds. */
const STEP = 200;

/** A Browser Profile's history, filling a browser window in place of its page. */
export function HistoryView(props: { project: Project; profileId: string; profileName: string; onOpen: (url: string) => void; onClose: () => void }) {
  const [q, setQ] = createSignal("");
  const [mine, setMine] = createSignal(false);
  const [clearing, setClearing] = createSignal(false);
  const [limit, setLimit] = createSignal(STEP);
  const all = () => openableOn(visitsOf(props.profileId), props.project.host);
  const found = createMemo(() => {
    const ws = words(q());
    return all().filter((v) => (!mine() || v.projects.includes(props.project.id)) && ws.every((w) => `${v.title} ${v.url}`.toLowerCase().includes(w)));
  });
  const shown = createMemo(() => found().slice(0, limit()));
  const clear = (since: number, what: string) => {
    setClearing(false);
    clearHistory(props.profileId, since)
      .then(() => flash(`cleared ${what} of ${props.profileName}'s history`))
      .catch((e) => flash(`history wasn't cleared: ${e}`));
  };
  return (
    <section
      class="histview"
      aria-label="History"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.isComposing) return;
        e.stopPropagation();
        if (clearing()) setClearing(false);
        else props.onClose();
      }}
    >
      <header>
        <b>History <span>{props.profileName}</span></b>
        <span class="hv-seg">
          <button type="button" aria-pressed={!mine()} onClick={() => setMine(false)}>All projects</button>
          <button type="button" aria-pressed={mine()} onClick={() => setMine(true)}>This project</button>
        </span>
        <button type="button" class="hv-btn" aria-expanded={clearing()} onClick={() => setClearing(!clearing())}>Clear…</button>
        <button type="button" class="hv-x" title="Close history" aria-label="Close history" onClick={() => props.onClose()}><Icon name="x" size={14} /></button>
        <Show when={clearing()}>
          <div class="hv-clear">
            <span>Clear {props.profileName}'s history in every project:</span>
            <button type="button" class="hv-btn" onClick={() => clear(Date.now() - DAY / 24, "the last hour")}>Last hour</button>
            <button type="button" class="hv-btn" onClick={() => clear(Date.now() - DAY, "the last 24 hours")}>Last 24 hours</button>
            <button type="button" class="hv-btn bad" onClick={() => clear(0, "all")}>Everything</button>
            <button type="button" class="hv-btn" onClick={() => setClearing(false)}>Cancel</button>
          </div>
        </Show>
        <input
          class="hv-q"
          aria-label="Search history"
          placeholder="Search history"
          spellcheck={false}
          ref={(el) => requestAnimationFrame(() => el.focus())}
          onInput={(e) => { setQ(e.currentTarget.value); setLimit(STEP); }}
        />
      </header>
      <div class="hv-list">
        <Show when={!historyOn()}><div class="hv-none">History is off, so new pages aren't added. Turn it on in Settings › Browser.</div></Show>
        <For each={shown()} fallback={<div class="hv-none">{all().length ? "Nothing matches." : "No history yet."}</div>}>
          {(v: Visit, i) => (
            <>
              <Show when={i() === 0 || dayName(shown()[i() - 1]?.at ?? 0) !== dayName(v.at)}><h4>{dayName(v.at)}</h4></Show>
              <div class="hv-row">
                <button type="button" class="hv-go" title={v.url} onClick={() => props.onOpen(v.url)}>
                  <time>{new Date(v.at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</time>
                  <RowIcon url={v.url} title={v.title} icon={v.icon} />
                  <span class="us-t"><Marked text={v.title || bareUrl(v.url)} q={q()} /></span>
                  <span class="us-a"><Marked text={bareUrl(v.url)} q={q()} /></span>
                </button>
                <button type="button" class="hv-x" title="Remove from history" aria-label={`Remove ${v.title || v.url} from history`} onClick={() => void forgetVisit(props.profileId, v)}><Icon name="x" size={13} /></button>
              </div>
            </>
          )}
        </For>
        <Show when={found().length > limit()}>
          <button type="button" class="hv-btn hv-more" onClick={() => setLimit(limit() + STEP)}>Show more</button>
        </Show>
      </div>
    </section>
  );
}
