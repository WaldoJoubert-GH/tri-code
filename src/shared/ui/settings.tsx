// Settings' building blocks, for every page (Settings.tsx and the modules' own): a Section is a heading
// over a card of rows, a Setting is one row of it, what it is on the left and its control on the right.
// Settings' search filters these in place, so a match keeps its working control (chosen from
// design/settings-search.html, variant A): a Setting stays when every word typed starts a word of its
// label, description, keywords, choices, section or page; a Section with none left hides (styles.css),
// and each matching Setting adds itself to its page's count.

import { For, Show, createContext, createEffect, createMemo, createSignal, onCleanup, onMount, useContext, type JSX } from "solid-js";
import { Icon } from "./lucide";

/** What a page's Settings filter by. Outside a search `words` is empty and nothing hides. */
export type Find = {
  words: () => string[];
  /** The page's name, which every one of its Settings matches. */
  page: string;
  /** A matching Setting adds 1 while it matches. */
  count?: (n: number) => void;
  /** Leave the search for this page, at `section`. */
  open?: (section: string) => void;
};

export const FindContext = createContext<Find>({ words: () => [], page: "" });
const SectionTitle = createContext("");

/** The words of a search, lower case. */
export const findWords = (q: string) => q.toLowerCase().split(/\s+/).filter(Boolean);
const reEsc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Every word starts a word of `text`: "port" finds Port and HTTPS port, not Export. */
export const findMatch = (text: string, words: string[]) =>
  words.every((w) => new RegExp(`(^|[^\\p{L}\\p{N}])${reEsc(w)}`, "iu").test(text));

/** A heading over a card of Settings, with an optional note under the card. */
export function Section(props: { title: string; note?: JSX.Element; children: JSX.Element }) {
  const find = useContext(FindContext);
  return (
    <section class="set-sec" data-section={props.title}>
      <Show when={find.open && find.words().length} fallback={<h4>{props.title}</h4>}>
        <h4>
          <button type="button" title={`Open ${find.page} › ${props.title}`} onClick={() => find.open!(props.title)}>
            {props.title}<Icon name="arrow-right" size={12} />
          </button>
        </h4>
      </Show>
      <SectionTitle.Provider value={props.title}>
        <div class="set-card">{props.children}</div>
      </SectionTitle.Provider>
      <Show when={props.note}><p class="note">{props.note}</p></Show>
    </section>
  );
}

/** One row: the label (and what it does) on the left, the control on the right. */
export function Setting(props: {
  label: JSX.Element;
  desc?: JSX.Element;
  /** Other words it should be found by: "dark" for Theme, "shortcut" for a hotkey. */
  keywords?: string;
  /** The control goes under the text at full width: a list, a text box, a form. */
  wide?: boolean;
  /** Not the default: the row shows a dot, and its reset button (with onReset) can be pressed. */
  changed?: boolean;
  onReset?: () => void;
  resetTitle?: string;
  /** Under the row at full width: a warning, examples, a confirmation. */
  below?: JSX.Element;
  class?: string;
  children?: JSX.Element;
}) {
  const find = useContext(FindContext);
  const section = useContext(SectionTitle);
  let el!: HTMLDivElement;
  // The text is read off the row, so a label or description with keys or code in it is found too.
  const [mounted, setMounted] = createSignal(false);
  onMount(() => setMounted(true));
  const shown = createMemo(() => {
    const words = find.words();
    if (!words.length || !mounted()) return true;
    const choices = [...el.querySelectorAll(".set-ctl [role=radio]")].map((b) => b.textContent);
    return findMatch([el.querySelector(".set-tx")?.textContent, props.keywords, section, find.page, ...choices].join(" "), words);
  });
  createEffect(() => {
    const count = find.count;
    if (!count || !find.words().length || !shown()) return;
    count(1);
    onCleanup(() => count(-1));
  });
  return (
    <div
      ref={el}
      class={`set-row${props.class ? ` ${props.class}` : ""}`}
      classList={{ wide: !!props.wide, changed: !!props.changed }}
      hidden={!shown()}
    >
      <div class="set-tx">
        <span class="set-lbl">{props.label}</span>
        <Show when={props.desc}><span class="set-desc">{props.desc}</span></Show>
      </div>
      <div class="set-ctl">{props.children}</div>
      <Show when={props.onReset}>
        <button type="button" class="set-reset" title={props.resetTitle ?? "Back to the default"} aria-label={props.resetTitle ?? "Back to the default"} disabled={!props.changed} onClick={() => props.onReset!()}>
          <Icon name="rotate-ccw" size={13} />
        </button>
      </Show>
      <Show when={props.below}><div class="set-below">{props.below}</div></Show>
    </div>
  );
}

/** A two-or-more-way choice as a segmented control: [value, name, title?, lucide icon?] each.
 *  It keys as native radios do: one Tab stop (the checked one), and the arrow keys, Home and End
 *  move the choice and the focus together. */
export function Seg<T>(props: { label: string; value: T; items: readonly (readonly [T, string, string?, string?])[]; set: (v: T) => void; disabled?: boolean }) {
  const at = () => props.items.findIndex(([v]) => v === props.value);
  const onKeyDown = (e: KeyboardEvent) => {
    const n = props.items.length, k = at();
    const to = e.key === "ArrowRight" || e.key === "ArrowDown" ? (k + 1) % n
      : e.key === "ArrowLeft" || e.key === "ArrowUp" ? (k - 1 + n) % n
      : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
    if (to < 0 || props.disabled) return;
    e.preventDefault();
    props.set(props.items[to][0]);
    ((e.currentTarget as HTMLElement).children[to] as HTMLElement | undefined)?.focus();
  };
  return (
    <span class="set-seg" role="radiogroup" aria-label={props.label} onKeyDown={onKeyDown}>
      <For each={props.items}>
        {([v, name, title, icon], i) => (
          <button
            type="button" role="radio" aria-checked={props.value === v} tabindex={i() === Math.max(0, at()) ? 0 : -1}
            title={title} disabled={props.disabled} onClick={() => props.set(v)}
          >
            <Show when={icon}><Icon name={icon!} size={12} /></Show>
            {name}
          </button>
        )}
      </For>
    </span>
  );
}

/** On and Off, as a Seg. */
export const OnOff = (props: { label: string; on: boolean; set: (on: boolean) => void; names?: [string, string] }) => (
  <Seg label={props.label} value={props.on} items={[[true, props.names?.[0] ?? "On"], [false, props.names?.[1] ?? "Off"]]} set={props.set} />
);
