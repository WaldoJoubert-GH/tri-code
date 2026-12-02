// Running a Workflow: one node at a time, from the first, following next arrows on a pass and fail
// arrows (with their turns) on a fail (workflow.ts `after`). A run starts by hand or from an issue
// (the workflow's Trigger). Everything happens in windows you can watch: a shell node in a terminal
// of its own, an agent in its Command's window, a You Node in the Workflow window. A Worktree node
// makes a Worktree of the repo, and every node after it runs there.
//
// Runs live while the app does; they aren't saved yet.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { createStore, produce } from "solid-js/store";
import { type Project, addTab, app, isLocalHost, live, projectById, repoOf } from "../../shared/state/state";
import { type AgentNode, type ShellNode, type Workflow, type WorkflowNode, type WorktreeNode, type YouNode, after, agentAsk, fill, firstNode, lastJson, shellCommand, varsIn } from "./workflow";
import { onceExited, onceTurnEnds, pasteText, screenTail, sendText } from "../terminal";
import { agentBranch } from "../../shared/text/branchname";
import { type Branch, adoptWorktrees, createWorktree, kinds, utf16Base64 } from "../worktrees";
import { gitOf, openGitPanel } from "../git";
import { openUrlInProject } from "../browser";
import { openFile } from "../editor";
import { type DevState, type UnifiedIssue, issueKey, slugOf } from "../issues";
import { flash } from "../../shared/ui/ui";

/** What an issue gives a run as `input.issue.*`. */
export type IssueInput = { key: string; id: string; title: string; body: string; url: string };

export const issueInput = (state: DevState | undefined, issue: UnifiedIssue): IssueInput => ({
  key: issueKey(issue),
  id: slugOf(state, issue),
  title: issue.title,
  body: ("description" in issue ? issue.description : "") ?? "",
  url: issue.link ?? "",
});

export type RunStatus = "running" | "waiting" | "done" | "failed" | "stopped";
export type NodeRun = "running" | "waiting" | "passed" | "failed";

/** What a run is waiting on you for: a You Node's answer, or (when its result can't be read) an
 *  agent's or a window's outcome. */
export type Wait =
  | { kind: "you"; node: string; ask: string; choices: string[] | null }
  | { kind: "window"; node: string; tab: string; project: string; what: string };

export interface Run {
  id: string;
  /** Whose workflows it came from (wfstore `scopeOf`) and which. */
  scope: string;
  workflow: string;
  /** The workflow as it was when the run started; later edits don't change a run. */
  wf: Workflow;
  /** The project it was started in, and the one its nodes run in now (a Worktree after a Worktree node). */
  start: string;
  at: string;
  issue?: IssueInput;
  status: RunStatus;
  why?: string;
  node: string | null;
  nodes: Record<string, NodeRun>;
  values: Record<string, unknown>;
  fails: Record<string, number>;
  /** The window each node ran in, so `continue:` can find it. */
  tabs: Record<string, string>;
  wait?: Wait;
  log: { node: string; ok: boolean; note: string; at: number }[];
  started: number;
}

export const [runs, setRuns] = createStore<Record<string, Run>>({});

/** The newest run of a workflow, if any. */
export const latestRun = (scope: string, workflow: string): Run | undefined =>
  Object.values(runs).filter((r) => r.scope === scope && r.workflow === workflow).sort((a, b) => b.started - a.started)[0];

type Outcome = { ok: boolean; values: Record<string, unknown>; note: string };

/** Who settles what a run waits on now: you (answer), a window, or Stop. */
const settlers = new Map<string, (o: Outcome) => void>();
/** Agent results from `workflow_return`, by the window they came from. */
const returns = new Map<string, (result: Record<string, unknown>) => void>();
let listening = false;

function listenForReturns() {
  if (listening) return;
  listening = true;
  void listen<{ tab: string; result: Record<string, unknown> }>("workflow-return", ({ payload }) => {
    const take = returns.get(payload.tab);
    if (take) take(payload.result);
    else flash("an agent handed back a workflow result, but no run is waiting on its window");
  });
}

/** Start a run of `wf` in `project`. Resolves once it has started; the run goes on by itself. */
export function startRun(project: Project, scope: string, wf: Workflow, issue?: IssueInput): string {
  const first = firstNode(wf);
  const id = Math.random().toString(36).slice(2, 10);
  const values: Record<string, unknown> = issue ? { "input.issue.id": issue.id, "input.issue.title": issue.title, "input.issue.body": issue.body, "input.issue.url": issue.url } : {};
  setRuns(id, {
    id, scope, workflow: wf.name, wf: JSON.parse(JSON.stringify(wf)), start: project.id, at: project.id, issue,
    status: first ? "running" : "failed", why: first ? undefined : "it has no nodes", node: first,
    nodes: {}, values, fails: {}, tabs: {}, log: [], started: Date.now(),
  });
  listenForReturns();
  if (first) void drive(id);
  return id;
}

/** Your answer to what the run is waiting on. */
export function answer(runId: string, ok: boolean, values: Record<string, unknown> = {}, note = ok ? "you passed it" : "you failed it") {
  settlers.get(runId)?.({ ok, values, note });
}

export function stopRun(runId: string) {
  if (!runs[runId] || ["done", "failed", "stopped"].includes(runs[runId].status)) return;
  setRuns(runId, { status: "stopped", why: "stopped by you", wait: undefined });
  settlers.get(runId)?.({ ok: false, values: {}, note: "stopped" });
}

export function dismissRun(runId: string) {
  stopRun(runId);
  setRuns(produce((r) => void delete r[runId]));
}

const ended = (id: string) => ["done", "failed", "stopped"].includes(runs[id]?.status ?? "stopped");

async function drive(id: string) {
  for (;;) {
    const r = runs[id];
    if (!r || ended(id)) return;
    const node = r.wf.nodes.find((n) => n.id === r.node);
    if (!node) return void setRuns(id, { status: "failed", why: `there is no node ${r.node}` });
    setRuns(id, produce((x) => { x.nodes[node.id] = "running"; x.status = "running"; x.wait = undefined; }));
    let out: Outcome;
    try {
      out = await exec(id, node);
    } catch (e) {
      out = { ok: false, values: {}, note: e instanceof Error ? e.message : String(e) };
    } finally {
      settlers.delete(id);
      prompts.delete(id);
    }
    if (ended(id)) return void setRuns(id, "nodes", node.id, "failed");
    const step = after(runs[id].wf, node.id, out.ok, { ...runs[id].fails });
    setRuns(id, produce((x) => {
      for (const [k, v] of Object.entries(out.values)) x.values[`${node.id}.${k}`] = v;
      x.nodes[node.id] = out.ok ? "passed" : "failed";
      x.log.push({ node: node.id, ok: out.ok, note: out.note, at: Date.now() });
      x.fails = step.fails;
      x.wait = undefined;
      if ("end" in step) { x.status = step.end; x.why = step.why; x.node = null; } else x.node = step.to;
    }));
    if ("end" in step) {
      flash(`${r.workflow}: ${step.end === "done" ? "finished" : step.why}`);
      return;
    }
  }
}

function exec(id: string, n: WorkflowNode): Promise<Outcome> {
  switch (n.kind) {
    case "shell": return runShell(id, n);
    case "agent": return runAgent(id, n);
    case "you": return runYou(id, n);
    case "worktree": return runWorktree(id, n);
  }
}

const here = (id: string): Project => {
  const p = projectById(runs[id].at);
  if (!p) throw new Error("the project this run works in is closed");
  return p;
};
const text = (id: string, t: string) => fill(t, runs[id].values);

/** Waits on a window: settled by `watch` (which may call `settle` any time), by you, or by Stop. */
function waitOn(id: string, n: WorkflowNode, tab: string, what: string, watch: (settle: (o: Outcome) => void) => () => void): Promise<Outcome> {
  setRuns(id, { wait: { kind: "window", node: n.id, tab, project: runs[id].at, what } });
  return new Promise((resolve) => {
    let off = () => {};
    const settle = (o: Outcome) => { off(); settlers.delete(id); resolve(o); };
    settlers.set(id, settle);
    off = watch(settle);
  });
}

// ── shell ──────────────────────────────────────────────────────────

async function runShell(id: string, n: ShellNode): Promise<Outcome> {
  const p = here(id);
  const windows = isLocalHost(p.host) && /Windows/i.test(navigator.userAgent);
  const tab = addTab(p.id, "term", { agent: { id: "workflow", name: n.id, command: shellCommand(text(id, n.run), windows, utf16Base64), icon: "terminal" } });
  setRuns(id, "tabs", n.id, tab);
  return waitOn(id, n, tab, "running", (settle) => onceExited(tab, (code) => settle({
    ok: code === 0,
    values: { exit: code, output: screenTail(tab, 80).join("\n").trim() },
    note: code === 0 ? "exit 0" : `exit ${code}`,
  })));
}

// ── agent ──────────────────────────────────────────────────────────

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A question an agent asks before it takes a prompt: Claude's folder trust, a login, a y/n. */
const ASKING = /trust (the files in )?this folder|do you trust|yes, proceed|\(y\/n\)|press enter to continue|log ?in|sign ?in/i;

/** Until the agent answers the status probe. One that never does gets the prompt after a while,
 *  unless its screen shows it asking something first; then it waits for you to answer it there. */
async function ready(id: string, n: AgentNode, tab: string, ms = 15_000) {
  const since = Date.now();
  let asked = false;
  while (!live[tab]?.ready && !ended(id)) {
    const asking = ASKING.test(screenTail(tab, 30).join("\n"));
    if (asking !== asked) {
      asked = asking;
      setRuns(id, { wait: { kind: "window", node: n.id, tab, project: runs[id].at, what: asking ? "asked something before starting: answer it in its window" : "starting" } });
    }
    if (!asking && Date.now() - since > ms) break;
    await sleep(300);
  }
  // Ready, or just answered: give its input box a moment to appear.
  await sleep(asked ? 1500 : 500);
}

/** Each run's last prompt, so it can be sent again when it didn't land. */
const prompts = new Map<string, { tab: string; text: string }>();

function send(tab: string, text: string) {
  pasteText(tab, text);
  setTimeout(() => sendText(tab, "\r"), 300);
}

/** Types the waiting agent node's prompt into its window again (the first went to a question). */
export function resendPrompt(runId: string) {
  const p = prompts.get(runId);
  if (!p) return;
  send(p.tab, p.text);
  flash("sent the prompt again");
}

export const canResend = (runId: string) => prompts.has(runId);

function fromResult(result: Record<string, unknown>): Outcome {
  const { status, ...rest } = result;
  return { ok: status === "done", values: { status, ...rest }, note: status === "done" ? "done" : `${String(status)}${rest.notes ? `: ${String(rest.notes)}` : ""}` };
}

async function runAgent(id: string, n: AgentNode): Promise<Outcome> {
  const p = here(id);
  const agent = app.agents.find((a) => a.id === n.agent);
  if (!agent) return { ok: false, values: {}, note: `there is no Command ${n.agent || "picked"}` };
  const earlier = n.window.startsWith("continue:") ? runs[id].tabs[n.window.slice("continue:".length)] : undefined;
  const reuse = earlier && p.tabs.some((t) => t.id === earlier) ? earlier : undefined;
  const tab = reuse ?? addTab(p.id, "term", { agent });
  setRuns(id, "tabs", n.id, tab);
  setRuns(id, { wait: { kind: "window", node: n.id, tab, project: p.id, what: "starting" } });
  if (!reuse) await ready(id, n, tab);
  if (ended(id)) return { ok: false, values: {}, note: "stopped" };
  // What a reused window already shows isn't this node's answer.
  const stale = JSON.stringify(lastJson(screenTail(tab, 200).join("\n")));
  const prompt = agentAsk(n, text(id, n.prompt));
  prompts.set(id, { tab, text: prompt });
  send(tab, prompt);
  await sleep(300);
  return waitOn(id, n, tab, "working", (settle) => {
    returns.set(tab, (result) => settle(fromResult(result)));
    let offTurn = () => {};
    // At each end of its turn, look for the JSON on screen (for an agent without the tool).
    const arm = () => {
      offTurn = onceTurnEnds(tab, () => {
        const j = lastJson(screenTail(tab, 200).join("\n"));
        if (j && JSON.stringify(j) !== stale) settle(fromResult(j));
        else {
          setRuns(id, "wait", (w) => (w?.kind === "window" ? { ...w, what: "finished its turn without a result" } : w));
          arm();
        }
      });
    };
    arm();
    return () => { returns.delete(tab); offTurn(); };
  });
}

// ── you ────────────────────────────────────────────────────────────

/** A path from a node, as the project sees it: relative ones are inside it. */
const inProject = (p: Project, path: string) =>
  /^([a-z]:[\\/]|[\\/]|~)/i.test(path) ? path : `${p.path.replace(/[\\/]+$/, "")}/${path.replace(/^\.?[\\/]/, "")}`;

function openFor(p: Project, n: YouNode, id: string) {
  const o = n.open;
  if (!o) return;
  if (o.window === "git") return void openGitPanel(p);
  if (o.window === "editor") return void openFile(p, inProject(p, text(id, o.file).trim()));
  const target = text(id, o.url).trim();
  if (!target) return;
  const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(target) ? target : `file:///${inProject(p, target).replace(/\\/g, "/").replace(/^\/+/, "")}`;
  openUrlInProject(p.id, url);
}

async function runYou(id: string, n: YouNode): Promise<Outcome> {
  const p = here(id);
  openFor(p, n, id);
  const list = n.choices ? runs[id].values[varsIn(n.choices)[0] ?? ""] : undefined;
  const choices = Array.isArray(list) ? list.map(String) : null;
  setRuns(id, { status: "waiting", wait: { kind: "you", node: n.id, ask: text(id, n.ask), choices } });
  setRuns(id, "nodes", n.id, "waiting");
  flash(`${runs[id].workflow}: ${n.id} is waiting for you`);
  return new Promise((resolve) => settlers.set(id, resolve));
}

// ── worktree ───────────────────────────────────────────────────────

async function runWorktree(id: string, n: WorktreeNode): Promise<Outcome> {
  const from = projectById(runs[id].start);
  if (!from) throw new Error("the project this run started in is closed");
  const repo = repoOf(from);
  await adoptWorktrees(repo);
  const known = kinds[repo.id]?.git ? (await invoke<Branch[]>("git_branches", { host: repo.host, path: repo.path })).map((b) => b.name) : [];
  const branch = agentBranch(text(id, n.branch), known, repo.branchPrefix);
  if (!branch) return { ok: false, values: {}, note: "the branch name has nothing a branch can use" };
  const made = await createWorktree(repo, branch, {
    base: gitOf(repo.id).status?.base ?? "main", issue: runs[id].issue?.id, setup: repo.setup, copy: repo.copyIgnored?.ticked, open: [], background: true,
  });
  const to = projectById(made.project);
  if (!to) throw new Error("the worktree was made but tri-code lost it");
  setRuns(id, "at", to.id);
  const values = { path: to.path, branch };
  if (!made.setup) return { ok: true, values, note: `worktree ${branch}` };
  // The setup runs first, as for New worktree: the next node needs what it installs.
  return waitOn(id, n, made.setup, "running the setup", (settle) => onceExited(made.setup!, (code) => settle({
    ok: code === 0, values, note: code === 0 ? `worktree ${branch}` : `worktree ${branch}: its setup failed (exit ${code})`,
  })));
}
