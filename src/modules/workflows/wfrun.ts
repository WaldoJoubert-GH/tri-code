// Running a Workflow: one node at a time, from the first, following next arrows on a pass and fail
// arrows (with their turns) on a fail (workflow.ts `after`). A run starts by hand or from an issue
// (the workflow's Trigger). Everything happens in windows you can watch: a shell node in a terminal
// of its own, an agent in its Command's window, a You Node in the Workflow window. A Worktree node
// makes a Worktree of the repo, and every node after it runs there.
//
// Runs live while the app does; they aren't saved yet.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { createSignal } from "solid-js";
import { createStore, produce } from "solid-js/store";
import { type Project, activePage, addTab, app, focusTab, isLocalHost, live, projectById, repoOf, screenOf, setTabWorkflow, showPage, space, worktreesOf } from "../../shared/state/state";
import { type AgentNode, type ShellNode, type Workflow, type WorkflowNode, type WorktreeNode, type YouNode, after, ancestors, agentAsk, fill, firstNode, lastJson, problems, shellCommand, varsIn, worktreeOf } from "./workflow";
import { type Try, emptyVars, givenText, hintsFor, keptValues, onlyNode, retryBlocked } from "./wfdebug";
import { onceExited, onceTurnEnds, pasteText, screenTail, sendText } from "../terminal";
import { agentBranch } from "../../shared/text/branchname";
import { type Branch, adoptWorktrees, createWorktree, kinds, utf16Base64 } from "../worktrees";
import { gitOf, openGitPanel } from "../git";
import { openUrlInProject, openUrlOnSpace } from "../browser";
import { openFile, openFileOnSpace } from "../editor";
import { type DevState, type UnifiedIssue, issueKey, slugOf } from "../issues";
import { flash, showToast } from "../../shared/ui/ui";
import { appFocused } from "../../shared/screens";
import { openWorkflowPanel } from "./wfstore";
import { addAsker } from "../../shared/sigs";
import { onSignal } from "../signals";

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
  | { kind: "you"; node: string; ask: string; choices: string[] | null; opened?: Opened; at: number }
  | { kind: "window"; node: string; tab: string; project: string; what: string; /** Since when it needs you, if it does. */ needs?: number };

/** A window a You Node opened, and the page in it for a browser. */
export interface Opened { project: string; tab: string; page?: string; kind: "git" | "browser" | "editor" }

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
  /** Every go of every node, oldest first. */
  tries: Try[];
  /** A test of this one node (Test this node), not the whole workflow. */
  test?: string;
  started: number;
}

export const [runs, setRuns] = createStore<Record<string, Run>>({});

/** A workflow's runs and tests, newest first. */
export const runsOf = (scope: string, workflow: string): Run[] =>
  Object.values(runs).filter((r) => r.scope === scope && r.workflow === workflow).sort((a, b) => b.started - a.started);

type Outcome = { ok: boolean; values: Record<string, unknown>; note: string; output?: string; source?: string; hints?: string[] };

/** The run every Workflow window that has it should show: the newest started, or one asked for. A new
 *  object each time, so asking twice works. */
export const [shownRun, setShownRun] = createSignal<{ id: string } | null>(null);

/** The window a project's runs are answered in. */
const answerTab = (projectId: string) => projectById(projectId)?.tabs.find((t) => t.kind === "workflow");

// A window a run waits on you for signals like an agent that needs you: what a You Node opened and the
// Workflow window to answer in, or an agent's window when it asks first or ends without a result.
addAsker((t) => {
  for (const r of Object.values(runs)) {
    const w = r.wait;
    if (!w) continue;
    const msg = `${r.workflow}: ${w.node} is waiting for you`;
    if (w.kind === "you") {
      if (t.id === w.opened?.tab || (t.kind === "workflow" && t.id === answerTab(r.start)?.id)) return { msg, at: w.at };
    } else if (w.needs && t.id === w.tab) return { msg, at: w.needs };
  }
  return null;
});

/** Sounds and notifies, as the project's signals are set, for the window a run now waits on you in. */
function alertFor(projectId: string, tabId: string, msg: string) {
  const p = projectById(projectId);
  const t = p?.tabs.find((x) => x.id === tabId);
  if (!p || !t) return;
  const looking = app.activeProject === p.id && !!screenOf(p, t.space) && !t.min && appFocused();
  onSignal(p.id, t, "blocked", msg, looking);
}

/** Who settles what a run waits on now: you (answer), a window, or Stop. */
const settlers = new Map<string, (o: Outcome) => void>();
/** Agent results from `workflow_return`, by the window they came from. */
const returns = new Map<string, (result: Record<string, unknown>) => void>();
/** Runs whose `drive` is going, so a retry can't start a second one beside it. */
const driving = new Set<string>();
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
    nodes: {}, values, fails: {}, tabs: {}, tries: [], started: Date.now(),
  });
  setShownRun({ id });
  listenForReturns();
  if (first) void drive(id);
  return id;
}

/** Runs only `node`, with `values` for its variables. `at` is the project it runs in. */
export function testNode(project: Project, at: Project, scope: string, wf: Workflow, node: WorkflowNode, values: Record<string, unknown>): string {
  const id = Math.random().toString(36).slice(2, 10);
  setRuns(id, {
    id, scope, workflow: wf.name, wf: JSON.parse(JSON.stringify(onlyNode(wf, node))), start: project.id, at: at.id, test: node.id,
    status: "running", node: node.id, nodes: {}, values, fails: {}, tabs: {}, tries: [], started: Date.now(),
  });
  setShownRun({ id });
  listenForReturns();
  void drive(id);
  return id;
}

/** Carries an ended run on from `node`, with the workflow as it is now (so a fix counts). Returns why
 *  it can't, or null. Files changed by earlier tries stay as they are. */
export function retryFrom(runId: string, saved: Workflow, node: string): string | null {
  const r = runs[runId];
  if (!r) return "that run is gone";
  if (!ended(runId) || driving.has(runId)) return "this run hasn't stopped yet";
  const target = saved.nodes.find((n) => n.id === node);
  // A test has no other nodes: its problems there (the variables' sources) don't count.
  const wf = r.test && target ? onlyNode(saved, target) : saved;
  const wrong = problems(saved).find((p) => !r.test || p.node === node);
  if (wrong) return `${wrong.node}: ${wrong.message}`;
  const why = retryBlocked(wf, node, (n) => r.nodes[n] === "passed");
  if (why) return why;
  if (wf.trigger === "issue" && !r.issue && !r.test) return "this run has no issue, and the workflow now starts from one: run it again";
  const before = new Set(ancestors(wf, node).map((n) => n.id));
  const values = r.test ? { ...r.values } : keptValues(wf, node, r.values);
  setRuns(runId, produce((x) => {
    x.wf = JSON.parse(JSON.stringify(wf));
    x.values = values;
    x.nodes = Object.fromEntries(Object.entries(x.nodes).filter(([n]) => before.has(n)));
    x.fails = {};
    if (!x.test && !worktreeOf(wf, node)) x.at = x.start;
    x.node = node;
    x.status = "running";
    x.why = undefined;
    x.wait = undefined;
  }));
  void drive(runId);
  return null;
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
  driving.add(id);
  try {
    await steps(id);
  } finally {
    driving.delete(id);
  }
}

/** The text an ended try's window shows; "" when it is gone. */
const shown = (tab?: string) => (tab ? screenTail(tab, 80).join("\n").trim() : "");

/** Notes that `node` starts; returns where its try is in the run and which variables it has empty. */
function startTry(id: string, node: WorkflowNode): { at: number; empty: string[] } {
  const r = runs[id];
  const p = projectById(node.kind === "worktree" ? r.start : r.at);
  const at = r.tries.length;
  const values = r.values;
  const t: Try = {
    id: `${id}-${at}`, node: node.id, kind: node.kind, n: r.tries.filter((x) => x.node === node.id).length + 1, started: Date.now(),
    note: "", dir: p?.path ?? "(the project is closed)", given: givenText(node, values), output: "", values: {}, hints: [], project: r.at,
  };
  const empty = emptyVars(node, values);
  setRuns(id, "tries", at, t);
  return { at, empty };
}

function endTry(id: string, at: number, node: WorkflowNode, out: Outcome, empty: string[]) {
  setRuns(id, "tries", at, produce((t) => {
    t.ended = Date.now();
    t.ok = out.ok;
    t.note = out.note;
    t.values = { ...out.values };
    t.source = out.source;
    t.output = out.output ?? shown(t.tab);
    const before = runs[id].tries.slice(0, at).findLast((x) => x.node === node.id);
    t.hints = [...hintsFor(node, t, empty, before), ...(out.hints ?? [])];
  }));
}

/** The window a node's try runs in, for `continue:` and for the debug drawer. */
function ranIn(id: string, node: string, tab: string, project = runs[id].at) {
  setRuns(id, produce((r) => {
    r.tabs[node] = tab;
    const t = r.tries.findLast((x) => x.node === node && x.ended == null);
    if (t) { t.tab = tab; t.project = project; }
  }));
}

async function steps(id: string) {
  for (;;) {
    const r = runs[id];
    if (!r || ended(id)) return;
    const node = r.wf.nodes.find((n) => n.id === r.node);
    if (!node) return void setRuns(id, { status: "failed", why: `there is no node ${r.node}` });
    setRuns(id, produce((x) => { x.nodes[node.id] = "running"; x.status = "running"; x.wait = undefined; }));
    const { at, empty } = startTry(id, node);
    let out: Outcome;
    try {
      out = await exec(id, node);
    } catch (e) {
      out = { ok: false, values: {}, note: e instanceof Error ? e.message : String(e) };
    } finally {
      settlers.delete(id);
      prompts.delete(id);
    }
    if (!runs[id]) return;
    endTry(id, at, node, ended(id) ? { ...out, ok: false, note: "stopped" } : out, empty);
    if (ended(id)) return void setRuns(id, "nodes", node.id, "failed");
    const step = after(runs[id].wf, node.id, out.ok, { ...runs[id].fails });
    setRuns(id, produce((x) => {
      for (const [k, v] of Object.entries(out.values)) x.values[`${node.id}.${k}`] = v;
      x.nodes[node.id] = out.ok ? "passed" : "failed";
      x.fails = step.fails;
      x.wait = undefined;
      if ("end" in step) { x.status = step.end; x.why = step.why; x.node = null; } else x.node = step.to;
    }));
    if ("end" in step) {
      flash(`${r.workflow}${r.test ? `, test of ${r.test}` : ""}: ${step.end === "done" ? "finished" : step.why}`);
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
/** The workspace a node's window opens on, 0-based; undefined is the project's active one. */
const spaceOf = (n: WorkflowNode) => (n.workspace ? n.workspace - 1 : undefined);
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
  const tab = addTab(p.id, "term", { agent: { id: "workflow", name: n.id, command: shellCommand(text(id, n.run), windows, utf16Base64), icon: "terminal" }, space: spaceOf(n) });
  ranIn(id, n.id, tab);
  return waitOn(id, n, tab, "running", (settle) => onceExited(tab, (code) => {
    const output = shown(tab);
    settle({ ok: code === 0, values: { exit: code, output }, note: `exit ${code}`, output });
  }));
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
      if (asking) tellWindow(id, n, tab, "asked something before starting");
      setRuns(id, { wait: { kind: "window", node: n.id, tab, project: runs[id].at, what: asking ? "asked something before starting: answer it in its window" : "starting", ...(asking ? { needs: Date.now() } : {}) } });
      if (asking) alertFor(runs[id].at, tab, `${runs[id].workflow}: ${n.id} asked something before starting`);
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

function fromResult(result: Record<string, unknown>, source: string): Outcome {
  const { status, ...rest } = result;
  return { source, ok: status === "done", values: { status, ...rest }, note: status === "done" ? "done" : `${String(status)}${rest.notes ? `: ${String(rest.notes)}` : ""}` };
}

async function runAgent(id: string, n: AgentNode): Promise<Outcome> {
  const p = here(id);
  const agent = app.agents.find((a) => a.id === n.agent);
  if (!agent) return { ok: false, values: {}, note: `there is no Command ${n.agent || "picked"}` };
  const earlier = n.window.startsWith("continue:") ? runs[id].tabs[n.window.slice("continue:".length)] : undefined;
  const reuse = earlier && p.tabs.some((t) => t.id === earlier) ? earlier : undefined;
  const tab = reuse ?? addTab(p.id, "term", { agent, space: spaceOf(n) });
  ranIn(id, n.id, tab);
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
    returns.set(tab, (result) => settle(fromResult(result, "workflow_return")));
    let offTurn = () => {};
    // At each end of its turn, look for the JSON on screen (for an agent without the tool).
    const arm = () => {
      offTurn = onceTurnEnds(tab, () => {
        const j = lastJson(screenTail(tab, 200).join("\n"));
        if (j && JSON.stringify(j) !== stale) settle(fromResult(j, "JSON read off its screen"));
        else {
          tellWindow(id, n, tab, "finished without a result");
          setRuns(id, "wait", (w) => (w?.kind === "window" ? { ...w, what: "finished its turn without a result", needs: Date.now() } : w));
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

/** Opens what a You Node is about. On the node's own workspace, it doesn't take you there. A Git window
 *  that is already open stays where it is. */
function openFor(p: Project, n: YouNode, id: string): Opened | undefined {
  const o = n.open, at = spaceOf(n);
  if (!o) return;
  const focused = () => space(p).focus ?? "";
  if (o.window === "git") {
    const tab = at === undefined ? openGitPanel(p) : p.tabs.find((t) => t.kind === "git")?.id ?? addTab(p.id, "git", { space: at });
    return { project: p.id, tab, kind: "git" };
  }
  if (o.window === "editor") {
    const path = inProject(p, text(id, o.file).trim());
    if (at !== undefined) return { project: p.id, tab: openFileOnSpace(p, path, at), kind: "editor" };
    openFile(p, path);
    return { project: p.id, tab: focused(), kind: "editor" };
  }
  const target = text(id, o.url).trim();
  if (!target) return;
  const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(target) ? target : `file:///${inProject(p, target).replace(/\\/g, "/").replace(/^\/+/, "")}`;
  if (at !== undefined) {
    const made = openUrlOnSpace(p.id, url, at);
    return made ? { project: p.id, ...made, kind: "browser" } : undefined;
  }
  openUrlInProject(p.id, url);
  const tab = projectById(p.id)?.tabs.find((t) => t.id === focused());
  return tab ? { project: p.id, tab: tab.id, page: activePage(tab)?.id, kind: "browser" } : undefined;
}

/** Takes you to what the run's You Node asks about, opened again if it was closed. */
export function openReview(runId: string) {
  const r = runs[runId];
  const w = r?.wait;
  if (w?.kind !== "you") return flash("this run isn't waiting for you any more");
  const there = (o?: Opened) => {
    const tab = o && projectById(o.project)?.tabs.find((t) => t.id === o.tab);
    return tab && (!o.page || tab.pages?.some((x) => x.id === o.page)) ? o : undefined;
  };
  let o = there(w.opened);
  if (!o) {
    const p = projectById(r.at);
    const n = r.wf.nodes.find((x) => x.id === w.node);
    if (!p) return flash("the project this run works in is closed");
    o = n?.kind === "you" ? openFor(p, n, runId) : undefined;
    if (!o) return;
    const opened = o;
    setRuns(runId, "wait", (x) => (x?.kind === "you" ? { ...x, opened } : x));
  }
  focusTab(o.project, o.tab);
  if (o.page) showPage(o.project, o.tab, o.page);
}

export const REVIEW_LABEL: Record<Opened["kind"], string> = { git: "Open Git", browser: "Open page", editor: "Open file" };

/** Takes you to the run in its Workflow window, where you answer. */
export function openApproval(runId: string) {
  const r = runs[runId];
  if (!r) return flash("that run is gone");
  const p = projectById(r.start);
  if (!p) return flash("the project this run started in is closed");
  const tab = openWorkflowPanel(p);
  setTabWorkflow(p.id, tab, r.workflow, false);
  setShownRun({ id: runId });
}

const TELL_MS = 15_000;
const DISMISS = { label: "Dismiss", run: () => {} };

/** A pop-up, whichever project you are in, that a window of the run needs you. */
function tellWindow(id: string, n: WorkflowNode, tab: string, what: string) {
  const project = runs[id].at;
  showToast({ ms: TELL_MS, msg: `${runs[id].workflow}: ${n.id} ${what}`, actions: [
    { label: "Show window", run: () => focusTab(project, tab) },
    { label: "Open run", run: () => openApproval(id) },
    DISMISS,
  ] });
}
async function runYou(id: string, n: YouNode): Promise<Outcome> {
  const p = here(id);
  const opened = openFor(p, n, id);
  if (opened) ranIn(id, n.id, opened.tab, opened.project);
  const list = n.choices ? runs[id].values[varsIn(n.choices)[0] ?? ""] : undefined;
  const choices = Array.isArray(list) ? list.map(String) : null;
  setRuns(id, { status: "waiting", wait: { kind: "you", node: n.id, ask: text(id, n.ask), choices, opened, at: Date.now() } });
  setRuns(id, "nodes", n.id, "waiting");
  const answer = answerTab(runs[id].start);
  const said = `${runs[id].workflow}: ${text(id, n.ask) || n.id}`;
  // Once, for the window to look at; the Workflow window is only marked.
  if (opened) alertFor(opened.project, opened.tab, said);
  else if (answer) alertFor(runs[id].start, answer.id, said);
  showToast({ ms: TELL_MS, msg: `${runs[id].workflow}: ${n.id} is waiting for you`, actions: [
    ...(opened ? [{ label: REVIEW_LABEL[opened.kind], run: () => openReview(id) }] : []),
    { label: "Open approval", run: () => openApproval(id) },
    DISMISS,
  ] });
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
  const before = worktreesOf(repo.id).some((w) => w.branch === branch);
  const made = await createWorktree(repo, branch, {
    base: gitOf(repo.id).status?.base ?? "main", issue: runs[id].issue?.id, setup: repo.setup, copy: repo.copyIgnored?.ticked, open: [], background: true, setupSpace: spaceOf(n),
  });
  const to = projectById(made.project);
  if (!to) throw new Error("the worktree was made but tri-code lost it");
  setRuns(id, "at", to.id);
  const values = { path: to.path, branch };
  if (!made.setup) return { ok: true, values, note: `worktree ${branch}`, hints: before ? ["This worktree was already there, so its setup script did not run again."] : [] };
  ranIn(id, n.id, made.setup, to.id);
  // The setup runs first, as for New worktree: the next node needs what it installs.
  return waitOn(id, n, made.setup, "running the setup", (settle) => onceExited(made.setup!, (code) => settle({
    output: shown(made.setup), ok: code === 0, values, note: code === 0 ? `worktree ${branch}` : `worktree ${branch}: its setup failed (exit ${code})`,
  })));
}
