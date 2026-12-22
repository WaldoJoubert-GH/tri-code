// The handle between a window's side list and the rest (the Editor's file tree, Git's changes):
// drag it to size the list, drag it most of the way closed to hide it, double-click it to go
// back to the default width. With focus, the arrow keys size it and Enter hides it.
//
// The width is the window's own (its Tab's `side`), kept only when a drag ends: while it moves,
// `onLive` carries it, so the store and state.json aren't written on every pointer move.

import { viewOf } from "../screens";
import { createSignal, type JSX } from "solid-js";

/** A list dragged this narrow (as a share of its minimum) hides when let go. */
const HIDE_AT = 0.5;
const STEP = 16;

/** A side list's width: the one being dragged, else the saved one, else unset (the CSS default). */
export function useSideWidth(saved: () => number | undefined) {
  const [live, setLive] = createSignal<number | undefined>();
  return { width: () => live() ?? saved(), setLive };
}

export function SideResizer(props: {
  /** The list being sized: its left edge is where the width is measured from. */
  pane: () => HTMLElement | undefined;
  /** The narrowest it goes, and the room it always leaves the rest of the window. */
  min: number;
  rest: number;
  /** While dragging: the width to show now, or undefined when the drag ends. */
  onLive: (w: number | undefined) => void;
  /** Keep a width; undefined goes back to the default. */
  onSave: (w: number | undefined) => void;
  onHide: () => void;
  label: string;
}): JSX.Element {
  const [hiding, setHiding] = createSignal(false);
  const [now, setNow] = createSignal<number>();

  const bounds = () => {
    const pane = props.pane();
    const total = pane?.parentElement?.clientWidth ?? 0;
    return { pane, max: Math.max(props.min, total - props.rest) };
  };
  const clamp = (w: number, max: number) => Math.round(Math.min(max, Math.max(props.min, w)));

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const { pane, max } = bounds();
    if (!pane) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const left = pane.getBoundingClientRect().left;
    const { body } = viewOf(el).document;
    body.classList.add("side-sizing");
    let last = clamp(e.clientX - left, max);
    let moved = false;
    const move = (ev: PointerEvent) => {
      moved = true;
      const raw = ev.clientX - left;
      setHiding(raw < props.min * HIDE_AT);
      last = clamp(raw, max);
      setNow(last);
      props.onLive(last);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      body.classList.remove("side-sizing");
      props.onLive(undefined);
      // A press without a drag (half of a double-click) keeps what was there, default included.
      if (hiding()) props.onHide();
      else if (moved) props.onSave(last);
      setHiding(false);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const { pane, max } = bounds();
    if (!pane) return;
    const w = pane.getBoundingClientRect().width;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const next = clamp(w + (e.key === "ArrowRight" ? STEP : -STEP), max);
      setNow(next);
      props.onSave(next);
    } else if (e.key === "Home") {
      e.preventDefault();
      props.onSave(undefined);
    } else if (e.key === "Enter") {
      e.preventDefault();
      props.onHide();
    }
  };

  return (
    <div
      class="side-resizer"
      classList={{ hiding: hiding() }}
      role="separator"
      aria-orientation="vertical"
      aria-label={props.label}
      aria-valuenow={now()}
      aria-valuemin={props.min}
      tabindex={0}
      title="Drag to resize · drag closed to hide · double-click to reset"
      onPointerDown={onPointerDown}
      onDblClick={() => props.onSave(undefined)}
      onKeyDown={onKeyDown}
    />
  );
}
