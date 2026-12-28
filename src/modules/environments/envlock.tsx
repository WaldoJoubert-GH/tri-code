// Environment ssh options and PIN locks, on the frontend side. state.json keeps them
// (envSsh, envLocks); shared/envssh.rs in Rust applies them to every ssh call. An environment
// with a PIN starts locked. While it is locked its projects show the PIN pad instead
// of the canvas and its terminals don't start. An unlock lasts `minutes`, then it
// locks again.

import { invoke } from "@tauri-apps/api/core";
import { createStore } from "solid-js/store";
import { app, envName, hideHosts } from "../../shared/state/state";
import { clock } from "../../shared/ui/ui";
import { PinPad as Pad } from "../../shared/ui/PinPad";

/** Unlocked hosts, until when (ms). Runtime only, so a restart locks every PIN'd environment again. */
const [unlocked, setUnlocked] = createStore<Record<string, number>>({});

/** Reactive: true while `host` has a PIN and no live unlock. */
export const envLocked = (host: string) => !!app.envLocks[host] && !((unlocked[host] ?? 0) > clock());

// Its windows on the Shared Workspaces, which every project shows, are out of sight too.
hideHosts(envLocked);

/** Push every environment's ssh options and locks to Rust. Call once after loadState. */
export async function syncEnvs() {
  await Promise.all([
    ...Object.entries(app.envSsh).map(([host, ssh]) => invoke("env_ssh_set", { host, ssh })),
    ...Object.keys(app.envLocks).map((host) => invoke("env_lock", { host })),
  ]);
  setInterval(() => {
    for (const [host, until] of Object.entries(unlocked)) if (until <= Date.now()) void lockEnv(host);
  }, 5000);
}

export async function lockEnv(host: string) {
  setUnlocked(host, undefined!);
  await invoke("env_lock", { host });
}

/** Rejects with "Wrong PIN" when it doesn't match. */
export async function unlockEnv(host: string, pin: string) {
  const l = app.envLocks[host];
  if (!l) return;
  await invoke("env_unlock", { host, pin, salt: l.salt, hash: l.hash });
  setUnlocked(host, Date.now() + l.minutes * 60_000);
}

/** A just-added environment starts unlocked: its PIN was typed a moment ago. */
export function markUnlocked(host: string, minutes: number) {
  setUnlocked(host, Date.now() + minutes * 60_000);
}

/** A moved Environment's live unlock goes with it (state.moveEnvironment). */
export function moveUnlock(from: string, to: string) {
  if (unlocked[from] !== undefined) setUnlocked(to, unlocked[from]);
  setUnlocked(from, undefined!);
}

const COOLDOWN_TRIES = 5;
const COOLDOWN_MS = 30_000;
/** Wrong PINs per host, shared by the PIN pad and the Environment dialog so neither is a way round the wait. */
const tries = new Map<string, { n: number; coolUntil: number }>();

/** Check a typed PIN, which unlocks `host` when right. Returns what to show when it isn't, else "". */
export async function tryPin(host: string, pin: string): Promise<string> {
  const t = tries.get(host) ?? { n: 0, coolUntil: 0 };
  tries.set(host, t);
  if (t.coolUntil > Date.now()) return `Too many tries. Wait ${Math.ceil((t.coolUntil - Date.now()) / 1000)} s`;
  try {
    await unlockEnv(host, pin);
    t.n = 0;
    return "";
  } catch (e) {
    if (++t.n < COOLDOWN_TRIES) return String(e);
    t.n = 0;
    t.coolUntil = Date.now() + COOLDOWN_MS;
    return `Too many tries. Wait ${COOLDOWN_MS / 1000} s`;
  }
}

/** Shown in place of the canvas while the active project's environment is locked. */
export const PinPad = (props: { host: string }) => (
  <Pad title={envName(props.host)} sub="Enter the PIN to open this environment" submit={(pin) => tryPin(props.host, pin)} />
);
