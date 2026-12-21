// Plan usage in the status line, under each app's own icon: the 5-hour session and
// weekly limits of Claude (`claude_usage`) and of Command Code (`command_code_usage`,
// whose credit pool comes with it), each read with that app's own login. Command
// Code's block stays hidden until it has numbers, since most machines have no login.

import { invoke } from "@tauri-apps/api/core";
import { type JSX, For, Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { Icon } from "../../shared/ui/lucide";
import { Popover } from "../../shared/ui/Popover";
import { flash } from "../../shared/ui/ui";
import { Seg } from "../../shared/ui/settings";
import { weekTarget } from "./pace";
import { verdict } from "./verdict";
import { type TargetState, dayKey, loadSeen, saveSeen, shouldWarn, targetState } from "./warn";
import { SoundSelect, playSound } from "../signals";
import { activeProject, addTab, app, focusTab, isLocalHost, setClaudeDailyTarget, setClaudePace, setClaudeTargetSound, setClaudeUsage } from "../../shared/state/state";

type Window = { percent: number; resetsAt: string | null };
/** Command Code's pool: dollars left, and the plan's grant they come out of. */
type Credits = { remaining: number; total: number };
type Usage = { session: Window | null; weekly: Window | null; credits?: Credits };

const POLL_MS = 5 * 60_000;
// Ticks every minute so reset countdowns stay current between fetches.
const [now, setNow] = createSignal(Date.now());

/** "2h 14m", "3d 4h", or "" when unknown or past. */
function untilReset(at: string | null): string {
  if (!at) return "";
  const mins = Math.round((Date.parse(at) - now()) / 60_000);
  if (!(mins > 0)) return "";
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `${h}h ${mins % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** "$52.7", "$70": a tenth below $100, whole dollars above it. */
const money = (n: number) => `$${n >= 100 ? Math.round(n) : Math.round(n * 10) / 10}`;

// What a meter says in words: its hover text, and the facts at the top of its popover.

/** "34% used, resets in 2h 14m". */
function usedText(w: Window): string {
  const reset = untilReset(w.resetsAt);
  return `${Math.round(w.percent)}% used${reset ? `, resets in ${reset}` : ""}`;
}

/** "target 28% by now · 6% ahead", or "" without a target. */
function paceText(w: Window, target: number | undefined): string {
  if (target === undefined) return "";
  const d = Math.round(w.percent - target);
  return `target ${Math.round(target)}% by now · ${d > 0 ? `${d}% ahead` : d < 0 ? `${-d}% under` : "on pace"}`;
}

/** "$52.70 left of $70.00". */
const creditsText = (c: Credits) => `$${c.remaining.toFixed(2)} left of $${c.total.toFixed(2)}`;

/** `target`: where a pace line goes, % of this limit (pace.ts); undefined draws none. */
function Meter(props: { label: string; w: Window; target?: number }) {
  const pct = () => Math.round(props.w.percent);
  const level = () => (pct() >= 90 ? "bad" : pct() >= 70 ? "warn" : "ok");
  const reset = () => untilReset(props.w.resetsAt);
  const pace = () => paceText(props.w, props.target);
  return (
    <span class="meter" data-level={level()} title={`${props.label}: ${usedText(props.w)}${pace() ? `\n${pace()}` : ""}`}>
      {props.label}
      <i
        classList={{ paced: props.target !== undefined }}
        style={{ "--pct": `${Math.min(100, pct())}%`, "--target": props.target !== undefined ? `${props.target}%` : undefined }}
      />
      <b>{pct()}%</b>
      <Show when={reset()}>
        <em>{reset()}</em>
      </Show>
    </span>
  );
}

/** The credit pool, drawn like the limits: the bar fills as it is spent, the text says what is left. */
function CreditsMeter(props: { c: Credits }) {
  const spent = () => (props.c.total > 0 ? Math.min(100, Math.max(0, ((props.c.total - props.c.remaining) / props.c.total) * 100)) : 0);
  const level = () => (spent() >= 90 ? "bad" : spent() >= 70 ? "warn" : "ok");
  const title = () => `credits: ${creditsText(props.c)}`;
  return (
    <span class="meter" data-level={level()} title={title()}>
      <i style={{ "--pct": `${spent()}%` }} />
      <b>{money(props.c.remaining)}</b>
      <em>/{money(props.c.total)}</em>
    </span>
  );
}

/** How to sign in to a provider from its meter: the command a terminal runs, and how to hide the meter instead. */
type SignIn = { command: string; hide: () => void };

// The open meter popover's anchor (sign-in, or a provider's settings): one meter's button while it
// is open. Module-level so Escape (hotkeys.ts) can close it like the other popups.
const [popAnchor, setPopAnchor] = createSignal<HTMLElement | null>(null);
export const usagePopOpen = () => popAnchor() !== null;
export const closeUsagePop = () => setPopAnchor(null);

/** Run `command` in a new terminal of a project on this machine, where the login is read from: the
 *  active project when it is local, else the first local one. False when there is none. */
function inLocalTerminal(name: string, command: string): boolean {
  const a = activeProject();
  const p = a && isLocalHost(a.host) ? a : app.projects.find((x) => isLocalHost(x.host) && !x.parent) ?? app.projects.find((x) => isLocalHost(x.host));
  if (!p) return false;
  const id = addTab(p.id, "term", { agent: { id: `signin-${name}`, name, command, icon: "log-in" } });
  focusTab(p.id, id);
  return true;
}

export default function ClaudeUsage() {
  const target = (w: Window) => weekTarget(app.settings.claudeDailyTarget, w.resetsAt, now(), app.settings.claudePace ?? "day");
  return (
    <Meters
      name="Claude"
      icon="asterisk"
      load={() => invoke<Usage>("claude_usage")}
      weekTarget={target}
      warnSound={() => app.settings.claudeTargetSound ?? "chime"}
      signIn={{ command: "claude auth login", hide: () => setClaudeUsage(false) }}
      settings={{
        title: "Pace target",
        summary: () => {
          const t = app.settings.claudeDailyTarget;
          return t ? `${t}%/day · ${app.settings.claudePace === "smooth" ? "smooth" : "per day"}` : "off";
        },
        body: () => <ClaudeTargets />,
      }}
      hide={() => setClaudeUsage(false)}
    />
  );
}

/** Daily targets offered as one press; any other is typed in Custom. */
const TARGETS = [10, 12, 14, 15, 20];

/** The week meter's pace line, set from the meter itself: the same two settings as Settings › Status line. */
function ClaudeTargets() {
  const daily = () => app.settings.claudeDailyTarget;
  return (
    <>
      <span class="uv-lbl" id="usage-target">Daily target</span>
      <div class="uv-row">
        <div class="uv-chips" role="group" aria-labelledby="usage-target">
          <button type="button" aria-pressed={!daily()} onClick={() => setClaudeDailyTarget(undefined)}>off</button>
          <For each={TARGETS}>
            {(t) => (
              <button type="button" aria-pressed={daily() === t} onClick={() => setClaudeDailyTarget(t)}>
                {t}%
              </button>
            )}
          </For>
        </div>
        <span class="px">
          <input
            type="number" inputmode="decimal" min={0} max={100} step={1} placeholder="—" aria-label="Custom daily target, % a day"
            value={daily() ?? ""} onInput={(e) => setClaudeDailyTarget(e.currentTarget.value === "" ? undefined : +e.currentTarget.value)}
          />
          %
        </span>
      </div>
      <div class="uv-row">
        <span class="uv-lbl" aria-hidden="true">Line moves</span>
        <Seg label="Pace line moves" value={app.settings.claudePace ?? "day"} items={[["day", "Per day"], ["smooth", "Smoothly"]]} set={setClaudePace} />
      </div>
      <div class="uv-row">
        <span class="uv-lbl" aria-hidden="true">Warning sound</span>
        <SoundSelect
          class="uv-sound"
          label="Target warning sound"
          value={app.settings.claudeTargetSound ?? "chime"}
          onPick={(id) => {
            setClaudeTargetSound(id);
            playSound(id);
          }}
        />
      </div>
      <small>
        The line on the week meter: where your daily target puts you by now. Per day, it jumps when each day of the week begins; smoothly, it
        creeps through the day. A warning pops up, with its sound, when you get within 5% of it and again when you pass it.
      </small>
    </>
  );
}

/** "Fri 3 PM": when a forecast lands, in the user's locale. */
const whenText = (ms: number) => new Date(ms).toLocaleString(undefined, { weekday: "short", hour: "numeric" });

/** One limit, small, under the verdict: its name, % used and time to reset, and its bar with the pace line. */
function Mini(props: { label: string; tint: string; w: Window; target?: number }) {
  const pct = () => Math.round(props.w.percent);
  const reset = () => untilReset(props.w.resetsAt);
  const pace = () => paceText(props.w, props.target);
  return (
    <div class="uv-mini" data-level={pct() >= 90 ? "bad" : pct() >= 70 ? "warn" : "ok"} style={{ "--tint": props.tint }} title={`${props.label}: ${usedText(props.w)}${pace() ? `\n${pace()}` : ""}`}>
      <span class="k">{props.label}</span>
      <span class="v">
        {pct()}%<Show when={reset()}><small>· {reset()}</small></Show>
      </span>
      <i classList={{ paced: props.target !== undefined }} style={{ "--p": `${Math.min(100, pct())}%`, "--t": `${props.target ?? 0}%` }} />
    </div>
  );
}

/** Command Code's limits, from the billing surface its own `/usage` reads. Quiet: an app you may
 *  not be signed in to, so it says nothing until it has numbers. */
export const CommandCodeUsage = () => (
  <Meters name="Command Code" icon="command" load={() => invoke<Usage>("command_code_usage")} quiet />
);

/** One provider's meters: fetched on mount, every 5 minutes, and on click. `quiet` renders nothing
 *  until it has data, so a missing login is not an error on screen. `weekTarget` puts a pace line
 *  on the week meter. With `signIn`, a missing login says "sign in" and a click on it opens a
 *  popover offering to sign in. With `settings`, a click otherwise opens a popover with them (and
 *  refreshes); without, a click only refreshes. `hide` puts a Hide usage button in the popovers. */
function Meters(props: {
  name: string;
  icon: string;
  load: () => Promise<Usage>;
  quiet?: boolean;
  weekTarget?: (w: Window) => number | undefined;
  /** With a week target: warn, with this sound, when the week gets near or past it (warn.ts). */
  warnSound?: () => string;
  signIn?: SignIn;
  /** Settings folded under the popover's meters: a title, what they are set to now, and the controls. */
  settings?: { title: string; summary: () => string; body: () => JSX.Element };
  hide?: () => void;
}) {
  const [usage, setUsage] = createSignal<Usage | null>(null);
  const [error, setError] = createSignal("");
  const [loading, setLoading] = createSignal(false);
  let button!: HTMLButtonElement;
  const signedOut = () => !!props.signIn && !usage() && /not signed in/i.test(error());
  const popOpen = () => popAnchor() === button;
  const hasPop = () => signedOut() || !!props.settings;

  // After Sign in, check every few seconds until the login lands, for a few minutes at most.
  let watch: ReturnType<typeof setInterval> | undefined;
  const stopWatch = () => {
    clearInterval(watch);
    watch = undefined;
  };

  const refresh = () => {
    setLoading(true);
    return props
      .load()
      .then((u) => {
        // Signed in from the sign-in popover: it has done its job.
        if (signedOut() && popOpen()) closeUsagePop();
        setUsage(u);
        setError("");
        stopWatch();
        checkTarget();
      })
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  };

  const weekT = () => {
    const w = usage()?.weekly;
    return w ? props.weekTarget?.(w) : undefined;
  };
  const v = () => {
    const u = usage();
    return u && verdict(u.session, u.weekly, weekT(), now());
  };

  // The target warning: where the week is against its target, and the toast while one is up.
  const tState = (): TargetState | undefined => {
    const w = usage()?.weekly;
    return w ? targetState(w.percent, weekT()) : undefined;
  };
  const [warning, setWarning] = createSignal<{ state: Exclude<TargetState, "under">; week: number; target: number } | null>(null);
  /** After each fetch: warn if the week has moved into near or past since the last warning today. */
  const checkTarget = () => {
    const w = usage()?.weekly, t = weekT(), s = tState();
    const day = w && dayKey(w.resetsAt, Date.now());
    if (!props.warnSound || !w || t === undefined || !s || !day) return;
    const r = shouldWarn(s, day, loadSeen());
    saveSeen(r.seen);
    if (!r.warn || s === "under") return;
    setWarning({ state: s, week: w.percent, target: t });
    if (!app.notify.dnd) playSound(props.warnSound());
  };
  // A target raised (or turned off) out of near or past takes the toast with it.
  createEffect(() => {
    const s = tState();
    if (s !== "near" && s !== "past") setWarning(null);
  });
  // A target lowered into near or past warns too, once it has stopped changing (typing 14 passes 1).
  let settle: ReturnType<typeof setTimeout> | undefined;
  createEffect(() => {
    weekT();
    clearTimeout(settle);
    settle = setTimeout(checkTarget, 1500);
  });
  onCleanup(() => clearTimeout(settle));
  /** Not today: no more warnings until the next day of the week. */
  const notToday = () => {
    const seen = loadSeen();
    if (seen) saveSeen({ ...seen, dismissed: true });
    setWarning(null);
  };

  const hide = () => {
    closeUsagePop();
    props.hide?.();
  };

  const signIn = (s: SignIn) => {
    if (!inLocalTerminal(`${props.name} sign-in`, s.command)) return flash(`open a project on this machine first: ${props.name} signs in in one of its terminals`);
    closeUsagePop();
    stopWatch();
    const until = Date.now() + 5 * 60_000;
    watch = setInterval(() => (Date.now() > until ? stopWatch() : refresh()), 4_000);
  };

  onMount(() => {
    refresh();
    const poll = setInterval(refresh, POLL_MS);
    const clock = setInterval(() => setNow(Date.now()), 60_000);
    onCleanup(() => {
      clearInterval(poll);
      clearInterval(clock);
      stopWatch();
      if (popOpen()) closeUsagePop();
    });
  });

  return (
    <Show when={!props.quiet || usage()}>
      <button
        ref={button}
        class="usage"
        aria-label={`${props.name} usage`}
        aria-haspopup={hasPop() ? "dialog" : undefined}
        aria-expanded={hasPop() ? popOpen() : undefined}
        title={
          signedOut()
            ? `Not signed in to ${props.name} · click to sign in`
            : error()
              ? `${props.name} usage unavailable: ${error()}`
              : `${props.name} usage · click for ${props.settings ? "targets" : "a refresh"}`
        }
        onClick={() => {
          if (popOpen()) return closeUsagePop();
          if (!signedOut()) void refresh();
          if (hasPop()) {
            setWarning(null);
            setPopAnchor(button);
          }
        }}
      >
        <span class="who">
          <Icon name={props.icon} size={12} />
        </span>
        <Show when={usage()} fallback={<span class="na">{signedOut() ? "sign in" : error() ? "unavailable" : "…"}</span>}>
          {(u) => (
            <>
              <Show when={u().session}>{(w) => <Meter label="session" w={w()} />}</Show>
              <Show when={u().weekly}>{(w) => <Meter label="week" w={w()} target={props.weekTarget?.(w())} />}</Show>
              <Show when={u().credits}>{(c) => <CreditsMeter c={c()} />}</Show>
              <Show when={props.warnSound && (tState() === "near" || tState() === "past")}>
                <span
                  class="usage-tdot"
                  data-level={tState() === "past" ? "bad" : "warn"}
                  title={tState() === "past" ? "Past today's target" : "Nearly at today's target"}
                />
              </Show>
            </>
          )}
        </Show>
      </button>
      <Show when={!popOpen() && warning()}>
        {(wn) => {
          const d = () => Math.abs(Math.round(wn().week - wn().target));
          return (
            <Popover class="pop usage-toast" role="dialog" label={`${props.name} target warning`} anchor={button} side="above-end" onClose={() => {}}>
              <div class="ut" data-level={wn().state === "past" ? "bad" : "warn"} role="status">
                <span class="ut-ic">
                  <Icon name={wn().state === "past" ? "triangle-alert" : "gauge"} size={16} />
                </span>
                <h3>{wn().state === "past" ? `Past today's ${props.name} target` : `Nearly at today's ${props.name} target`}</h3>
                <button type="button" class="ut-x" aria-label="Close" onClick={() => setWarning(null)}>
                  <Icon name="x" size={13} />
                </button>
                <p>
                  You've used <b>{Math.round(wn().week)}%</b> of the week; your target puts you at <b>{Math.round(wn().target)}%</b> by now.{" "}
                  {wn().state === "past" ? <>That's <b>{d()}%</b> over.</> : <><b>{d()}%</b> left for today.</>}
                </p>
                <div class="ut-acts">
                  <button
                    type="button"
                    class="ut-open"
                    onClick={() => {
                      setWarning(null);
                      setPopAnchor(button);
                    }}
                  >
                    Open usage
                  </button>
                  <button type="button" class="ut-later" onClick={notToday}>
                    Not today
                  </button>
                </div>
              </div>
            </Popover>
          );
        }}
      </Show>
      <Show when={popOpen() && !signedOut() && props.settings}>
        {(settings) => (
          <Popover class="pop usage-pop" role="dialog" label={`${props.name} usage`} anchor={button} side="above-end" onClose={closeUsagePop}>
            <div class="uv" data-level={v()?.level ?? "warn"}>
              <div class="uv-top">
                <span class="uv-badge">{v()?.badge ?? (error() ? "Unavailable" : "Loading")}</span>
                <button
                  type="button"
                  class="uv-refresh"
                  classList={{ spin: loading() }}
                  title="Refresh now (it also refreshes every 5 minutes)"
                  aria-label="Refresh"
                  onClick={() => void refresh()}
                >
                  <Icon name="refresh-cw" size={12} />
                </button>
              </div>
              <Show when={v()} fallback={<h2>{error() ? `Couldn't read ${props.name}'s usage` : "Reading usage…"}</h2>}>
                {(v) => <h2>{v().runsOut ? v().headline.replace("{runsOut}", whenText(v().runsOut!)) : v().headline}</h2>}
              </Show>
              <Show when={usage()}>
                {(u) => (
                  <p>
                    <Show when={u().weekly} fallback={<Show when={u().session}>{(w) => <>It resets in <b>{untilReset(w().resetsAt) || "—"}</b>.</>}</Show>}>
                      {(w) => (
                        <>
                          You've used <b>{Math.round(w().percent)}%</b> of the week
                          <Show when={weekT()}>{(t) => <>; your target puts you at <b>{Math.round(t())}%</b> by now</>}</Show>.
                          <Show when={untilReset(w().resetsAt)}>{(r) => <> It resets in <b>{r()}</b>.</>}</Show>
                        </>
                      )}
                    </Show>
                  </p>
                )}
              </Show>
              <Show when={error()}>
                <p class="uv-err">{usage() ? "Couldn't refresh: " : ""}{error()}</p>
              </Show>
            </div>
            <Show when={usage()}>
              {(u) => (
                <div class="uv-minis">
                  <Show when={u().session}>{(w) => <Mini label="Session" tint="var(--accent)" w={w()} />}</Show>
                  <Show when={u().weekly}>{(w) => <Mini label="Week" tint="var(--violet)" w={w()} target={weekT()} />}</Show>
                  <Show when={u().credits}>
                    {(c) => (
                      <div class="uv-mini" style={{ "--tint": "var(--ok)" }} title={`credits: ${creditsText(c())}`}>
                        <span class="k">Credits</span>
                        <span class="v">
                          {money(c().remaining)}
                          <small>of {money(c().total)}</small>
                        </span>
                      </div>
                    )}
                  </Show>
                </div>
              )}
            </Show>
            <details class="uv-set">
              <summary>
                {settings().title}
                <span class="now">{settings().summary()}</span>
              </summary>
              <div class="uv-body">{settings().body()}</div>
            </details>
            <Show when={props.hide}>
              <div class="uv-foot">
                <button type="button" class="quiet" onClick={hide}>
                  Hide usage
                </button>
              </div>
            </Show>
          </Popover>
        )}
      </Show>
      <Show when={popOpen() && signedOut() && props.signIn}>
        {(s) => (
          <Popover
            class="pop usage-pop"
            role="dialog"
            label={`Sign in to ${props.name}`}
            anchor={button}
            side="above-end"
            onClose={closeUsagePop}
            ref={(el) => requestAnimationFrame(() => el.querySelector<HTMLButtonElement>("button.uv-cta")?.focus())}
          >
            <div class="uv" data-level="out">
              <div class="uv-top">
                <span class="uv-badge">Not signed in</span>
              </div>
              <h2>Sign in to {props.name} to see your limits here</h2>
              <p>
                The meters read {props.name}'s own login on this machine. <code>{s().command}</code> runs in a terminal and your browser finishes it.
              </p>
              <div class="uv-actions">
                <button type="button" class="uv-cta" onClick={() => signIn(s())}>
                  <Icon name="log-in" size={13} /> Sign in
                </button>
                <button type="button" class="quiet" onClick={() => { closeUsagePop(); s().hide(); }}>
                  Hide usage
                </button>
              </div>
            </div>
          </Popover>
        )}
      </Show>
    </Show>
  );
}
