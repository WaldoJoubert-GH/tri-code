// A Browser Profile's history, one file per profile (browser/history.rs): loaded the first time it
// is needed and saved a moment after it changes. Matching is in histmatch.ts.

import { invoke } from "@tauri-apps/api/core";
import { createSignal } from "solid-js";
import { app } from "../../shared/state/state";
import { type Visit, addVisit, cleanUrl, patchVisit, prune, removeVisit } from "./histmatch";

const [lists, setLists] = createSignal<Readonly<Record<string, Visit[]>>>({});
const loads = new Map<string, Promise<void>>();
/** Profiles whose file couldn't be read: not saved, so what is in it isn't lost. */
const broken = new Set<string>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

const put = (profile: string, list: Visit[]) => setLists((l) => ({ ...l, [profile]: list }));

function load(profile: string): Promise<void> {
  let p = loads.get(profile);
  if (!p) {
    p = invoke<string | null>("history_load", { profile })
      .then((json) => {
        const list: unknown = json ? JSON.parse(json) : [];
        put(profile, Array.isArray(list) ? prune(list as Visit[], Date.now()) : []);
      })
      .catch((e) => {
        console.warn("history_load failed:", e);
        broken.add(profile);
        put(profile, []);
      });
    loads.set(profile, p);
  }
  return p;
}

/** A profile's visits, newest first; empty until they have loaded. */
export function visitsOf(profile: string): Visit[] {
  if (!loads.has(profile)) void load(profile);
  return lists()[profile] ?? [];
}

async function write(profile: string): Promise<void> {
  clearTimeout(timers.get(profile));
  timers.delete(profile);
  if (broken.has(profile)) return;
  await invoke("history_save", { profile, json: JSON.stringify(lists()[profile] ?? []) });
}

async function change(profile: string, f: (list: Visit[]) => Visit[], now = false): Promise<void> {
  await load(profile);
  const before = lists()[profile] ?? [];
  const after = f(before);
  if (after === before) return;
  put(profile, after);
  if (now) return write(profile);
  clearTimeout(timers.get(profile));
  timers.set(profile, setTimeout(() => void write(profile).catch((e) => console.warn("history_save failed:", e)), 800));
}

export const historyOn = () => app.settings.history !== false;

type Seen = { profile: string; url: string; host?: string };
/** The visit each page is on, so a later title or icon reaches it and a reload isn't counted again. */
const on = new Map<string, Seen>();

/** A page finished loading. */
export function recordVisit(pageId: string, profile: string, v: { url: string; title: string; icon?: string; host?: string; project: string }): void {
  const url = cleanUrl(v.url);
  const old = on.get(pageId);
  if (!historyOn() || !url) return void on.delete(pageId);
  if (old && old.url === url && old.profile === profile && old.host === v.host) return;
  on.set(pageId, { profile, url, host: v.host });
  void change(profile, (l) => addVisit(l, { ...v, url }, Date.now()));
}

/** A page's title or icon changed after it loaded. */
export function patchPage(pageId: string, url: string, patch: { title?: string; icon?: string }): void {
  const s = on.get(pageId);
  if (s && historyOn() && cleanUrl(url) === s.url) void change(s.profile, (l) => patchVisit(l, s.url, s.host, patch));
}

export const forgetPage = (pageId: string) => void on.delete(pageId);

/** Remove one page from a profile's history. */
export const forgetVisit = (profile: string, v: Visit) => change(profile, (l) => removeVisit(l, v));

/** Clear a profile's history: the visits since `since`, or all of it. Saved before it resolves. */
export async function clearHistory(profile: string, since = 0): Promise<void> {
  // Clearing everything may replace a file that can't be read.
  if (!since) {
    await load(profile);
    broken.delete(profile);
  }
  await change(profile, (l) => l.filter((v) => v.at < since), true);
}

/** Delete a profile's history file, with the rest of its data. */
export async function eraseHistory(profile: string): Promise<void> {
  clearTimeout(timers.get(profile));
  timers.delete(profile);
  for (const [id, s] of on) if (s.profile === profile) on.delete(id);
  await loads.get(profile);
  put(profile, []);
  await invoke("history_erase", { profile });
}
