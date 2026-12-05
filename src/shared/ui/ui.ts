// Small shared UI signals: the status-line flash message, the undo toast and the 1s clock.

import { createSignal } from "solid-js";
import { confirm } from "@tauri-apps/plugin-dialog";

/** Ask OK/Cancel in a native dialog. Not `window.confirm`: macOS's webview answers Cancel without asking. */
export const ask = (msg: string): Promise<boolean> => confirm(msg, { title: "tri-code" }).catch(() => window.confirm(msg));

const [flashMsg, setFlashMsg] = createSignal("");
let flashTimer: number | undefined;
export { flashMsg };

/** Show a short message in the status line for ~1.8s. */
export function flash(msg: string) {
  setFlashMsg(msg);
  clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => setFlashMsg(""), 1800);
}

export type Toast = { msg: string; undo?: () => void; actions?: { label: string; run: () => void }[]; /** How long it shows; 5s when unset. */ ms?: number };
const [toast, setToastSig] = createSignal<Toast | null>(null);
let toastTimer: number | undefined;
export { toast };

/** Show a toast (with an optional Undo button) for 5s, or its `ms`. `onExpire` runs if it was not undone. */
export function showToast(t: Toast, onExpire?: () => void) {
  const prev = pendingExpire;
  pendingExpire = undefined;
  prev?.(); // a toast replaced by a newer one counts as expired
  clearTimeout(toastTimer);
  setToastSig(t);
  pendingExpire = onExpire;
  toastTimer = window.setTimeout(() => {
    setToastSig(null);
    const f = pendingExpire;
    pendingExpire = undefined;
    f?.();
  }, t.ms ?? 5000);
}
let pendingExpire: (() => void) | undefined;

/** Hide the toast now (an action was taken). */
export function closeToast() {
  clearTimeout(toastTimer);
  const f = pendingExpire;
  pendingExpire = undefined;
  setToastSig(null);
  f?.();
}

/** One shared 1s clock for the running timer, "synced Xm ago" and timed unlocks. */
export const [clock, setClock] = createSignal(Date.now());
let clockStarted = false;
export function startClock() {
  if (clockStarted) return;
  clockStarted = true;
  setInterval(() => setClock(Date.now()), 1000);
}

/** Called by the toast's Undo button. */
export function undoToast() {
  const t = toast();
  clearTimeout(toastTimer);
  pendingExpire = undefined;
  setToastSig(null);
  t?.undo?.();
}
