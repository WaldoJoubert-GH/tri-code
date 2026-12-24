// The git window's Actions tab (design/git-actions-prototype.html, variant B): the repo's runs in the
// left column, and the picked run's jobs, steps and log in the right pane. Store: actions.ts.

import { For, Show, createMemo, createSignal, onCleanup, type JSX } from "solid-js";
import { onDocuments } from "../../shared/screens";
import { type Project, type Tab, focusTab, space, tabName } from "../../shared/state/state";
import { Icon } from "../../shared/ui/lucide";
import { clock, flash } from "../../shared/ui/ui";
import { copyText } from "../../shared/ui/clipboard";
import { agentTarget } from "../agents";
import { openUrlInProject } from "../browser";
import { openFile } from "../editor";
import { pasteText } from "../terminal";
import {
  actionsOf, columnsOf, failureNote, findFile, jobOf, jobsOf, listOf, loadStartable, runAction, runOf, selectJob, selectRun, setFilter, setFull,
  startBranch, startWorkflow,
} from "./actions";
import { gitOf } from "./git";
import {
  type Job, type LogPart, type Run, type RunState, active, ago, duration, fileTokens, isError, repoPath, runSeconds, secondsOf, shown, stateOf,
  usualSeconds, whyFailed, wordOf,
} from "./runs";

const ICONS: Record<RunState, string> = { pass: "circle-check", fail: "circle-x", off: "circle-minus", wait: "clock", run: "" };

/** A state's icon; one that is going spins, as a PR's checks do. */
export function RunIcon(props: { of: { status: string; conclusion: string | null } }): JSX.Element {
  const s = () => stateOf(props.of);
  return (
    <span class={`a-st ${s()}`} role="img" aria-label={wordOf(props.of)} title={wordOf(props.of)}>
      <Show when={s() !== "run"}><Icon name={ICONS[s()]} /></Show>
    </span>
  );
}

/** The left column: which branch, Run workflow, and the runs, newest first. */
export function RunList(props: { project: Project }): JSX.Element {
  const p = () => props.project;
  const a = () => actionsOf(p());
  const list = () => listOf(p());
  const branch = () => gitOf(p().id).status?.branch;
  const [starting, setStarting] = createSignal(false);
  let menuEl: HTMLSpanElement | undefined;
  onCleanup(onDocuments("pointerdown", (e) => { if (!menuEl?.contains(e.target as Node)) setStarting(false); }));
  return (
    <>
      <div class="a-bar">
        <span class="g-seg" role="group" aria-label="Which runs">
          <button aria-pressed={a().filter === "all"} onClick={() => setFilter(p(), "all")}>All</button>
          <button aria-pressed={a().filter === "branch"} disabled={!branch()} title={`Only runs on ${branch() ?? "a branch"}`} onClick={() => setFilter(p(), "branch")}>
            <span class="a-ell">{branch() ?? "branch"}</span>
          </button>
        </span>
        <span class="grow" />
        <span class="g-split" ref={menuEl} onFocusOut={(e) => { if (!menuEl?.contains(e.relatedTarget as Node | null)) setStarting(false); }}
          onKeyDown={(e) => { if (e.key === "Escape" && starting()) { e.stopPropagation(); setStarting(false); } }}>
          <button class="g-btn sm a-start" aria-haspopup="menu" aria-expanded={starting()} disabled={!list()?.runs}
            onClick={() => { setStarting(!starting()); if (starting()) void loadStartable(p()); }}>
            <Icon name="play" size={13} />Run workflow
          </button>
          <Show when={starting()}>
            <div class="g-menu" role="menu" tabindex="-1">
              <div class="g-group a-on">On {startBranch(p())}</div>
              <Show when={a().startable?.list} fallback={<div class="g-hint pad">{a().startable?.error ?? "Reading the workflows…"}</div>}>
                <For each={a().startable!.list} fallback={<div class="g-hint a-none">No workflow here can be started by hand. One can once it has <code>workflow_dispatch</code> under <code>on:</code>.</div>}>
                  {(w) => (
                    <button role="menuitem" title={w.inputs ? "It asks for inputs: fill them in on GitHub" : undefined}
                      onClick={() => { setStarting(false); if (w.inputs) openUrlInProject(p().id, w.url); else void startWorkflow(p(), w); }}>
                      <Icon name={w.inputs ? "external-link" : "play"} />{w.name}<Show when={w.inputs}><span class="keycaps g-hint">has inputs</span></Show>
                    </button>
                  )}
                </For>
              </Show>
            </div>
          </Show>
        </span>
      </div>
      <div class="g-lists">
        <Show when={list()?.error}><div class="g-note bad">{list()!.error}</div></Show>
        <Show when={list()?.runs} fallback={<Show when={!list()?.error}><div class="g-note">Reading runs…</div></Show>}>
          <For each={list()!.runs} fallback={
            <Show when={!list()!.error}>
              <div class="g-note">{a().filter === "branch" ? `No runs on ${branch()} yet.` : "No runs yet. Workflows in .github/workflows show their runs here."}</div>
            </Show>
          }>
            {(r) => (
              <button type="button" class="a-run" classList={{ sel: a().sel === r.id }} aria-current={a().sel === r.id || undefined}
                title={`${r.title}\n${r.name} #${r.number} · ${wordOf(r)}`} onClick={() => selectRun(p(), r)}>
                <RunIcon of={r} />
                <span class="two">
                  <span class="a-ell">{r.title}</span>
                  <small class="a-ell">{r.name} #{r.number} · {r.branch ?? r.event} · {ago(r.started, clock())}</small>
                </span>
                <span class="t">{stateOf(r) === "wait" ? wordOf(r) : duration(runSeconds(r, active(r) ? clock() : 0))}</span>
              </button>
            )}
          </For>
        </Show>
      </div>
    </>
  );
}

const jobTime = (j: { status: string; conclusion: string | null; started: string | null; completed: string | null }) => {
  const s = stateOf(j);
  return s === "wait" || s === "off" ? wordOf(j) : duration(secondsOf(j.started, j.completed, s === "run" ? clock() : 0));
};

/** How wide the log's lines are, in characters: they scroll sideways, as a compiler's drawings need, up to a point. */
const widthOf = (parts: LogPart[]) => ({ "--cols": Math.min(300, Math.max(0, ...parts.map((x) => Math.max(0, ...x.lines.map((l) => l.length))))) });

/** Lines of a full log kept in the page: the end is where a job fails. */
const MOST = 20_000;
const CHUNK = 100;

/** The right pane: the picked run. */
export function RunView(props: { project: Project; tab: Tab }): JSX.Element {
  const p = () => props.project;
  const a = () => actionsOf(p());
  const run = () => runOf(p());
  return (
    <Show when={run()} fallback={<div class="g-note">{listOf(p())?.runs?.length ? "Pick a run to see its jobs." : ""}</div>}>
      {(r) => {
        const read = () => jobsOf(p(), r());
        const job = () => (read()?.jobs ? jobOf(p(), read()!.jobs!) : undefined);
        const usual = createMemo(() => (active(r()) ? usualSeconds(listOf(p())?.runs ?? [], r()) : undefined));
        const took = () => runSeconds(r(), active(r()) ? clock() : 0);
        return (
          <>
            <RunHead p={p()} tab={props.tab} run={r()} took={took()} usual={usual()} />
            <Show when={!read()?.error} fallback={<div class="g-note bad">{read()!.error}</div>}>
              <Show when={read()?.jobs} fallback={<div class="g-note">Reading jobs…</div>}>
                {(jobs) => (
                  <Show when={job()} fallback={<div class="g-note">{active(r()) ? "No jobs yet." : "This run has no jobs: GitHub couldn't start it. Open it on GitHub to see why."}</div>}>
                    {(j) => (
                      <>
                        <Graph p={p()} run={r()} jobs={jobs()} job={j()} />
                        <JobView p={p()} tab={props.tab} run={r()} job={j()} full={a().full} />
                      </>
                    )}
                  </Show>
                )}
              </Show>
            </Show>
          </>
        );
      }}
    </Show>
  );
}

function RunHead(props: { p: Project; tab: Tab; run: Run; took?: number; usual?: number }): JSX.Element {
  const r = () => props.run;
  const [sure, setSure] = createSignal(false);
  const sending = () => actionsOf(props.p).sending === r().id;
  return (
    <div class="a-head">
      <div class="g-crow">
        <button class="g-icon a-back" title="Back to the runs" aria-label="Back to the runs" onClick={() => selectRun(props.p, undefined)}><Icon name="arrow-left" /></button>
        <RunIcon of={r()} />
        <h3 class="a-ell">{r().name} <span class="g-hint">#{r().number}{r().attempt > 1 ? `, attempt ${r().attempt}` : ""}</span></h3>
        <span class="grow" />
        <button class="g-icon" title="Open on GitHub" aria-label="Open on GitHub" onClick={() => openUrlInProject(props.p.id, r().url, props.tab.id)}><Icon name="external-link" /></button>
        <button class="g-icon a-close" title="Close the run" aria-label="Close the run" onClick={() => selectRun(props.p, undefined)}><Icon name="x" /></button>
      </div>
      <div class="g-row">
        <span class="g-hint">
          {r().event.replace(/_/g, " ")} · <span class="g-mono">{r().branch}</span> · <span class="sha">{r().sha.slice(0, 7)}</span> · {wordOf(r())}
          <Show when={stateOf(r()) !== "wait"}>{active(r()) ? ", " : " in "}{duration(props.took)}<Show when={props.usual}> of about {duration(props.usual)}</Show></Show>
        </span>
        <span class="grow" />
        <Show when={active(r())} fallback={
          <button class="g-btn sm" disabled={sending()} onClick={() => void runAction(props.p, r(), stateOf(r()) === "fail" ? "rerun-failed" : "rerun")}>
            <Icon name="rotate-cw" size={13} />{sending() ? "Asking GitHub…" : stateOf(r()) === "fail" ? "Re-run failed jobs" : "Re-run"}
          </button>
        }>
          <Show when={sure()} fallback={<button class="g-btn sm" disabled={sending()} onClick={() => setSure(true)}><Icon name="square" size={13} />Cancel run…</button>}>
            <button class="g-btn sm" onClick={() => setSure(false)}>Keep it going</button>
            <button class="g-btn sm danger" ref={(el) => queueMicrotask(() => el.focus())} onClick={() => { setSure(false); void runAction(props.p, r(), "cancel"); }}>Cancel run</button>
          </Show>
        </Show>
      </div>
      <Show when={props.usual && stateOf(r()) === "run"}>
        <div class="a-track"><i style={{ width: `${Math.min(97, ((props.took ?? 0) / props.usual!) * 100)}%` }} /></div>
      </Show>
    </div>
  );
}

/** The jobs in the order they need each other; without the workflow file, one row that wraps. */
function Graph(props: { p: Project; run: Run; jobs: Job[]; job: Job }): JSX.Element {
  const cols = createMemo(() => columnsOf(props.p, props.run, props.jobs));
  const Node = (n: { j: Job }) => (
    <button class="a-node" aria-pressed={n.j.id === props.job.id} title={`${n.j.name} · ${wordOf(n.j)}`} onClick={() => selectJob(props.p, n.j)}>
      <RunIcon of={n.j} /><span class="a-ell">{n.j.name}</span><span class="t">{jobTime(n.j)}</span>
    </button>
  );
  return (
    <div class="a-graph" classList={{ flat: !cols() }}>
      <Show when={cols()} fallback={<For each={props.jobs}>{(j) => <Node j={j} />}</For>}>
        <For each={cols()!}>{(c) => <div class="a-col"><For each={c}>{(j) => <Node j={j} />}</For></div>}</For>
      </Show>
    </div>
  );
}

function JobView(props: { p: Project; tab: Tab; run: Run; job: Job; full: boolean }): JSX.Element {
  const j = () => props.job;
  const log = () => actionsOf(props.p).logs[j().id];
  const failed = () => stateOf(j()) === "fail";
  const why = createMemo(() => (failed() && log()?.lines ? whyFailed(log()!.lines!) : undefined));

  const toAgent = () => {
    const note = failureNote(props.run, j(), log()?.lines);
    const target = agentTarget(props.p, space(props.p).focus);
    if (!target) { copyText(note); return flash("no agent window open: copied the failure instead"); }
    if (!pasteText(target.id, note)) return flash(`${tabName(target)} isn't running: open it and try again`);
    focusTab(props.p.id, target.id);
    flash(`typed the failure into ${tabName(target)}, not sent`);
  };
  const open = async (file: string, line: number) => {
    const found = await findFile(props.p, repoPath(file));
    if (!found.length) return flash(`${repoPath(file)} is not a file in this repo`);
    openFile(props.p, found[0], { from: props.tab.id, at: { line, mode: "source" } });
  };

  const Line = (l: { n: number; text: string }) => (
    <div class="l" classList={{ e: isError(l.text) }}>
      <i>{l.n}</i>
      <span><For each={fileTokens(shown(l.text))}>{(t) => (
        <Show when={t.file} fallback={t.text}><button class="a-link" title="Open in the editor" onClick={() => void open(t.file!, t.line!)}>{t.text}</button></Show>
      )}</For></span>
    </div>
  );
  const Part = (x: { part: LogPart }) => <For each={x.part.lines}>{(t, i) => <Line n={x.part.from + i()} text={t} />}</For>;
  /** The whole log in blocks the browser skips while they are off screen. */
  const chunks = createMemo((): LogPart[] => {
    const lines = props.full ? log()?.lines ?? [] : [];
    const out: LogPart[] = [];
    for (let i = Math.max(0, lines.length - MOST); i < lines.length; i += CHUNK) out.push({ from: i + 1, lines: lines.slice(i, i + CHUNK) });
    return out;
  });

  return (
    <>
      <div class="a-jobbar">
        <b class="a-ell">{j().name}</b>
        <span class="grow" />
        <Show when={!active(j()) && stateOf(j()) !== "off"}>
          <button class="g-btn sm" onClick={() => setFull(props.p, !props.full, j())}>
            <Icon name="terminal" size={13} />{props.full ? (failed() ? "Just the error" : "Hide the log") : `Full log${log()?.lines ? `, ${log()!.lines!.length.toLocaleString("en")} lines` : ""}`}
          </button>
        </Show>
        <Show when={failed()}>
          <button class="g-btn sm primary" title="Type the error into the project's agent window, not sent" onClick={toAgent}><Icon name="bot" size={13} />Send to agent</button>
        </Show>
      </div>
      <div class="a-split">
        <div class="a-steps">
          <For each={j().steps} fallback={<div class="g-hint pad">No steps {active(j()) ? "yet" : "ran"}.</div>}>
            {(s) => <div class="a-step" title={s.name}><RunIcon of={s} /><span class="a-ell">{s.name}</span><span class="t">{stateOf(s) === "wait" ? "" : jobTime(s)}</span></div>}
          </For>
        </div>
        <div class="a-log" tabindex="0" role="region" aria-label={`Log of ${j().name}`}>
          <Show when={props.full || failed()} fallback={
            <div class="g-note">{active(j()) ? "GitHub has a job's log only once the job ends. Its steps update here as it runs." : stateOf(j()) === "off" ? "This job did not run to its end." : "Passed."}</div>
          }>
            <Show when={!log()?.error} fallback={<div class="g-note">{log()!.error}</div>}>
              <Show when={log()?.lines} fallback={<div class="g-note">Reading the log…</div>}>
                <Show when={props.full} fallback={
                  <Show when={why()} fallback={<div class="g-note">The log is empty.</div>}>
                    {(w) => <><div class="a-why">{w().headline}</div><div class="a-lines" style={widthOf(w().parts)}><For each={w().parts}>{(x, i) => <><Show when={i()}><div class="a-gap">…</div></Show><Part part={x} /></>}</For></div></>}
                  </Show>
                }>
                  <Show when={log()!.lines!.length > MOST}><div class="a-gap">The last {MOST.toLocaleString("en")} lines. Open the run on GitHub for the rest.</div></Show>
                  <div class="a-lines" style={widthOf(chunks())}><For each={chunks()}>{(c) => <div class="a-chunk"><Part part={c} /></div>}</For></div>
                </Show>
              </Show>
            </Show>
          </Show>
        </div>
      </div>
    </>
  );
}
