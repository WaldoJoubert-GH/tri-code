// The Actions tab's store: GitHub Actions runs, jobs and logs per repo, kept while tri-code runs so
// the tab opens with what it had and then checks it. Reads carry the last ETag (an unchanged answer is
// a 304), finished runs are read once, and the newest failed run's log is read before it is asked for.
// The model is runs.ts, the backend src-tauri/src/git/actions.rs, the view ActionsView.tsx.

import { invoke } from "@tauri-apps/api/core";
import { createStore, produce } from "solid-js/store";
import { type Project } from "../../shared/state/state";
import { flash, showToast } from "../../shared/ui/ui";
import { gitOf, openGitPanel, repoRoot } from "./git";
import {
  type Job, type Run, type WfJob, active, dispatchOf, duration, headRun, jobColumns, logLines, runSeconds, stateOf, whyFailed, wordOf, workflowJobs,
} from "./runs";

type Page<T> = { etag: string | null; body: T | null };
type RunList = { runs?: Run[]; etag?: string | null; at: number; error?: string };
type RunJobs = { jobs?: Job[]; etag?: string | null; /** The run's `updated` they were read at. */ of: string; error?: string };
type Log = { lines?: string[]; error?: string };
export type Startable = { id: number; name: string; url: string; inputs: boolean };

export type ActionsUi = {
  filter: "all" | "branch";
  /** By branch name; "" holds every branch's. */
  lists: Record<string, RunList>;
  loading: boolean;
  sel?: number;
  /** The job picked in the graph; unset follows the run (its failed job, else the one going). */
  job?: number;
  full: boolean;
  jobs: Record<number, RunJobs>;
  logs: Record<number, Log>;
  /** The jobs' `needs`, by commit and workflow file; empty when the file isn't here. */
  files: Record<string, WfJob[]>;
  startable?: { ref: string; list?: Startable[]; error?: string };
  /** The run, or workflow, an action is being sent for. */
  sending?: number;
  /** Until when a push, re-run or start is expected to show a new run. */
  expect: number;
};

const fresh = (): ActionsUi => ({ filter: "all", lists: {}, loading: false, full: false, jobs: {}, logs: {}, files: {}, expect: 0 });
const DEFAULTS = fresh();
const [store, setStore] = createStore<Record<string, ActionsUi>>({});

/** Which list each project's git window shows on the left. */
const [sides, setSides] = createStore<Record<string, "changes" | "actions">>({});
export const sideOf = (p: Project) => sides[p.id] ?? "changes";

/** Show the Actions tab (on the branch's own run, the first time) or go back to the changes. */
export function showSide(p: Project, side: "changes" | "actions"): void {
  setSides(p.id, side);
  if (side === "changes") return;
  const run = runOf(p) ?? branchRun(p);
  if (run && !runOf(p)) selectRun(p, run);
  void loadRuns(p);
}

const keyOf = (p: Project, repo: string) => `${p.id}|${repo}`;
export const actionsOf = (p: Project): ActionsUi => store[keyOf(p, gitOf(p.id).repo)] ?? DEFAULTS;

/** One repo's record and where its commands run, held through the awaits of one action. */
function at(p: Project) {
  const repo = gitOf(p.id).repo;
  const key = keyOf(p, repo);
  return {
    args: { host: p.host, path: repoRoot(p, repo) },
    get: () => store[key] ?? DEFAULTS,
    set: (fn: (a: ActionsUi) => void) => setStore(produce((s) => { s[key] ??= fresh(); fn(s[key]); })),
  };
}
type At = ReturnType<typeof at>;

const branchOf = (p: Project) => gitOf(p.id).status?.branch ?? "";
const listKey = (p: Project, a: ActionsUi) => (a.filter === "branch" ? branchOf(p) : "");

export const listOf = (p: Project): RunList | undefined => actionsOf(p).lists[listKey(p, actionsOf(p))];
const everyRun = (a: ActionsUi): Run[] => Object.values(a.lists).flatMap((l) => l.runs ?? []);
export const runOf = (p: Project, id = actionsOf(p).sel): Run | undefined => everyRun(actionsOf(p)).find((r) => r.id === id);
export const jobsOf = (p: Project, r: Run): RunJobs | undefined => actionsOf(p).jobs[r.id];

/** The run the tab's icon stands for: what the branch's last commit with runs says. */
export function branchRun(p: Project): Run | undefined {
  const s = gitOf(p.id).status;
  return s ? headRun(actionsOf(p).lists[""]?.runs ?? [], s.branch, s.commits.map((c) => c.sha)) : undefined;
}

/** The job shown: the one picked, else the first failed, the one going, or the first. */
export function jobOf(p: Project, jobs: Job[]): Job | undefined {
  const by = (s: string) => jobs.find((j) => stateOf(j) === s);
  return jobs.find((j) => j.id === actionsOf(p).job) ?? by("fail") ?? by("run") ?? jobs[0];
}

const wfKey = (r: Run) => `${r.sha}:${r.path}`;
export const columnsOf = (p: Project, r: Run, jobs: Job[]): Job[][] | null => {
  const wf = actionsOf(p).files[wfKey(r)];
  return wf?.length ? jobColumns(jobs, wf) : null;
};

const firstLine = (e: unknown) => String(e).split("\n")[0].replace(/^Error: /, "");
/** What gh's refusals mean here. */
function reason(e: unknown): string {
  const t = firstLine(e);
  if (/no git remotes|none of the git remotes/i.test(t)) return "This repo has no GitHub remote, so it has no Actions.";
  if (/program not found|os error 2|command not found|gh: not found/i.test(t)) return "Actions are read with gh, GitHub's command line tool. Install it on this host, then run gh auth login.";
  if (/gh auth login|HTTP 401/i.test(t)) return "gh is not logged in on this host. Run gh auth login in a terminal, then refresh.";
  return t;
}

// ── reading ─────────────────────────────────────────────────────────

/** Reads under way, so a poll and a click don't ask for the same page twice. */
const going = new Map<string, Promise<void>>();
function once(key: string, fn: () => Promise<void>): Promise<void> {
  const had = going.get(key);
  if (had) return had;
  const next = fn().finally(() => going.delete(key));
  going.set(key, next);
  return next;
}
const FRESH = 30_000;

/** Read the runs shown (and every branch's, for the tab's icon). Without `force`, one read within the
 *  last 30s will do. */
export async function loadRuns(p: Project, force = false): Promise<void> {
  const o = at(p);
  const keys = [...new Set(["", listKey(p, o.get())])];
  await Promise.all(keys.map((k) => loadList(p, o, k, force)));
}

function loadList(p: Project, o: At, branch: string, force: boolean): Promise<void> {
  const had = o.get().lists[branch];
  if (!force && had && Date.now() - had.at < FRESH) return Promise.resolve();
  return once(`runs|${o.args.host}|${o.args.path}|${branch}`, async () => {
    o.set((a) => { a.loading = true; });
    try {
      const page = await invoke<Page<{ runs: Run[] }>>("gh_runs", { ...o.args, branch: branch || null, etag: had?.etag ?? null });
      const runs = page.body?.runs;
      if (runs && !branch && had?.runs) tellFinished(p, o, had.runs, runs);
      o.set((a) => {
        if (runs?.some((r) => !had?.runs?.some((x) => x.id === r.id && x.attempt === r.attempt)) && had?.runs) a.expect = 0;
        a.lists[branch] = { runs: runs ?? had?.runs ?? [], etag: page.etag, at: Date.now() };
      });
    } catch (e) {
      o.set((a) => { a.lists[branch] = { ...had, at: Date.now(), error: reason(e) }; });
    } finally {
      o.set((a) => { a.loading = false; });
    }
    if (branch) return;
    // Have the run most likely to be opened next ready: the branch's own, while it matters.
    const head = branchRun(p);
    if (head && ["fail", "run"].includes(stateOf(head)) && at(p).args.path === o.args.path) await loadRun(p, head);
  });
}

/** A run that was going when last read and has ended since. */
function tellFinished(p: Project, o: At, was: Run[], now: Run[]): void {
  const done = now.find((r) => !active(r) && was.some((x) => x.id === r.id && active(x)));
  if (!done) return;
  showToast({
    msg: `${done.name} #${done.number} ${wordOf(done)} in ${duration(runSeconds(done, 0))}`,
    actions: [{ label: "Show", run: () => {
      o.set((a) => { a.sel = done.id; a.job = undefined; a.full = false; });
      setSides(p.id, "actions");
      openGitPanel(p);
      void loadRun(p, done);
    } }],
  });
}

/** Read a run's jobs, its workflow file and, once a job failed, that job's log. */
export async function loadRun(p: Project, run: Run): Promise<void> {
  const o = at(p);
  await Promise.all([loadJobs(o, run), loadFile(o, run)]);
  const jobs = o.get().jobs[run.id]?.jobs;
  const failed = jobs?.find((j) => stateOf(j) === "fail");
  if (failed) await loadLog(p, failed);
}

function loadJobs(o: At, run: Run): Promise<void> {
  const had = o.get().jobs[run.id];
  // A finished run's jobs don't change; `updated` moves when it is run again.
  if (had?.jobs && !active(run) && had.of === run.updated && !had.jobs.some(active)) return Promise.resolve();
  return once(`jobs|${run.id}`, async () => {
    try {
      const page = await invoke<Page<{ jobs: Job[] }>>("gh_run_jobs", { ...o.args, run: run.id, etag: had?.etag ?? null });
      o.set((a) => {
        if (page.body) a.jobs[run.id] = { jobs: page.body.jobs, etag: page.etag, of: run.updated };
        else if (a.jobs[run.id]) Object.assign(a.jobs[run.id], { of: run.updated, error: undefined });
      });
    } catch (e) {
      o.set((a) => { a.jobs[run.id] = { ...had, of: "", error: reason(e) }; });
    }
  });
}

async function loadFile(o: At, run: Run): Promise<void> {
  const key = wfKey(run);
  const file = run.path.replace(/@.*$/, "");
  if (o.get().files[key] || !file.startsWith(".github/workflows/")) return;
  const text = await invoke<string | null>("git_file_at", { ...o.args, at: run.sha, file }).catch(() => null);
  o.set((a) => { a.files[key] = text ? workflowJobs(text) : []; });
}

export function loadLog(p: Project, job: Job): Promise<void> {
  const o = at(p);
  if (active(job) || o.get().logs[job.id]?.lines) return Promise.resolve();
  return once(`log|${job.id}`, async () => {
    o.set((a) => { a.logs[job.id] = {}; });
    try {
      const lines = logLines(await invoke<string>("gh_job_log", { ...o.args, job: job.id }));
      o.set((a) => { a.logs[job.id] = { lines }; });
    } catch (e) {
      const t = firstLine(e);
      o.set((a) => { a.logs[job.id] = { error: /HTTP 4(04|10)/.test(t) ? "GitHub has no log for this job. Logs are deleted after a while." : reason(e) }; });
    }
  });
}

/** What the poll does: the runs, and the open run's jobs while it is going. */
export async function pollActions(p: Project): Promise<void> {
  await loadRuns(p, true);
  const run = runOf(p);
  if (run) await loadRun(p, run);
}

// ── choosing ────────────────────────────────────────────────────────

export function selectRun(p: Project, run: Run | undefined): void {
  at(p).set((a) => { a.sel = run?.id; a.job = undefined; a.full = false; });
  if (run) void loadRun(p, run);
}

export function selectJob(p: Project, job: Job): void {
  at(p).set((a) => { a.job = job.id; a.full = false; });
  if (stateOf(job) === "fail") void loadLog(p, job);
}

export function setFilter(p: Project, filter: ActionsUi["filter"]): void {
  at(p).set((a) => { a.filter = filter; });
  void loadRuns(p);
}

export function setFull(p: Project, full: boolean, job: Job): void {
  at(p).set((a) => { a.full = full; });
  if (full) void loadLog(p, job);
}

// ── doing ───────────────────────────────────────────────────────────

/** Look more often for a while: a push, re-run or start takes GitHub some seconds to show. */
export function expectRun(p: Project): void {
  at(p).set((a) => { a.expect = Date.now() + 60_000; });
}

async function send(p: Project, id: number, what: string, fn: (o: At) => Promise<unknown>): Promise<void> {
  const o = at(p);
  o.set((a) => { a.sending = id; });
  try {
    await fn(o);
    flash(what);
    expectRun(p);
    await loadRuns(p, true);
    const run = runOf(p);
    if (run) await loadRun(p, run);
  } catch (e) {
    flash(`GitHub refused: ${firstLine(e)}`);
  } finally {
    o.set((a) => { a.sending = undefined; });
  }
}

export const runAction = (p: Project, run: Run, action: "rerun" | "rerun-failed" | "cancel"): Promise<void> =>
  send(p, run.id, action === "cancel" ? `cancelling ${run.name} #${run.number}` : `re-running ${run.name} #${run.number}`,
    (o) => invoke("gh_run_do", { ...o.args, run: run.id, action }));

/** The branch a workflow would start on: this one once it is pushed, else the default. */
export const startBranch = (p: Project): string => {
  const s = gitOf(p.id).status;
  return s?.branch && s.upstream ? s.upstream.slice(s.upstream.indexOf("/") + 1) : s?.defaultBase ?? "main";
};

/** The workflows that can be started by hand, read from their files on that branch. */
export async function loadStartable(p: Project): Promise<void> {
  const o = at(p);
  const ref = startBranch(p);
  if (o.get().startable?.ref !== ref || o.get().startable?.error) o.set((a) => { a.startable = { ref }; });
  const remote = gitOf(p.id).status?.upstream?.split("/")[0] ?? "origin";
  try {
    const all = await invoke<{ id: number; name: string; path: string; url: string; text: string | null }[]>("gh_workflows", { ...o.args, at: `${remote}/${ref}` });
    const list = all.flatMap((w): Startable[] => {
      const how = w.text ? dispatchOf(w.text) : "no";
      return how === "no" ? [] : [{ id: w.id, name: w.name, inputs: how === "inputs", url: `${w.url.split("/blob/")[0]}/actions/workflows/${w.path.split("/").pop()}` }];
    });
    o.set((a) => { a.startable = { ref, list }; });
  } catch (e) {
    o.set((a) => { a.startable = { ref, error: reason(e) }; });
  }
}

export const startWorkflow = (p: Project, w: Startable): Promise<void> =>
  send(p, w.id, `started ${w.name} on ${startBranch(p)}`, (o) => invoke("gh_workflow_run", { ...o.args, id: w.id, branch: startBranch(p) }));

/** The tracked files a path in a log can mean, the shortest first. */
export async function findFile(p: Project, file: string): Promise<string[]> {
  const o = at(p);
  const found = await invoke<string[]>("git_find_file", { ...o.args, file }).catch(() => []);
  return found.sort((a, b) => a.length - b.length).map((f) => `${o.args.path}/${f}`);
}

/** The prompt for an agent: which job failed, where, and the lines that say why. */
export function failureNote(run: Run, job: Job, lines: string[] | undefined): string {
  const step = job.steps.find((s) => stateOf(s) === "fail");
  const why = lines && whyFailed(lines);
  return [
    `GitHub Actions: ${run.name} #${run.number} failed on ${run.branch ?? run.sha.slice(0, 7)} (${run.sha.slice(0, 7)}), job "${job.name}"${step ? `, step "${step.name}"` : ""}.`,
    job.url,
    ...(why ? ["", "```", ...why.parts.flatMap((x, i) => [...(i ? ["…"] : []), ...x.lines]), "```"] : []),
  ].join("\n");
}
