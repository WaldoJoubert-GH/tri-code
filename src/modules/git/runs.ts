// The Actions tab's model: what gh returns for runs and jobs reduced to a few states, how long a run
// usually takes, the job graph from the workflow file's `needs`, and the part of a log that says why
// a job failed. Pure, for bun test; the store is actions.ts.

/** `wait`: queued, or held for a review. `off`: cancelled, skipped or neutral. */
export type RunState = "run" | "wait" | "pass" | "fail" | "off";
type Raw = { status: string; conclusion: string | null };
export type Run = Raw & {
  id: number; name: string; number: number; attempt: number; event: string; branch: string | null; sha: string; title: string;
  started: string; updated: string; url: string; path: string; workflow: number;
};
export type Step = Raw & { name: string; number: number; started: string | null; completed: string | null };
export type Job = Raw & { id: number; name: string; started: string | null; completed: string | null; url: string; steps: Step[] };

export function stateOf(r: Raw): RunState {
  if (r.status === "in_progress") return "run";
  if (r.status !== "completed") return "wait";
  if (r.conclusion === "success") return "pass";
  return ["failure", "timed_out", "startup_failure", "action_required"].includes(r.conclusion ?? "") ? "fail" : "off";
}

/** The word for a state, as GitHub puts it where that says more. */
export function wordOf(r: Raw): string {
  const s = stateOf(r);
  if (s === "pass") return "passed";
  if (s === "run") return "running";
  const raw = (r.status === "completed" ? r.conclusion : r.status) ?? "";
  return raw === "failure" ? "failed" : raw.replace(/_/g, " ") || (s === "wait" ? "queued" : "skipped");
}

export const active = (r: Raw): boolean => r.status !== "completed";

/** Seconds from one time to another (or to `now`); undefined before it starts. */
export function secondsOf(from: string | null, to: string | null, now: number): number | undefined {
  if (!from) return undefined;
  const s = ((to ? Date.parse(to) : now) - Date.parse(from)) / 1000;
  return Number.isFinite(s) ? Math.max(0, Math.round(s)) : undefined;
}

export const runSeconds = (r: Run, now: number) => secondsOf(r.started, active(r) ? null : r.updated, now);

export function duration(s: number | undefined): string {
  if (s === undefined) return "";
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${String(s % 60).padStart(2, "0")}s` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** How long ago, short: "now", "5m", "3h", "2d". */
export function ago(at: string, now: number): string {
  const m = Math.floor((now - Date.parse(at)) / 60_000);
  if (!Number.isFinite(m) || m < 1) return "now";
  return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`;
}

/** The median time of the workflow's last five passes, for a run's progress bar. */
export function usualSeconds(runs: Run[], run: Run): number | undefined {
  const took = runs.filter((r) => r.workflow === run.workflow && r.id !== run.id && stateOf(r) === "pass").slice(0, 5)
    .map((r) => runSeconds(r, 0)!).filter((s) => s > 0).sort((a, b) => a - b);
  return took.length ? took[took.length >> 1] : undefined;
}

/** What the branch's Actions say: the newest run of each workflow on its last commit that has any,
 *  the most pressing first (failed, then going, then passed). */
export function headRun(runs: Run[], branch: string | null | undefined, commits: string[]): Run | undefined {
  const at = commits.find((sha) => runs.some((r) => r.sha === sha)) ?? runs.find((r) => branch && r.branch === branch)?.sha;
  if (!at) return undefined;
  const seen = new Set<number>();
  const each = runs.filter((r) => r.sha === at && !seen.has(r.workflow) && seen.add(r.workflow));
  const rank = (r: Run) => ["fail", "run", "wait", "pass", "off"].indexOf(stateOf(r));
  return each.sort((a, b) => rank(a) - rank(b))[0];
}

// ── the workflow file ───────────────────────────────────────────────

export type WfJob = { key: string; name?: string; needs: string[] };

const unquote = (s: string) => s.replace(/\s+#.*$/, "").trim().replace(/^(['"])(.*)\1$/, "$2");
const indentOf = (l: string) => l.length - l.trimStart().length;
const linesOf = (yaml: string) => yaml.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith("#"));

/** The lines nested under the first line at `i`. A block list may sit at its key's own indent. */
function under(lines: string[], i: number): string[] {
  const at = indentOf(lines[i]);
  let end = i + 1;
  while (end < lines.length && (indentOf(lines[end]) > at || (indentOf(lines[end]) === at && lines[end].trim().startsWith("- ")))) end++;
  return lines.slice(i + 1, end);
}

/** Each job's key, name and `needs`. Reads the plain YAML workflows are written in, not all of YAML. */
export function workflowJobs(yaml: string): WfJob[] {
  const lines = linesOf(yaml);
  const top = lines.findIndex((l) => /^jobs:\s*(#.*)?$/.test(l));
  if (top < 0) return [];
  const body = under(lines, top);
  const at = body.length ? indentOf(body[0]) : 0;
  return body.flatMap((l, i): WfJob[] => {
    const key = indentOf(l) === at && /^\s*(['"]?)([\w-]+)\1:\s*(#.*)?$/.exec(l)?.[2];
    if (!key) return [];
    const props = under(body, i);
    const deep = props.length ? indentOf(props[0]) : 0;
    const find = (k: string) => props.findIndex((p) => indentOf(p) === deep && p.trim().startsWith(`${k}:`));
    const value = (n: number) => unquote(props[n].slice(props[n].indexOf(":") + 1));
    const n = find("needs");
    const inline = n >= 0 ? value(n) : "";
    const needs = n < 0 ? []
      : inline && !inline.startsWith("[") ? [inline]
      : (inline ? [inline, ...under(props, n)].join(" ").replace(/[[\]]/g, "").split(",") : under(props, n).map((x) => x.trim().replace(/^-\s*/, "")))
        .map(unquote).filter(Boolean);
    const m = find("name");
    return [{ key, name: m >= 0 ? value(m) : undefined, needs }];
  });
}

/** Whether a job GitHub ran is this one: its name, `name (matrix values)` or `name / job in a called workflow`. */
function isJob(w: WfJob, name: string): boolean {
  const base = (w.name ?? w.key).split(/\$\{\{.*?\}\}/).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${base}($| \\(| / )`).test(name);
}

/** The jobs in columns, each after the ones it needs; null when the file doesn't account for every job. */
export function jobColumns(jobs: Job[], wf: WfJob[]): Job[][] | null {
  const depth = (key: string, seen: string[] = []): number => {
    const needs = wf.find((w) => w.key === key)?.needs ?? [];
    return seen.includes(key) || !needs.length ? 0 : 1 + Math.max(...needs.map((n) => depth(n, [...seen, key])));
  };
  const cols: Job[][] = [];
  for (const j of jobs) {
    const w = wf.find((x) => (x.name ?? x.key) === j.name) ?? wf.find((x) => isJob(x, j.name));
    if (!w) return null;
    (cols[depth(w.key)] ??= []).push(j);
  }
  return cols.filter(Boolean);
}

/** Whether a workflow can be started by hand: no, yes, or only with inputs to fill in. */
export function dispatchOf(yaml: string): "no" | "yes" | "inputs" {
  const lines = linesOf(yaml);
  const top = lines.findIndex((l) => /^(['"]?)on\1:/.test(l));
  if (top < 0) return "no";
  if (/\bworkflow_dispatch\b/.test(unquote(lines[top]))) return "yes";
  const body = under(lines, top);
  const i = body.findIndex((l) => /^\s*(- )?\s*workflow_dispatch\b/.test(l));
  if (i < 0) return "no";
  return !body[i].trim().startsWith("-") && under(body, i).some((l) => /^\s*inputs:/.test(l)) ? "inputs" : "yes";
}

// ── logs ────────────────────────────────────────────────────────────

/** A log as lines, without GitHub's timestamps and the terminal's colours. */
export function logLines(raw: string): string[] {
  const text = raw.replace(/^\uFEFF/, "").replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
  const lines = text.split(/\r?\n/).map((l) => l.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, "").replace(/^.*\r/, ""));
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  return lines;
}

export const isError = (l: string) => /^\s*(##\[error\]|error(\[\w+\])?:|(\w*Error|FAILED|panicked)\b)/.test(l) || /\berror TS\d+:|\(fail\) |^\s*[✗✘✖×] /.test(l);
/** A line as shown: GitHub's `##[group]` marks read as text. */
export const shown = (l: string) => l.replace(/^##\[(group|command)\]/, "▸ ").replace(/^##\[endgroup\]$/, "").replace(/^##\[(error|warning|notice|debug)\]/, "$1: ");

export type LogPart = { from: number; lines: string[] };
export type Why = { headline: string; parts: LogPart[] };

const BEFORE = 2;
const AFTER = 14;

/** Why a job failed: the first error of the step GitHub marked failed, with the lines around it and
 *  the step's last lines. `from` counts lines from 1. */
export function whyFailed(lines: string[]): Why | undefined {
  if (!lines.length) return undefined;
  const post = lines.findIndex((l) => l.startsWith("Post job cleanup."));
  const body = post > 0 ? post : lines.length;
  let end = -1;
  for (let i = body - 1; i >= 0; i--) if (lines[i].startsWith("##[error]")) { end = i; break; }
  if (end < 0) end = body - 1;
  let start = 0;
  for (let i = end; i >= 0; i--) if (lines[i].startsWith("##[group]Run ")) { start = i; break; }
  let hit = end;
  for (let i = start; i <= end; i++) if (isError(lines[i])) { hit = i; break; }
  const part = (a: number, b: number): LogPart => ({ from: a + 1, lines: lines.slice(a, b + 1) });
  // Nothing before GitHub's own "exit code 1" looks like an error: the lines leading up to it say most.
  const a = Math.max(start, hit - (hit === end ? AFTER : BEFORE));
  const b = Math.min(end, hit + AFTER);
  const tail = Math.max(b + 1, end - 3);
  const parts = tail > b + 1 ? [part(a, b), part(tail, end)] : [part(a, end)];
  return { headline: shown(lines[hit]).replace(/^\s*error(\[\w+\])?:\s*/, "").trim(), parts };
}

export type Token = { text: string; file?: string; line?: number };

/** A log line cut at the `file.ext:12` places in it (and TypeScript's `file.ts(12,3)`). */
export function fileTokens(l: string): Token[] {
  const out: Token[] = [];
  let at = 0;
  for (const m of l.matchAll(/(?<![\w/:.@\\-])((?:[A-Za-z]:)?[\w.@+\-/\\]*[\w@+-]\.[A-Za-z]\w{0,5})(?::(\d+)(?::\d+)?|\((\d+),\d+\))/g)) {
    if (m.index > at) out.push({ text: l.slice(at, m.index) });
    out.push({ text: m[0], file: m[1], line: Number(m[2] ?? m[3]) });
    at = m.index + m[0].length;
  }
  if (at < l.length || !out.length) out.push({ text: l.slice(at) });
  return out;
}

/** A path in a runner's log from the repo's root, as far as the log tells: the checkout's folder and `./` go. */
export function repoPath(file: string): string {
  return file.replace(/\\/g, "/").replace(/^.*?\/(?:work|a)\/([^/]+)\/\1\//, "").replace(/^[A-Za-z]:\/a\/([^/]+)\/\1\//, "").replace(/^(\.\.?\/)+/, "").replace(/^\/+/, "");
}
