// Starting and watching Workflow runs (wfrun.ts): the issue a run starts from, which workflow an
// issue runs, and the run card in the Workflow window where a You Node waits for your answer.

import { For, Show, createMemo, createSignal, onMount, type JSX } from "solid-js";
import { type Project, focusTab, repoOf, setApp, setTabWorkflow } from "../../shared/state/state";
import { Modal } from "../../shared/ui/Modal";
import { Icon } from "../../shared/ui/lucide";
import { flash } from "../../shared/ui/ui";
import { type UnifiedIssue, dev, loadDev, shownIssues, slugOf } from "../issues";
import { type IssueInput, type Run, REVIEW_LABEL, answer, canResend, dismissRun, issueInput, openReview, resendPrompt, startRun, stopRun } from "./wfrun";
import { listWorkflows, loadWorkflow, openWorkflowPanel, scopeOf } from "./wfstore";
import { problems } from "./workflow";

/** Pick an open issue of the project's repo to start a run from. */
export function IssuePicker(props: { project: Project; workflow: string; onPick: (issue: IssueInput) => void; onClose: () => void }): JSX.Element {
  const repo = () => repoOf(props.project);
  const state = () => dev[repo().id];
  const [q, setQ] = createSignal("");
  const list = createMemo(() => shownIssues(state(), { src: "all", status: "open", sort: "newest", q: q() }).slice(0, 60));
  onMount(() => { if (!state()) void loadDev(repo()).catch((e) => flash(`issues: ${e}`)); });
  const pick = (i: UnifiedIssue) => props.onPick(issueInput(state(), i));

  return (
    <Modal label={`Run ${props.workflow} on an issue`} onClose={props.onClose}>
      <div class="wf-dlg">
        <header>
          <span><Icon name="play" size={14} />Run {props.workflow} on an issue</span>
          <button type="button" class="wf-ibtn" title="Close (Esc)" onClick={props.onClose}><Icon name="x" /></button>
        </header>
        <input class="wf-search" type="search" placeholder="Search open issues" aria-label="Search open issues" autofocus value={q()}
          onInput={(e) => setQ(e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.isComposing && list()[0]) { e.preventDefault(); pick(list()[0]); } }} />
        <ul class="wf-issues">
          <For each={list()} fallback={<li class="wf-dim wf-pad">{state() ? "No open issues match." : "Loading issues…"}</li>}>
            {(i) => (
              <li>
                <button type="button" onClick={() => pick(i)}>
                  <b>{slugOf(state(), i)}</b><span>{i.title}</span>
                </button>
              </li>
            )}
          </For>
        </ul>
      </div>
    </Modal>
  );
}

/** Pick one of several workflows to run. */
function WorkflowPicker(props: { title: string; names: string[]; onPick: (name: string) => void; onClose: () => void }): JSX.Element {
  return (
    <Modal label={props.title} onClose={props.onClose}>
      <div class="wf-dlg">
        <header>
          <span><Icon name="workflow" size={14} />{props.title}</span>
          <button type="button" class="wf-ibtn" title="Close (Esc)" onClick={props.onClose}><Icon name="x" /></button>
        </header>
        <ul class="wf-issues">
          <For each={props.names}>
            {(n, i) => <li><button type="button" autofocus={i() === 0} onClick={() => props.onPick(n)}><Icon name="play" size={12} /><span>{n}</span></button></li>}
          </For>
        </ul>
      </div>
    </Modal>
  );
}

/** Starts `name` from `project` on `issue`, then shows the run in the project's Workflow window. */
export async function runWorkflow(project: Project, name: string, issue?: IssueInput): Promise<void> {
  const scope = scopeOf(project);
  const wf = await loadWorkflow(scope, name);
  if (!wf) return void flash(`there is no workflow ${name}`);
  const wrong = problems(wf);
  if (wrong.length) return void flash(`${name} has ${wrong.length} problem${wrong.length > 1 ? "s" : ""}: ${wrong[0].node} ${wrong[0].message}`);
  startRun(project, scope, wf, wf.trigger === "issue" ? issue : undefined);
  const tab = openWorkflowPanel(project);
  setTabWorkflow(project.id, tab, name, false);
  flash(`running ${name}${issue ? ` on ${issue.id}` : ""}`);
}

/** The Issues window's Run workflow: the project's workflows that start from an issue. Returns the
 *  picker to show when there is more than one. */
export function useRunOnIssue(project: () => Project) {
  const [choice, setChoice] = createSignal<{ issue: IssueInput; names: string[] } | null>(null);
  async function run(issue: IssueInput) {
    const scope = scopeOf(project());
    const names: string[] = [];
    for (const n of await listWorkflows(scope)) {
      const wf = await loadWorkflow(scope, n).catch(() => null);
      if (wf?.trigger === "issue") names.push(n);
    }
    if (!names.length) return void flash(`no workflow in ${repoOf(project()).name} starts from an issue: make one in the Workflows window`);
    if (names.length === 1) return void runWorkflow(project(), names[0], issue);
    setChoice({ issue, names });
  }
  const picker = () => (
    <Show when={choice()}>
      {(c) => (
        <WorkflowPicker title={`Run a workflow on ${c().issue.id}`} names={c().names} onClose={() => setChoice(null)}
          onPick={(n) => {
            // Read before closing: the picker's <Show> value is gone once it unmounts.
            const issue = c().issue;
            setChoice(null);
            void runWorkflow(project(), n, issue);
          }} />
      )}
    </Show>
  );
  return { run, picker };
}

// ── the run card ─────────────────────────────────────────────────────

const STATUS_ICON: Record<Run["status"], string> = { running: "loader-circle", waiting: "hand", done: "circle-check", failed: "circle-x", stopped: "circle-stop" };

export const ago = (t: number) => {
  const s = Math.round((Date.now() - t) / 1000);
  return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`;
};

export function showWindow(project: string, tab: string) {
  setApp("activeProject", project);
  focusTab(project, tab);
}

export function RunCard(props: { run: Run }): JSX.Element {
  const r = () => props.run;
  const [comment, setComment] = createSignal("");
  const live = () => r().status === "running" || r().status === "waiting";
  const line = () => {
    const x = r();
    if (x.status === "done") return "Finished";
    if (x.status === "failed" || x.status === "stopped") return x.why ?? x.status;
    if (x.wait?.kind === "you") return `${x.wait.node} is waiting for you`;
    if (x.wait?.kind === "window") return `${x.wait.node}: ${x.wait.what}`;
    return x.node ? `running ${x.node}` : "starting";
  };
  const reply = (ok: boolean, values: Record<string, unknown>) => {
    answer(r().id, ok, { comment: comment(), ...values }, ok ? `you chose ${String(values.choice ?? "approve")}` : "you asked for changes");
    setComment("");
  };

  return (
    <div class={`wf-run wf-run-${r().status}`}>
      <div class="wf-run-head">
        <Icon name={STATUS_ICON[r().status]} class={r().status === "running" ? "wf-spin" : ""} />
        <b>{r().test ? `Test of ${r().test}` : "Run"}</b>
        <Show when={r().issue}>{(i) => <span class="wf-dim">on {i().id}</span>}</Show>
        <span class="wf-dim">· {ago(r().started)}</span>
        <span class="wf-grow" />
        <Show when={live()} fallback={<button class="wf-ibtn" title="Clear this run" onClick={() => dismissRun(r().id)}><Icon name="x" /></button>}>
          <button class="wf-ib" title="Stop this run" onClick={() => stopRun(r().id)}><Icon name="square" />Stop</button>
        </Show>
      </div>
      <p class="wf-run-line">{line()}</p>

      <Show when={r().wait?.kind === "you" && r().wait as Extract<Run["wait"], { kind: "you" }>}>
        {(w) => (
          <div class="wf-ask">
            <p>{w().ask || "Carry on?"}</p>
            <textarea class="wf-ce" rows={2} placeholder="Comment (optional): what to change, or a note for later nodes" aria-label="Comment"
              value={comment()} onInput={(e) => setComment(e.currentTarget.value)} />
            <div class="wf-row wf-wrap">
              <Show when={w().opened}>
                {(o) => <button class="wf-ib" title="Go to what you are asked about" onClick={() => openReview(r().id)}><Icon name="app-window" />{REVIEW_LABEL[o().kind]}</button>}
              </Show>
              <Show when={w().choices} fallback={<button class="wf-ib wf-go" onClick={() => reply(true, { choice: "approve" })}><Icon name="check" />Approve</button>}>
                <For each={w().choices}>{(c) => <button class="wf-ib wf-go" onClick={() => reply(true, { choice: c })}><Icon name="check" />{c}</button>}</For>
              </Show>
              <button class="wf-ib" onClick={() => reply(false, {})}><Icon name="undo-2" />Request changes</button>
            </div>
          </div>
        )}
      </Show>

      <Show when={r().wait?.kind === "window" && r().wait as Extract<Run["wait"], { kind: "window" }>}>
        {(w) => (
          <div class="wf-row wf-wrap">
            <button class="wf-ib" onClick={() => showWindow(w().project, w().tab)}><Icon name="app-window" />Show window</button>
            <Show when={w().what !== "starting" && canResend(r().id)}>
              <button class="wf-ib" title="Type the prompt into its window again, if the first one went to a question" onClick={() => resendPrompt(r().id)}>
                <Icon name="send" />Send prompt again
              </button>
            </Show>
            <button class="wf-ib" title="Count this node as passed and go on" onClick={() => answer(r().id, true, { status: "done" })}><Icon name="check" />Passed</button>
            <button class="wf-ib" title="Count this node as failed" onClick={() => answer(r().id, false, { status: "blocked" })}><Icon name="x" />Failed</button>
          </div>
        )}
      </Show>

      <Show when={r().tries.some((t) => t.ended != null)}>
        <ol class="wf-log">
          <For each={r().tries.filter((t) => t.ended != null)}>
            {(l) => <li classList={{ "wf-bad": !l.ok }}><Icon name={l.ok ? "check" : "x"} size={12} /><b>{l.node}</b><span class="wf-dim">{l.note}</span></li>}
          </For>
        </ol>
      </Show>
    </div>
  );
}
