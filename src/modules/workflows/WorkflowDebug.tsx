// The debug drawer under a Workflow's graph (design/workflow-debug.html, variant A): every Try of a Run
// with what it was given, what came back and what to fix; Retry from here, Test this node and Copy
// report; and Check setup's results.

import { For, Show, createEffect, createMemo, createSignal, on, type JSX } from "solid-js";
import { type Project, projectById } from "../../shared/state/state";
import { openSettings } from "../../shared/nav";
import { copyText } from "../../shared/ui/clipboard";
import { Modal } from "../../shared/ui/Modal";
import { Icon } from "../../shared/ui/lucide";
import { flash } from "../../shared/ui/ui";
import { ago, showWindow } from "./WorkflowRun";
import { checkSetup } from "./wfcheck";
import { type Check, type Try, gaveBack, readInput, report, testInputs, took } from "./wfdebug";
import { type Run, retryFrom, testNode } from "./wfrun";
import { type Workflow, type WorkflowNode, problems, worktreeOf } from "./workflow";

export type DebugView = "tries" | "check";

const tryIcon = (t: Try) => (t.ended == null ? "loader-circle" : t.ok ? "circle-check" : "circle-x");
const tryClass = (t: Try) => (t.ended == null ? "wf-ri-running" : t.ok ? "wf-ri-passed" : "wf-ri-failed");
const CHECK_ICON = { ok: "circle-check", warn: "triangle-alert", bad: "circle-x" } as const;
const title = (t: Try) => `${t.node}, try ${t.n}`;
const runName = (r: Run) => `${r.test ? `Test of ${r.test}` : r.issue ? `Run on ${r.issue.id}` : "Run"}: ${r.status}, ${ago(r.started)}`;

export function DebugDrawer(props: {
  project: Project; scope: string; wf: Workflow; view: DebugView;
  runs: Run[]; run?: Run; sel: string | null;
  /** Saves pending edits. */
  onSave: () => Promise<void>;
  onView: (v: DebugView) => void;
  onRun: (id: string) => void;
  onSelect: (node: string) => void;
  onClose: () => void;
}): JSX.Element {
  const [picked, setPicked] = createSignal<string | null>(null);
  const [testing, setTesting] = createSignal<WorkflowNode | null>(null);
  const tries = () => props.run?.tries ?? [];
  /** The try clicked, while its node is still the selected one; else the selected node's last; else the last. */
  const current = createMemo((): Try | undefined => {
    const hit = tries().find((t) => t.id === picked());
    if (hit && (!props.sel || hit.node === props.sel)) return hit;
    return props.sel ? tries().findLast((t) => t.node === props.sel) : tries().at(-1);
  });
  const nodeNow = () => props.wf.nodes.find((n) => n.id === (current()?.node ?? props.sel));
  const going = () => props.run?.status === "running" || props.run?.status === "waiting";

  async function retry(t: Try) {
    const run = props.run;
    if (!run) return;
    await props.onSave();
    const why = retryFrom(run.id, props.wf, t.node);
    if (why) flash(`can't retry: ${why}`);
    else setPicked(null);
  }

  function test(n: WorkflowNode) {
    const wrong = problems(props.wf).find((p) => p.node === n.id);
    if (wrong) return flash(`can't test ${n.id}: ${wrong.message}`);
    setTesting(n);
  }

  /** Where a test of `n` runs: the worktree the shown run made, for a node after a worktree node. */
  const testAt = (n: WorkflowNode): Project =>
    (worktreeOf(props.wf, n.id) && props.run && projectById(props.run.at)) || props.project;

  return (
    <div class="wf-debug" role="region" aria-label="Debug">
      <div class="wf-dbar">
        <div class="wf-seg" role="group" aria-label="Show">
          <button aria-pressed={props.view === "tries"} onClick={() => props.onView("tries")}><Icon name="list" size={12} />Tries</button>
          <button aria-pressed={props.view === "check"} onClick={() => props.onView("check")}><Icon name="stethoscope" size={12} />Check setup</button>
        </div>
        <Show when={props.view === "tries" && props.runs.length > 1}>
          <select class="wf-pick" aria-label="Run" onChange={(e) => props.onRun(e.currentTarget.value)}>
            <For each={props.runs}>{(r) => <option value={r.id} selected={r.id === props.run?.id}>{runName(r)}</option>}</For>
          </select>
        </Show>
        <span class="wf-grow" />
        <Show when={props.view === "tries" && tries().length}>
          <button class="wf-ib" title="Copy every try as text, with what looks like a password or key hidden"
            onClick={() => { copyText(report(props.run!)); flash("copied the report; check it for secrets before sharing"); }}>
            <Icon name="copy" />Copy report
          </button>
        </Show>
        <button class="wf-ibtn" title="Close debug" onClick={() => props.onClose()}><Icon name="x" /></button>
      </div>

      <Show when={props.view === "tries"} fallback={<Checks project={props.project} wf={props.wf} onSelect={props.onSelect} />}>
        <div class="wf-dbody">
          <ol class="wf-dsteps">
            <For each={tries()} fallback={<li class="wf-dim wf-pad">No tries yet. Run the workflow, or select a node to test it.</li>}>
              {(t) => (
                <li>
                  <button aria-pressed={current()?.id === t.id} onClick={() => { setPicked(t.id); props.onSelect(t.node); }}>
                    <Icon name={tryIcon(t)} class={`${tryClass(t)}`} />
                    <span>{title(t)}</span>
                    <Show when={t.hints.length}><Icon name="triangle-alert" class="wf-warn" /></Show>
                    <small>{took(t)}</small>
                  </button>
                </li>
              )}
            </For>
          </ol>
          <div class="wf-detail">
            <Show when={current()} fallback={<p class="wf-dim">{props.sel ? `${props.sel} hasn't run${props.run ? " in this run" : ""}.` : "Select a node or a try."}</p>}>
              {(t) => (
                <>
                  <div class="wf-row"><Icon name={tryIcon(t())} class={tryClass(t())} /><b>{title(t())}</b><span class="wf-dim">{t().note || (t().ended == null ? "running" : "")}</span></div>
                  <For each={t().hints}>{(h) => <p class="wf-fix"><Icon name="triangle-alert" />{h}</p>}</For>
                  <Block label={t().kind === "worktree" ? "Project folder" : "Ran in"} text={t().dir} />
                  <Block label="Given (variables filled in)" text={t().given} />
                  <Block label="Output (last 80 lines)" text={t().output} />
                  <Show when={t().source}><Block label="Result came from" text={t().source!} /></Show>
                  <Show when={Object.keys(gaveBack(t())).length}><Block label="Gave back" text={JSON.stringify(gaveBack(t()), null, 2)} /></Show>
                </>
              )}
            </Show>
            <div class="wf-row wf-wrap wf-dacts">
              <Show when={current()?.ended != null && !going() && current()}>
                {(t) => (
                  <button class="wf-ib wf-go" title="Carry on this run from this node, with the workflow as it is now. File changes from earlier tries stay." onClick={() => void retry(t())}>
                    <Icon name="rotate-cw" />Retry from here
                  </button>
                )}
              </Show>
              <Show when={nodeNow()}>{(n) => <button class="wf-ib" title="Run only this node" onClick={() => test(n())}><Icon name="flask-conical" />Test this node</button>}</Show>
              <Show when={current()?.tab && projectById(current()!.project)?.tabs.some((x) => x.id === current()!.tab)}>
                <button class="wf-ib" onClick={() => showWindow(current()!.project, current()!.tab!)}><Icon name="app-window" />Show window</button>
              </Show>
            </div>
          </div>
        </div>
      </Show>

      <Show when={testing()} keyed>
        {(n) => (
          <TestForm wf={props.wf} node={n} at={testAt(n)} values={props.run?.values ?? {}} onClose={() => setTesting(null)}
            onTest={(values) => {
              const at = testAt(n);
              setTesting(null);
              setPicked(null);
              props.onRun(testNode(props.project, at, props.scope, props.wf, n, values));
              props.onSelect(n.id);
            }} />
        )}
      </Show>
    </div>
  );
}

function Block(props: { label: string; text: string }) {
  return (
    <Show when={props.text.trim()}>
      <div class="wf-dlbl">{props.label}</div>
      {/* Focusable, so a long one can be scrolled with the keyboard. */}
      <pre class="wf-pre" tabIndex={0} aria-label={props.label}>{props.text}</pre>
    </Show>
  );
}

function Checks(props: { project: Project; wf: Workflow; onSelect: (node: string) => void }) {
  const [checks, setChecks] = createSignal<Check[] | null>(null);
  const [failure, setFailure] = createSignal("");
  let turn = 0;
  async function look() {
    const mine = ++turn;
    setChecks(null);
    setFailure("");
    try {
      const got = await checkSetup(props.project, props.wf);
      if (mine === turn) setChecks(got);
    } catch (e) {
      if (mine === turn) setFailure(String(e));
    }
  }
  // Another workflow is another check; an edit waits for Check again.
  createEffect(on(() => props.wf.name, () => void look()));
  return (
    <div class="wf-checks">
      <div class="wf-row">
        <span class="wf-dim" role="status">{failure() || (checks() ? "It can find a missing program, but not a wrong password or a broken script." : "Checking…")}</span>
        <span class="wf-grow" />
        <button class="wf-ib" disabled={!checks() && !failure()} onClick={() => void look()}><Icon name="refresh-cw" />Check again</button>
      </div>
      <ul>
        <For each={checks() ?? []}>
          {(c) => (
            <li>
              <Icon name={CHECK_ICON[c.level]} class={`wf-ck-${c.level}`} />
              <b>{c.what}</b><span>{c.message}</span>
              <Show when={c.fix === "agents"}><button class="wf-ib" onClick={() => openSettings("agents")}><Icon name="settings" />Agent settings</button></Show>
              <Show when={c.level !== "ok" && c.node}>{(n) => <button class="wf-ib" onClick={() => props.onSelect(n())}><Icon name="pencil" />Show node</button>}</Show>
            </li>
          )}
        </For>
      </ul>
    </div>
  );
}

function TestForm(props: { wf: Workflow; node: WorkflowNode; at: Project; values: Record<string, unknown>; onTest: (values: Record<string, unknown>) => void; onClose: () => void }) {
  const inputs = testInputs(props.wf, props.node, props.values);
  const typed = inputs.map((i) => createSignal(i.text));
  return (
    <Modal label={`Test ${props.node.id}`} onClose={props.onClose}>
      <form class="wf-dlg" onSubmit={(e) => {
        e.preventDefault();
        props.onTest(Object.fromEntries(inputs.map((i, k) => [i.name, readInput({ ...i, text: typed[k][0]() })])));
      }}>
        <header>
          <span><Icon name="flask-conical" size={14} />Test {props.node.id}</span>
          <button type="button" class="wf-ibtn" title="Close (Esc)" onClick={props.onClose}><Icon name="x" /></button>
        </header>
        <div class="wf-tform">
          <p>This is a real run of one node in <code>{props.at.path}</code>. {props.node.kind === "worktree" ? "It makes a worktree." : "It can change files."}</p>
          <For each={inputs}>
            {(i, k) => (
              <label>
                <span>{i.name} <small class="wf-dim">{i.type === "list" ? "list, one per line" : i.type === "yes/no" ? "yes or no" : i.type}</small></span>
                <textarea class="wf-ce" rows={i.type === "list" ? 3 : 1} value={i.text} onInput={(e) => typed[k()][1](e.currentTarget.value)} />
              </label>
            )}
          </For>
          <div class="wf-row"><span class="wf-grow" /><button type="submit" class="wf-ib wf-go" autofocus={!inputs.length}><Icon name="play" />Run test</button></div>
        </div>
      </form>
    </Modal>
  );
}
