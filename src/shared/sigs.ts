// Which agent signal a window shows right now, and which of them a restart would cut short.
// Kept free of UI imports so the rules can be tested on their own (restart.test.ts).

import { type AgentState, type Tab, app, live } from "./state/state";

/** What a window signals now. `working` only badges the tab strip, title bar and status line. */
export type Sig = AgentState;

/** What something other than a window's own program asks you for there, such as a Workflow's approval. */
export type Ask = { msg: string; at: number };
let askers: ((t: Tab) => Ask | null)[] = [];
/** Adds a source of asks; returns its removal. Read live, so an ask goes when its source drops it. */
export function addAsker(fn: (t: Tab) => Ask | null): () => void {
  askers = [...askers, fn];
  return () => { askers = askers.filter((x) => x !== fn); };
}
export function askOf(t: Tab): Ask | null {
  for (const fn of askers) {
    const a = fn(t);
    if (a) return a;
  }
  return null;
}

/** Blocked until answered, done and error until seen, working while it runs. A bell in a plain shell counts as blocked, and so does an ask (a Workflow waiting on you there). */
export function sigOf(t: Tab): Sig | null {
  const l = live[t.id];
  const a = l?.agent;
  if (a?.state === "blocked" || a?.state === "working") return a.state;
  if (askOf(t)) return "blocked";
  if (a && !a.seen) return a.state;
  return l?.attention ? "blocked" : null;
}

/**
 * Every agent signal the restart would cut short: working, needs you, or failed.
 * A finished agent (done) is left out; nothing is running or waiting on it.
 */
export function busySignals(): Sig[] {
  return app.projects
    .flatMap((p) => p.tabs)
    .map(sigOf)
    .filter((s): s is Sig => s !== null && s !== "done");
}
