// Picking Labels by search: the Tags field of the New Issue / Edit modal, and the issue's Labels
// dropdown. A project can have hundreds of Labels, so neither ever lists them without a scrollbar.

import { For, Show, createEffect, createSignal, createUniqueId, on, type JSX } from "solid-js";
import { type PlaneLabel, searchLabels } from "./issues";
import { Icon } from "../../shared/ui/lucide";
import { Popover } from "../../shared/ui/Popover";
import { Key } from "../../shared/keys/Keys";
import { isEnter } from "../../shared/ui/enterkey";

/** How many chosen Labels show before "+N more". */
const SHOWN = 6;

type Pick = { pool: PlaneLabel[]; chosen: string[]; onToggle: (id: string) => void };

/** The search text, its matches and the highlighted one, shared by both pickers. */
function useSearch(props: Pick) {
  const listId = createUniqueId();
  const [q, setQuery] = createSignal("");
  const [at, setAt] = createSignal(0);
  const found = () => searchLabels(props.pool, q());
  const hi = () => Math.max(0, Math.min(at(), found().length - 1));
  const setQ = (v: string) => { setQuery(v); setAt(0); };
  const move = (n: number) => { const len = found().length; if (len) setAt((hi() + n + len) % len); };
  /** Toggle a Label and clear the search, leaving the highlight on it. */
  const pick = (l: PlaneLabel | undefined) => {
    if (!l) return;
    setQuery("");
    setAt(props.pool.findIndex((x) => x.id === l.id));
    props.onToggle(l.id);
  };
  const optionId = (k: number) => `${listId}-${k}`;
  return { listId, optionId, q, setQ, found, hi, move, pick };
}

type Search = ReturnType<typeof useSearch>;

function Options(props: { s: Search; chosen: string[] }): JSX.Element {
  createEffect(on([props.s.hi, props.s.q], () => document.getElementById(props.s.optionId(props.s.hi()))?.scrollIntoView({ block: "nearest" })));
  return (
    // a press keeps the focus in the search box
    <div class="llist" id={props.s.listId} role="listbox" aria-label="Labels" aria-multiselectable="true" onMouseDown={(e) => e.preventDefault()}>
      <For each={props.s.found()} fallback={<div class="jempty">No label matches “{props.s.q()}”</div>}>
        {(l, k) => (
          <div
            id={props.s.optionId(k())}
            class="lopt"
            classList={{ hi: k() === props.s.hi() }}
            role="option"
            aria-selected={props.chosen.includes(l.id)}
            style={{ "--lc": l.color }}
            onClick={() => props.s.pick(l)}
          >
            <i /><span>{l.name}</span>
            <Show when={props.chosen.includes(l.id)}><Icon name="check" size={13} /></Show>
          </div>
        )}
      </For>
    </div>
  );
}

function SearchBox(props: { s: Search; open: boolean; ref: (el: HTMLInputElement) => void; onOpen?: () => void; onBlur?: () => void; onKey: (e: KeyboardEvent) => void }): JSX.Element {
  return (
    <div class="jfield">
      <Icon name="search" size={13} />
      <input
        ref={props.ref}
        role="combobox"
        aria-label="Search labels"
        aria-autocomplete="list"
        aria-controls={props.s.listId}
        aria-expanded={props.open}
        aria-activedescendant={props.open && props.s.found().length ? props.s.optionId(props.s.hi()) : undefined}
        placeholder="Search labels…"
        spellcheck={false}
        autocomplete="off"
        value={props.s.q()}
        onInput={(e) => { props.s.setQ(e.currentTarget.value); props.onOpen?.(); }}
        onClick={() => props.onOpen?.()}
        onBlur={() => props.onBlur?.()}
        onKeyDown={(e) => {
          if (e.isComposing) return;
          props.onKey(e);
        }}
      />
    </div>
  );
}

/** The modal's Tags field: the chosen Labels, and a search box whose matches drop down over the form. */
export function LabelPicker(props: Pick): JSX.Element {
  const s = useSearch(props);
  const [open, setOpen] = createSignal(false);
  const [all, setAll] = createSignal(false);
  let input!: HTMLInputElement;
  // the last one picked first, so it never lands behind "+N more"
  const chosen = () => [...props.chosen].reverse().map((id) => props.pool.find((l) => l.id === id)).filter((l): l is PlaneLabel => !!l);

  function onKey(e: KeyboardEvent) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (open()) s.move(e.key === "ArrowDown" ? 1 : -1);
      else setOpen(true);
    } else if (isEnter(e) && !e.ctrlKey && !e.metaKey) {
      // Enter in a form's input would submit it; Mod+Enter still does
      e.preventDefault();
      if (open()) s.pick(s.found()[s.hi()]);
      else setOpen(true);
    } else if (e.key === "Escape" && (open() || s.q())) {
      // the dropdown, then the search; only then the modal
      e.preventDefault();
      e.stopPropagation();
      if (open()) setOpen(false);
      else s.setQ("");
    }
  }

  return (
    <div class="lpick">
      <Show when={chosen().length}>
        <div class="lpicked">
          <For each={all() ? chosen() : chosen().slice(0, SHOWN)}>
            {(l) => (
              <span class="ltok" style={{ "--lc": l.color }}>
                <i /><b title={l.name}>{l.name}</b>
                <button type="button" title={`Remove ${l.name}`} aria-label={`Remove ${l.name}`} onClick={() => { props.onToggle(l.id); input.focus(); }}><Icon name="x" size={10} /></button>
              </span>
            )}
          </For>
          <Show when={chosen().length > SHOWN}>
            <button type="button" class="lmore" aria-expanded={all()} onClick={() => setAll(!all())}>{all() ? "Show less" : `+${chosen().length - SHOWN} more`}</button>
          </Show>
        </div>
      </Show>
      <SearchBox s={s} open={open()} ref={(el) => (input = el)} onOpen={() => setOpen(true)} onBlur={() => setOpen(false)} onKey={onKey} />
      <Show when={open()}>
        <Popover class="idrop ldrop" anchor={() => input} gap={4} onClose={() => setOpen(false)} ref={(el) => (el.style.width = `${input.offsetWidth}px`)}>
          <Options s={s} chosen={props.chosen} />
        </Popover>
      </Show>
    </div>
  );
}

/** The inside of an issue's Labels dropdown: a search over the Labels; each pick toggles one and stays open. */
export function LabelMenu(props: Pick & { title: string; onClose: () => void }): JSX.Element {
  const s = useSearch(props);

  function onKey(e: KeyboardEvent) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      s.move(e.key === "ArrowDown" ? 1 : -1);
    } else if (isEnter(e)) {
      e.preventDefault();
      s.pick(s.found()[s.hi()]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (s.q()) s.setQ("");
      else props.onClose();
    }
  }

  return (
    <>
      <div class="ttl">{props.title}</div>
      <SearchBox s={s} open ref={(el) => requestAnimationFrame(() => el.focus())} onKey={onKey} />
      <Options s={s} chosen={props.chosen} />
      <div class="lfoot"><Key k="Enter" /> toggles · <Key k="Esc" /> closes</div>
    </>
  );
}
