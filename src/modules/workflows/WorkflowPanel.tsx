// The Workflow Window (design/workflow-nodes.html, graph + variable menu A): one Workflow as an
// ELK-laid-out graph, and an inspector for the selected node where every variable and action is
// picked from a list, never typed. Edits save themselves (wfstore.ts). Run starts a run (wfrun.ts),
// shown on the graph and in the run card above the inspector.

import { activeElement, documentOf, onDocuments, viewOf } from "../../shared/screens";
import { For, Show, createEffect, createMemo, createResource, createSignal, on, onCleanup, onMount, type JSX } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { type Project, type Tab, app, repoOf, setTabWorkflow } from "../../shared/state/state";
import { parseListening } from "../browser";
import { Icon, iconSvg } from "../../shared/ui/lucide";
import { ask, flash } from "../../shared/ui/ui";
import {
  type FieldType, type NodeKind, type Trigger, type VarGroup, type Workflow, type WorkflowNode, RETURN_FIELDS, WORKSPACES,
  addNode, ancestors, firstNode, nextOf, onFail, openedBy, opensWindow, outputsOf, problems, removeNode, renameNode, setNext, setOnFail, typeAt, variablesFor, varsIn, worktreeOf,
} from "./workflow";
import { NODE_H, NODE_W, type Placed, arrowPath, layoutWorkflow } from "./wfgraph";
import { type Scope, deleteWorkflow, listWorkflows, loadWorkflow, saveAsTemplate, saveWorkflow, scopeOf, useTemplate } from "./wfstore";
import { runsOf, shownRun } from "./wfrun";
import { DebugDrawer, type DebugView } from "./WorkflowDebug";
import { IssuePicker, RunCard, runWorkflow } from "./WorkflowRun";
import "./workflow.css";

const KIND_ICON: Record<NodeKind | "input", string> = { shell: "terminal", agent: "bot", you: "user-round", worktree: "git-branch-plus", input: "circle-dot" };
const KIND_CLASS: Record<NodeKind | "input", string> = { shell: "sh", agent: "ai", you: "you", worktree: "wt", input: "in" };
const KIND_NAME: Record<NodeKind, string> = { shell: "shell", agent: "agent", you: "you", worktree: "worktree" };
const TRIGGER_NAME: Record<Trigger, string> = { issue: "An issue", manual: "Run by hand" };
const RUN_ICON = { running: "loader-circle", waiting: "hand", passed: "circle-check", failed: "circle-x" } as const;
/** Newly shipped attributes Solid's JSX types don't know yet. */
const attrs = (a: Record<string, string>) => a as object;
/** The browser lays a popover out against its anchor (position-area); older engines get coordinates. */
const anchored = typeof CSS !== "undefined" && CSS.supports("position-area: block-end");
/** Arrow keys in a menu, where the browser has no focusgroup to do it. */
function menuKeys(e: KeyboardEvent) {
  if ("focusGroup" in HTMLElement.prototype || !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
  const items = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  const i = items.indexOf(activeElement() as HTMLButtonElement);
  const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : (i + (e.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
  e.preventDefault();
  items[next]?.focus();
}
/** Without native focusgroup, a menu says what it is itself. */
const menuRole = (): { role?: "menu" } => ("focusGroup" in HTMLElement.prototype ? {} : { role: "menu" });
const itemRole = (): { role?: "menuitem" } => ("focusGroup" in HTMLElement.prototype ? {} : { role: "menuitem" });
const WINDOWS = { git: "Git Window", browser: "Browser Window", editor: "Editor Window" } as const;
const TYPES: FieldType[] = ["text", "path", "url", "list", "yes/no"];
const MAXES = [1, 2, 3, 5, 10];
const NAME_OK = /^[A-Za-z0-9_-]{1,80}$/;
const SAVE_AFTER = 400;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const terminalAgents = () => app.agents.filter((a) => !a.url);

/** A node's one-line summary on the graph: its text with variables as `node.field`. */
function summary(n: WorkflowNode): string {
  const t = n.kind === "shell" ? n.run : n.kind === "agent" ? n.prompt : n.kind === "worktree" ? n.branch : n.ask;
  return t.replace(/\{\{\s*([^}]*?)\s*\}\}/g, "$1").split("\n").find((l) => l.trim()) ?? "";
}

// ── chips ──────────────────────────────────────────────────────────

/** A variable as a chip: coloured and iconed by where it comes from, red when it isn't available. */
function chipHtml(wf: Workflow, node: string, v: string): string {
  const dot = v.lastIndexOf(".");
  const src = v.slice(0, dot), field = v.slice(dot + 1);
  const t = typeAt(wf, node, v);
  const from = src.startsWith("input.") ? "input" : wf.nodes.find((n) => n.id === src)?.kind;
  const cls = !t || !from ? "bad" : KIND_CLASS[from];
  const icon = !t || !from ? "circle-alert" : KIND_ICON[from];
  const label = src.startsWith("input.") ? src.slice(6) : src;
  return `<span class="wf-chip ${cls}" contenteditable="false" data-var="${esc(v)}" title="${esc(t ? `${v} · ${t}` : `${v} isn't available here`)}">${iconSvg(icon)}${esc(label)}.<b>${esc(field)}</b></span>`;
}

const chipsHtml = (wf: Workflow, node: string, text: string) =>
  text.split(/(\{\{[^}]*\}\})/).map((p) => (/^\{\{/.test(p) ? chipHtml(wf, node, p.slice(2, -2).trim()) : esc(p))).join("");

/** A chip field's text back as stored: chips become `{{var}}`. */
function fromChips(el: Node): string {
  let s = "";
  for (const c of el.childNodes) {
    if (c.nodeType === Node.TEXT_NODE) s += c.textContent ?? "";
    else if (c instanceof HTMLElement && c.dataset.var) s += `{{${c.dataset.var}}}`;
    else if (c.nodeName === "BR") s += "\n";
    else s += (c.nodeName === "DIV" ? "\n" : "") + fromChips(c);
  }
  return s.replace(/​/g, "");
}

type Menu = { groups: VarGroup[]; pick: (v: string) => void };

export default function WorkflowPanel(props: { project: Project; tab: Tab; focused: boolean }): JSX.Element {
  const [names, setNames] = createSignal<string[]>([]);
  const [wf, setWf] = createSignal<Workflow | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [sel, setSel] = createSignal<string | null>(null);
  const [placed, setPlaced] = createSignal<Placed | null>(null);
  const [menu, setMenu] = createSignal<Menu | null>(null);
  const [picking, setPicking] = createSignal(false);
  let menuEl: HTMLDivElement | undefined;
  // Per window, so two Workflow windows' menus don't share an id.
  const newMenuId = `wf-new-${props.tab.id}`;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;

  // ── loading and saving ─────────────────────────────────────────────

  // The project's own Workflows, or the templates every project copies from.
  const [templates, setTemplates] = createSignal(!!props.tab.wfTemplates);
  const [templateNames, setTemplateNames] = createSignal<string[]>([]);
  const scope = (): Scope => (templates() ? null : scopeOf(props.project));
  // The scope the open workflow was loaded from, so a save after switching goes back to it.
  let loadedFrom: Scope = null;

  async function flush() {
    clearTimeout(saveTimer);
    const w = wf();
    if (!dirty || !w) return;
    dirty = false;
    await saveWorkflow(loadedFrom, w).catch((e) => flash(`couldn't save ${w.name}: ${e}`));
  }

  function change(next: Workflow) {
    setWf(next);
    dirty = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void flush(), SAVE_AFTER);
  }

  async function open(name: string) {
    await flush();
    try {
      const from = scope();
      const w = await loadWorkflow(from, name);
      if (!w) return void (await refresh());
      loadedFrom = from;
      setWf(w);
      setFailure(null);
      setSel(null);
      setTabWorkflow(props.project.id, props.tab.id, name, templates());
    } catch (e) {
      setWf(null);
      setFailure(String(e));
    }
  }

  async function refresh(pick?: string) {
    await flush();
    const [list, tpls] = await Promise.all([listWorkflows(scope()), listWorkflows(null)]);
    setNames(list);
    setTemplateNames(tpls);
    const want = [pick, props.tab.workflow, list[0]].find((n) => n && list.includes(n));
    if (want) await open(want);
    else {
      setWf(null);
      setTabWorkflow(props.project.id, props.tab.id, undefined, templates());
    }
  }

  async function showTemplates(on: boolean) {
    if (on === templates()) return;
    await flush();
    setTemplates(on);
    setTabWorkflow(props.project.id, props.tab.id, undefined, on);
    await refresh().catch((e) => setFailure(String(e)));
  }

  /** Copies a template into this project and shows the copy. */
  async function adopt(template: string) {
    try {
      const name = await useTemplate(template, scopeOf(props.project));
      flash(`${template} is now in ${repoOf(props.project).name}; edit it there`);
      setTemplates(false);
      await refresh(name);
    } catch (e) {
      flash(String(e));
    }
  }

  async function shareAsTemplate() {
    const w = wf();
    if (!w) return;
    await flush();
    const name = await saveAsTemplate(w).catch((e) => void flash(String(e)));
    if (name) {
      setTemplateNames(await listWorkflows(null));
      flash(`saved as template ${name}`);
    }
  }

  onMount(() => void refresh().catch((e) => setFailure(String(e))));
  onCleanup(() => void flush());
  // Asked from outside to show another of the project's workflows (a run started from an issue).
  createEffect(on(() => props.tab.workflow, (name) => {
    if (name && !props.tab.wfTemplates && name !== wf()?.name) {
      if (templates()) void showTemplates(false).then(() => refresh(name));
      else void refresh(name);
    }
  }, { defer: true }));

  const freeName = (base: string) => {
    let n = base;
    for (let i = 2; names().includes(n); i++) n = `${base}-${i}`;
    return n;
  };

  async function create(example: boolean) {
    const name = freeName(example ? "issue-to-merge" : "workflow");
    const w: Workflow = example ? exampleWorkflow(name) : { name, trigger: "manual", nodes: [], edges: [] };
    await saveWorkflow(scope(), w).catch((e) => flash(`couldn't save ${name}: ${e}`));
    await refresh(name);
  }

  /** The New menu: blank, or (in a project) a copy of a template. */
  function onNew(v: string) {
    if (v === "blank") void create(false);
    else if (v === "example") void create(true);
    else if (v) void adopt(v);
  }

  async function renameWorkflow(to: string) {
    const w = wf();
    if (!w || to === w.name) return;
    if (!NAME_OK.test(to)) return flash("a workflow name can only have letters, digits, - and _");
    if (names().includes(to)) return flash(`there is already a workflow called ${to}`);
    await flush();
    await saveWorkflow(loadedFrom, { ...w, name: to });
    await deleteWorkflow(loadedFrom, w.name);
    await refresh(to);
  }

  async function removeWorkflow() {
    const w = wf();
    if (!w) return;
    if (!(await ask(`Delete the ${templates() ? "template" : "workflow"} ${w.name}? This can't be undone.`))) return;
    dirty = false;
    await deleteWorkflow(loadedFrom, w.name);
    flash(`deleted ${w.name}`);
    await refresh();
  }

  // ── layout ─────────────────────────────────────────────────────────

  // Only what moves things re-runs ELK: the node names and the arrows.
  const shape = createMemo(() => {
    const w = wf();
    return w ? JSON.stringify([w.nodes.map((n) => n.id), w.edges]) : "";
  });
  let layoutRun = 0;
  createEffect(on(shape, () => {
    const w = wf();
    const run = ++layoutRun;
    if (!w) return setPlaced(null);
    layoutWorkflow(w).then((g) => run === layoutRun && setPlaced(g)).catch((e) => flash(`layout failed: ${e}`));
  }));

  // ── editing ────────────────────────────────────────────────────────

  const all = createMemo(() => (wf() ? problems(wf()!) : []));
  const problemsOf = (id: string) => all().filter((p) => p.node === id);
  const node = () => wf()?.nodes.find((n) => n.id === sel());

  function patch(id: string, fn: (n: WorkflowNode) => WorkflowNode) {
    const w = wf()!;
    change({ ...w, nodes: w.nodes.map((n) => (n.id === id ? fn(n) : n)) });
  }

  function add(kind: NodeKind) {
    let { wf: w, id } = addNode(wf()!, kind);
    if (kind === "agent") w = { ...w, nodes: w.nodes.map((n) => (n.id === id && n.kind === "agent" ? { ...n, agent: terminalAgents()[0]?.id ?? "" } : n)) };
    if (kind === "worktree" && w.trigger === "issue") w = { ...w, nodes: w.nodes.map((n) => (n.id === id && n.kind === "worktree" ? { ...n, branch: "{{input.issue.id}}" } : n)) };
    // A new node follows the selected one when that has nowhere to go yet. A worktree with nothing
    // selected goes first, so the whole run happens in it.
    const from = sel();
    const first = firstNode(wf()!);
    if (from && !nextOf(w, from)) w = setNext(w, from, id);
    else if (!from && kind === "worktree" && first) w = setNext(w, id, first);
    change(w);
    setSel(id);
  }

  function rename(from: string, to: string) {
    const w = wf()!;
    const next = renameNode(w, from, to.trim());
    if (next === w) return flash(to.trim() ? `there is already a node called ${to.trim()}` : "a node needs a name");
    change(next);
    setSel(to.trim());
  }

  function remove(id: string) {
    change(removeNode(wf()!, id));
    setSel(null);
  }

  function onKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement;
    if (t.closest("input, select, textarea, [contenteditable]")) return;
    if ((e.key === "Delete" || e.key === "Backspace") && sel()) { e.preventDefault(); remove(sel()!); }
    else if (e.key === "Escape" && sel()) setSel(null);
  }

  /** The Variable menu, tethered to its button: by the browser (the popover's source is its anchor),
   *  or placed by hand where anchor positioning is missing. */
  function openMenu(btn: HTMLElement, groups: VarGroup[], pick: (v: string) => void) {
    setMenu({ groups, pick });
    if (!menuEl) return;
    if (!anchored) {
      const r = btn.getBoundingClientRect();
      menuEl.style.left = `${Math.max(8, Math.min(r.right - 270, innerWidth - 280))}px`;
      menuEl.style.top = `${Math.min(r.bottom + 4, innerHeight - 350)}px`;
    }
    (menuEl.showPopover as (o?: { source?: HTMLElement }) => void).call(menuEl, { source: btn });
    menuEl.querySelector<HTMLButtonElement>("button")?.focus();
  }

  // ── running ────────────────────────────────────────────────────────

  const myRuns = createMemo(() => (wf() && !templates() ? runsOf(scopeOf(props.project), wf()!.name) : []));
  // The run picked in the debug drawer, while it is there; else the newest.
  const [pickedRun, setPickedRun] = createSignal<string | null>(null);
  const run = () => myRuns().find((r) => r.id === pickedRun()) ?? myRuns()[0];
  // A run is shown as it starts, and when its pop-up asks for it.
  createEffect(on(shownRun, (s) => { if (s) setPickedRun(s.id); }));
  const [debug, setDebug] = createSignal<DebugView | null>(null);
  const runOf = (id: string) => run()?.nodes[id];
  const runBlocked = () => (templates() ? "Copy a template into the project to run it" : all().length ? "Fix the problems first" : "");

  function startRunClick() {
    const w = wf();
    if (!w || runBlocked()) return;
    if (w.trigger === "issue") return void setPicking(true);
    void flush().then(() => runWorkflow(props.project, w.name));
  }

  // ── view ───────────────────────────────────────────────────────────

  return (
    <div class="wf-root" tabIndex={-1} onKeyDown={onKey}>
      <div class="wf-ph">
        <div class="wf-seg" role="group" aria-label="Whose workflows">
          <button aria-pressed={!templates()} onClick={() => void showTemplates(false)} title={`${repoOf(props.project).name}'s own workflows, adapted from templates`}>
            <Icon name="folder-git-2" size={12} />{repoOf(props.project).name}
          </button>
          <button aria-pressed={templates()} onClick={() => void showTemplates(true)} title="Templates every project can copy">
            <Icon name="layout-template" size={12} />Templates
          </button>
        </div>
        <Show when={names().length} fallback={<span class="wf-dim">{templates() ? "No templates yet" : "No workflows yet"}</span>}>
          <select class="wf-pick wf-which" aria-label="Workflow" onChange={(e) => void open(e.currentTarget.value)}>
            <For each={names()}>{(n) => <option value={n} selected={n === wf()?.name}>{n}</option>}</For>
          </select>
        </Show>
        <Show when={wf()}>
          {(w) => (
            <input class="wf-name" value={w().name} aria-label="Workflow name" spellcheck={false}
              onChange={(e) => { const el = e.currentTarget; void renameWorkflow(el.value.trim()).then(() => { el.value = wf()?.name ?? ""; }); }} />
          )}
        </Show>
        {/* A menu button: the browser opens and closes the popover (commandfor), and tethers it. */}
        <button id={`${newMenuId}-btn`} class="wf-ib" type="button" aria-haspopup="menu" aria-expanded="false" title={templates() ? "New template" : "New workflow in this project"}
          {...attrs({ commandfor: newMenuId, command: "toggle-popover" })}
          onKeyDown={(e) => {
            // ArrowDown opens the menu and goes into it; Enter and Space are the browser's.
            if (e.key !== "ArrowDown") return;
            e.preventDefault();
            const m = documentOf().getElementById(newMenuId);
            if (m && !m.matches(":popover-open")) e.currentTarget.click();
            m?.querySelector<HTMLButtonElement>("button")?.focus();
          }}>
          <Icon name="plus" size={12} />New<Icon name="chevron-down" size={12} />
        </button>
        <div id={newMenuId} class="wf-menu" popover="auto"
          onToggle={(e) => e.currentTarget.ownerDocument.getElementById(`${newMenuId}-btn`)?.setAttribute("aria-expanded", String(e.newState === "open"))}
          onClick={(e) => { const v = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-new]")?.dataset.new; if (v) { e.currentTarget.hidePopover(); onNew(v); } }}>
          <div {...attrs({ focusgroup: "menu nomemory" })} {...menuRole()} aria-labelledby={`${newMenuId}-btn`} onKeyDown={menuKeys}>
            <button type="button" data-new="blank" {...itemRole()}><Icon name="file" size={13} />Blank</button>
            <Show when={templates()}>
              <button type="button" data-new="example" {...itemRole()}><Icon name="file-plus" size={13} />Issue to merge example</button>
            </Show>
            <Show when={!templates() && templateNames().length}>
              <hr />
              <div class="wf-gh">From template</div>
              <For each={templateNames()}>{(t) => <button type="button" data-new={t} {...itemRole()}><Icon name="layout-template" size={13} />{t}</button>}</For>
            </Show>
          </div>
        </div>
        <Show when={wf()?.template}>{(t) => <span class="wf-dim wf-from" title="Copied from this template; changes to the template don't reach this copy">from {t()}</span>}</Show>
        <span class="wf-grow" />
        <Show when={wf()}>
          <Show when={all().length}>
            <span class="wf-problems" title={all().map((p) => `${p.node || "?"}: ${p.message}`).join("\n")}>
              <Icon name="circle-alert" />{all().length} {all().length === 1 ? "problem" : "problems"}
            </span>
          </Show>
          <button class="wf-ib" onClick={() => add("shell")} title="Add a shell node"><Icon name="plus" /><Icon name="terminal" /></button>
          <button class="wf-ib" onClick={() => add("agent")} title="Add an agent node"><Icon name="plus" /><Icon name="bot" /></button>
          <button class="wf-ib" onClick={() => add("you")} title="Add a you node"><Icon name="plus" /><Icon name="user-round" /></button>
          <button class="wf-ib" onClick={() => add("worktree")} title="Add a worktree node: later nodes run in a new worktree"><Icon name="plus" /><Icon name="git-branch-plus" /></button>
          <Show when={!templates()}>
            <button class="wf-ib" aria-pressed={!!debug()} title="Show what each node was given, what came back and what to fix" onClick={() => setDebug((v) => (v ? null : "tries"))}>
              <Icon name="bug" />Debug
            </button>
            <button class="wf-ib wf-go" disabled={!!runBlocked()} onClick={startRunClick}
              title={runBlocked() || (wf()!.trigger === "issue" ? "Pick an issue and run this workflow on it" : "Run this workflow now")}>
              <Icon name="play" />{wf()!.trigger === "issue" ? "Run on issue…" : "Run"}
            </button>
          </Show>
          <Show when={templates()} fallback={
            <button class="wf-ib" onClick={() => void shareAsTemplate()} title="Save a copy as a template other projects can use"><Icon name="layout-template" />Save as template</button>
          }>
            <button class="wf-ib wf-go" onClick={() => void adopt(wf()!.name)} title={`Copy this template into ${repoOf(props.project).name} to adapt it there`}>
              <Icon name="copy-plus" />Use in {repoOf(props.project).name}
            </button>
          </Show>
          <button class="wf-ib" onClick={() => void removeWorkflow()} title="Delete this workflow">
            <Icon name="trash-2" />
          </button>
        </Show>
      </div>

      <Show when={!failure()} fallback={<div class="wf-empty"><Icon name="circle-alert" size={20} /><p>{failure()}</p></div>}>
        <Show when={wf()} fallback={
          <Show when={!templates()} fallback={
            <div class="wf-empty">
              <Icon name="layout-template" size={28} />
              <p>Templates are workflows every project can copy and then adapt: its agent, pages, ports and commands. Start blank, or from the issue-to-merge example.</p>
              <div class="wf-row">
                <button class="wf-ib" onClick={() => void create(false)}><Icon name="plus" />Blank template</button>
                <button class="wf-ib" onClick={() => void create(true)}><Icon name="file-plus" />Issue to merge example</button>
              </div>
            </div>
          }>
            <div class="wf-empty">
              <Icon name="workflow" size={28} />
              <p>{repoOf(props.project).name} has no workflows yet. Copy a template to adapt it here, or start blank.</p>
              <Show when={templateNames().length} fallback={
                <div class="wf-row">
                  <button class="wf-ib" onClick={() => void showTemplates(true)}><Icon name="layout-template" />Make a template</button>
                  <button class="wf-ib" onClick={() => void create(false)}><Icon name="plus" />Blank workflow</button>
                </div>
              }>
                <ul class="wf-tpls">
                  <For each={templateNames()}>
                    {(t) => <li><button class="wf-ib" onClick={() => void adopt(t)}><Icon name="copy-plus" />Use {t}</button></li>}
                  </For>
                  <li><button class="wf-ib" onClick={() => void create(false)}><Icon name="plus" />Blank workflow</button></li>
                </ul>
              </Show>
            </div>
          </Show>
        }>
          {(w) => (
            <div class="wf-main">
            <div class="wf-body">
              <div class="wf-graph" onClick={(e) => { if (!(e.target as Element).closest(".wf-node")) setSel(null); }}>
                <Show when={w().nodes.length} fallback={<div class="wf-empty"><p>No nodes yet. Add one with the buttons above.</p></div>}>
                  <Show when={placed()}>
                    {(g) => (
                      <div class="wf-canvas" style={{ width: `${g().width}px`, height: `${g().height}px` }}>
                        <svg class="wf-edges" width={g().width} height={g().height}>
                          <For each={g().edges}>
                            {(e) => {
                              const a = arrowPath(e.points);
                              return (
                                <g class={e.fail ? "fail" : ""}>
                                  <path d={a.d} />
                                  <polygon points={a.head} />
                                  <Show when={e.label}>{(l) => <text x={l().x} y={l().y + 9}>{l().text}</text>}</Show>
                                </g>
                              );
                            }}
                          </For>
                        </svg>
                        <For each={g().nodes}>
                          {(pn) => (
                            <Show when={w().nodes.find((n) => n.id === pn.id)}>
                              {(n) => (
                                <button
                                  class={`wf-node ${KIND_CLASS[n().kind]}`}
                                  classList={{ "wf-on": sel() === pn.id, "wf-bad": problemsOf(pn.id).length > 0, [`wf-r-${runOf(pn.id)}`]: !!runOf(pn.id) }}
                                  style={{ left: `${pn.x}px`, top: `${pn.y}px`, width: `${NODE_W}px`, height: `${NODE_H}px` }}
                                  onClick={() => setSel(pn.id)}
                                >
                                  <span class="wf-nt">
                                    <span>{pn.id}</span>
                                    <span class="wf-nk">
                                      <Show when={runOf(pn.id)}>{(s) => <Icon name={RUN_ICON[s()]} class={`wf-ri wf-ri-${s()}`} />}</Show>
                                      <Show when={problemsOf(pn.id).length}><Icon name="circle-alert" class="wf-badicon" /></Show>
                                      <Show when={n().kind !== "worktree" && worktreeOf(w(), pn.id)}>
                                        <span title={`Runs in the worktree ${worktreeOf(w(), pn.id)} makes`} class="wf-inwt"><Icon name="git-branch" /></span>
                                      </Show>
                                      <Icon name={KIND_ICON[n().kind]} />
                                      {n().kind === "agent" ? terminalAgents().find((a) => a.id === (n() as { agent: string }).agent)?.name ?? "" : ""}
                                    </span>
                                  </span>
                                  <span class="wf-nd">{summary(n()) || "empty"}</span>
                                </button>
                              )}
                            </Show>
                          )}
                        </For>
                      </div>
                    )}
                  </Show>
                </Show>
              </div>
              {/* Not an <aside>: styles.css gives every aside the sidebar's grid-area, which pushed this off the window. */}
              <div class="wf-inspector" role="complementary" aria-label="Node settings">
                <Show when={run()}>{(r) => <RunCard run={r()} />}</Show>
                <Show when={node()} fallback={<Overview wf={w()} problems={all()} onPick={setSel} onTrigger={(t) => change({ ...w(), trigger: t })} />}>
                  {(n) => (
                    <Inspector
                      project={props.project} template={templates()} wf={w()} node={n()} problems={problemsOf(n().id)}
                      onPatch={(fn) => patch(n().id, fn)}
                      onRename={(to) => rename(n().id, to)}
                      onRemove={() => remove(n().id)}
                      onWires={(next) => change(next)}
                      onMenu={openMenu}
                    />
                  )}
                </Show>
              </div>
            </div>
            <Show when={!templates() && debug()}>
              {(v) => (
                <DebugDrawer project={props.project} scope={scopeOf(props.project)} wf={w()} view={v()} runs={myRuns()} run={run()} sel={sel()}
                  onSave={flush} onView={setDebug} onRun={setPickedRun} onSelect={setSel} onClose={() => setDebug(null)} />
              )}
            </Show>
            </div>
          )}
        </Show>
      </Show>

      <Show when={picking() && wf()}>
        {(w) => (
          <IssuePicker project={props.project} workflow={w().name} onClose={() => setPicking(false)}
            onPick={(issue) => {
              // Read before closing: the picker's <Show> value is gone once it unmounts.
              const name = w().name;
              setPicking(false);
              void flush().then(() => runWorkflow(props.project, name, issue));
            }} />
        )}
      </Show>

      {/* The Variable menu: a popover the browser tethers to the button that opened it (showPopover's source). */}
      <div ref={menuEl} class="wf-varmenu wf-menu" popover="auto" aria-label="Variables"
        onMouseDown={(e) => e.preventDefault()} onToggle={(e) => { if (e.newState === "closed") setMenu(null); }}>
        <Show when={menu()}>
          {(m) => (
            <Show when={m().groups.length} fallback={<div class="wf-dim wf-pad">Nothing before this node yet.</div>}>
              <div {...attrs({ focusgroup: "menu nomemory" })} {...menuRole()} aria-label="Variables" onKeyDown={menuKeys}>
                <For each={m().groups}>
                  {(g) => (
                    <>
                      <div class="wf-gh" aria-hidden="true"><Icon name={KIND_ICON[g.kind]} size={11} />{g.label}</div>
                      <For each={g.vars}>
                        {(f) => (
                          <button type="button" {...itemRole()} onClick={() => { menuEl?.hidePopover(); m().pick(`${g.source}.${f.name}`); }}>
                            <code>{g.label}.{f.name}</code><small>{f.type}</small>
                          </button>
                        )}
                      </For>
                    </>
                  )}
                </For>
              </div>
            </Show>
          )}
        </Show>
      </div>
    </div>
  );
}

// ── inspector ────────────────────────────────────────────────────────

function Section(props: { label: string; action?: JSX.Element; children: JSX.Element }) {
  return (
    <div class="wf-sec">
      <div class="wf-lbl"><span>{props.label}</span>{props.action}</div>
      {props.children}
    </div>
  );
}

/** A select whose options are [value, label] pairs. */
function Pick(props: { value: string; options: [string, string][]; label: string; class?: string; onChange: (v: string) => void }) {
  return (
    <select class={`wf-pick ${props.class ?? ""}`} aria-label={props.label} onChange={(e) => props.onChange(e.currentTarget.value)}>
      <For each={props.options}>{([v, l]) => <option value={v} selected={v === props.value}>{l}</option>}</For>
    </select>
  );
}

/** A select in groups (empty groups left out). A value in no group is kept as its own option, so a
 *  saved address that isn't a favourite or listening right now still shows. */
function GroupPick(props: { value: string; groups: [string, [string, string][]][]; label: string; empty?: string; class?: string; onChange: (v: string) => void }) {
  const known = () => props.groups.some(([, opts]) => opts.some(([v]) => v === props.value));
  return (
    <select class={`wf-pick ${props.class ?? ""}`} aria-label={props.label} onChange={(e) => props.onChange(e.currentTarget.value)}>
      <Show when={props.empty}><option value="" selected={!props.value}>{props.empty}</option></Show>
      <Show when={props.value && !known()}><option value={props.value} selected>{props.value}</option></Show>
      <For each={props.groups.filter(([, opts]) => opts.length)}>
        {([name, opts]) => (
          <optgroup label={name}>
            <For each={opts}>{([v, l]) => <option value={v} selected={v === props.value}>{l}</option>}</For>
          </optgroup>
        )}
      </For>
    </select>
  );
}

/** Text with variables as chips. Variables come in through the Variable menu, at the caret. */
function ChipField(props: {
  wf: Workflow; node: string; value: string; label: string; tall?: boolean;
  onChange: (v: string) => void;
  onMenu: (btn: HTMLElement, groups: VarGroup[], pick: (v: string) => void) => void;
}) {
  let el!: HTMLDivElement;
  let caret: Range | null = null;
  // What the chips were drawn for: redraw when the text changed from outside or a chip's
  // availability changed, never while plain typing (that would move the caret).
  let drawn = { text: "\0", sig: "" };
  const sig = () => varsIn(props.value).map((v) => `${v}:${typeAt(props.wf, props.node, v) ?? "!"}`).join("|");

  createEffect(() => {
    const text = props.value, s = sig();
    if (text === drawn.text && s === drawn.sig) return;
    if (text !== fromChips(el) || s !== drawn.sig) el.innerHTML = chipsHtml(props.wf, props.node, text);
    drawn = { text, sig: s };
  });

  const track = () => {
    const s = viewOf(el).getSelection();
    if (s?.rangeCount && el.contains(s.anchorNode)) caret = s.getRangeAt(0).cloneRange();
  };
  onCleanup(onDocuments("selectionchange", track));

  function insert(v: string) {
    const tpl = document.createElement("template");
    tpl.innerHTML = chipHtml(props.wf, props.node, v) + "​";
    const after = tpl.content.lastChild!;
    if (caret && el.contains(caret.startContainer)) {
      caret.deleteContents();
      caret.insertNode(tpl.content);
    } else el.append(tpl.content);
    el.focus();
    const r = el.ownerDocument.createRange();
    r.setStartAfter(after);
    r.collapse(true);
    const picked = viewOf(el).getSelection();
    picked?.removeAllRanges();
    picked?.addRange(r);
    const text = fromChips(el);
    props.onChange(text);
    drawn = { text, sig: varsIn(text).map((x) => `${x}:${typeAt(props.wf, props.node, x) ?? "!"}`).join("|") };
  }

  return (
    <Section label={props.label} action={
      <button class="wf-addvar" onClick={(e) => props.onMenu(e.currentTarget, variablesFor(props.wf, props.node), insert)}>
        <Icon name="plus" size={12} />Variable
      </button>
    }>
      <div ref={el} class={`wf-ce${props.tall ? " wf-tall" : ""}`} contentEditable="plaintext-only" spellcheck={false}
        aria-label={props.label} onInput={() => { const t = fromChips(el); drawn.text = t; props.onChange(t); }} />
    </Section>
  );
}

function Overview(props: { wf: Workflow; problems: { node: string; message: string }[]; onPick: (id: string) => void; onTrigger: (t: Trigger) => void }) {
  return (
    <>
      <div class="wf-ihead"><Icon name="workflow" /><b>{props.wf.name}</b></div>
      <Section label="Starts from">
        <Pick label="Starts from" value={props.wf.trigger} onChange={(v) => props.onTrigger(v as Trigger)}
          options={Object.entries(TRIGGER_NAME) as [string, string][]} />
        <Show when={props.wf.trigger === "issue"} fallback={<p class="wf-dim wf-p">Run it with Run in the header. It starts with no variables.</p>}>
          <div class="wf-row wf-p"><span class="wf-chip in"><Icon name="circle-dot" size={11} />issue</span><span class="wf-dim">id, title, body, url</span></div>
          <p class="wf-dim wf-p">Run it with Run on issue in the header, or Run workflow on an issue in the Issues window.</p>
        </Show>
      </Section>
      <Section label={props.problems.length ? "Problems" : "Ready"}>
        <Show when={props.problems.length} fallback={<p class="wf-dim wf-p">Nothing stops this workflow from running.</p>}>
          <ul class="wf-plist">
            <For each={props.problems}>
              {(p) => <li><button onClick={() => p.node && props.onPick(p.node)}><b>{p.node || "?"}</b> {p.message}</button></li>}
            </For>
          </ul>
        </Show>
      </Section>
      <p class="wf-dim wf-p">Select a node to edit it. Delete removes the selected node.</p>
    </>
  );
}

function Inspector(props: {
  project: Project; template: boolean; wf: Workflow; node: WorkflowNode; problems: { message: string }[];
  onPatch: (fn: (n: WorkflowNode) => WorkflowNode) => void;
  onRename: (to: string) => void;
  onRemove: () => void;
  onWires: (wf: Workflow) => void;
  onMenu: (btn: HTMLElement, groups: VarGroup[], pick: (v: string) => void) => void;
}) {
  const n = () => props.node;
  const id = () => props.node.id;
  const ups = createMemo(() => ancestors(props.wf, id()));
  const vars = createMemo(() => variablesFor(props.wf, id()).flatMap((g) => g.vars.map((f) => ({ v: `${g.source}.${f.name}`, type: f.type }))));
  const set = <K extends string>(key: K, value: unknown) => props.onPatch((x) => ({ ...x, [key]: value }) as WorkflowNode);
  // `value` is a getter so the field reads it itself: read here, every keystroke would rebuild the
  // field (losing the caret), or never update it at all inside an untracked <Show> child.
  const field = (label: string, key: string, value: () => string, tall = false) => (
    <ChipField wf={props.wf} node={id()} value={value()} label={label} tall={tall} onChange={(v) => set(key, v)} onMenu={props.onMenu} />
  );

  return (
    <>
      <div class="wf-ihead">
        <span class={`wf-kind ${KIND_CLASS[n().kind]}`}><Icon name={KIND_ICON[n().kind]} size={12} />{KIND_NAME[n().kind]}</span>
        <input class="wf-iname" value={id()} aria-label="Node name" spellcheck={false}
          onChange={(e) => { props.onRename(e.currentTarget.value); e.currentTarget.value = props.node.id; }} />
        <button class="wf-ibtn" onClick={() => props.onRemove()} title="Remove this node (Delete)"><Icon name="trash-2" /></button>
      </div>

      <Show when={n().kind === "agent" && (n() as Extract<WorkflowNode, { kind: "agent" }>)}>
        {(a) => {
          const agents = (): [string, string][] => {
            const list = terminalAgents().map((x): [string, string] => [x.id, x.name]);
            return list.some(([v]) => v === a().agent) ? list : [[a().agent, a().agent ? `${a().agent} (not in Commands)` : "Pick an agent…"], ...list];
          };
          return (
            <>
              <Section label="Agent">
                <div class="wf-row">
                  <Pick class="wf-grow" label="Agent" value={a().agent} options={agents()} onChange={(v) => set("agent", v)} />
                  <Pick class="wf-grow" label="Window" value={a().window} onChange={(v) => set("window", v)}
                    options={[["new", "New window"], ...ups().filter((u) => u.kind === "agent").map((u): [string, string] => [`continue:${u.id}`, `Continue in ${u.id}`]),
                      ...(a().window.startsWith("continue:") && !ups().some((u) => `continue:${u.id}` === a().window) ? [[a().window, `${a().window.slice(9)} (not earlier)`] as [string, string]] : [])]} />
                </div>
              </Section>
              {field("Prompt", "prompt", () => a().prompt, true)}
              <Section label="Returns">
                <div class="wf-row"><span class="wf-chip ai"><Icon name="lock" size={11} />status</span><span class="wf-dim">done or blocked, always</span></div>
                <For each={a().returns}>
                  {(r, i) => (
                    <div class="wf-row">
                      <Pick class="wf-grow" label="Field" value={r.name}
                        options={[...(r.name in RETURN_FIELDS ? [] : [[r.name, r.name] as [string, string]]), ...Object.keys(RETURN_FIELDS).map((f): [string, string] => [f, f])]}
                        onChange={(v) => set("returns", a().returns.map((x, j) => (j === i() ? { name: v, type: RETURN_FIELDS[v] ?? x.type } : x)))} />
                      <Pick label="Type" value={r.type} options={TYPES.map((t): [string, string] => [t, t])}
                        onChange={(v) => set("returns", a().returns.map((x, j) => (j === i() ? { ...x, type: v as FieldType } : x)))} />
                      <button class="wf-ibtn" title="Remove" onClick={() => set("returns", a().returns.filter((_, j) => j !== i()))}><Icon name="x" /></button>
                    </div>
                  )}
                </For>
                <Show when={Object.keys(RETURN_FIELDS).some((f) => !a().returns.some((r) => r.name === f))}>
                  <button class="wf-addrow" onClick={() => {
                    const f = Object.keys(RETURN_FIELDS).find((x) => !a().returns.some((r) => r.name === x))!;
                    set("returns", [...a().returns, { name: f, type: RETURN_FIELDS[f] }]);
                  }}><Icon name="plus" size={12} />Add field</button>
                </Show>
              </Section>
            </>
          );
        }}
      </Show>

      <Show when={n().kind === "shell" && (n() as Extract<WorkflowNode, { kind: "shell" }>)}>
        {(s) => field("Command", "run", () => s().run)}
      </Show>

      <Show when={n().kind === "worktree" && (n() as Extract<WorkflowNode, { kind: "worktree" }>)}>
        {(t) => (
          <>
            {field("Branch", "branch", () => t().branch)}
            <p class="wf-dim wf-p">Makes a worktree of {repoOf(props.project).name} on this branch, made into a branch name with the repo's prefix, and runs its setup script. Every node after this one runs there: its shells, agents and windows.</p>
          </>
        )}
      </Show>
      <Show when={n().kind !== "worktree" && worktreeOf(props.wf, id())}>
        {(wt) => <p class="wf-dim wf-p wf-row"><Icon name="git-branch" size={12} />Runs in the worktree {wt()} makes.</p>}
      </Show>

      <Show when={n().kind === "you" && (n() as Extract<WorkflowNode, { kind: "you" }>)}>
        {(y) => {
          const paths = () => vars().filter((x) => x.type === "path" || x.type === "url");
          const lists = () => vars().filter((x) => x.type === "list");
          const win = () => y().open?.window ?? "";
          const target = () => (y().open ? openedBy(y().open!) : "");
          // What listens on the project's host, asked when a browser is picked; same as a new browser tab.
          const [ports, { refetch: refetchPorts }] = createResource(
            () => win() === "browser" && !props.template && props.project.host,
            async (host) => parseListening(await invoke<string>("remote_listening", { host })).filter((l) => l.http),
          );
          return (
            <>
              {field("Ask", "ask", () => y().ask)}
              <Section label="Open for you">
                <Pick label="Open" value={win()}
                  options={[["", "Nothing"], ...Object.entries(WINDOWS).map(([k, l]): [string, string] => [k, l])]}
                  onChange={(v) => set("open",
                    !v ? null
                    : v === "git" ? { window: "git" }
                    : v === "browser" ? { window: "browser", url: target() || (paths()[0] ? `{{${paths()[0].v}}}` : "") }
                    : { window: "editor", file: paths()[0] ? `{{${paths()[0].v}}}` : "" })} />
                <Show when={win() === "browser"}>
                  <div class="wf-row">
                    <GroupPick class="wf-grow" label="Page" value={target()} onChange={(v) => set("open", { window: "browser", url: v })}
                      empty={target() ? undefined : "Pick a page…"}
                      groups={[
                        ["From earlier nodes", paths().map((p): [string, string] => [`{{${p.v}}}`, p.v])],
                        ...(props.template ? [] : [
                          ["Favourites", props.project.favs.map((f): [string, string] => [f.url, f.name || f.url])],
                          [ports.loading ? "Listening now (looking…)" : "Listening now", (ports() ?? []).map((l): [string, string] => [`http://localhost:${l.port}/`, `localhost:${l.port} · ${l.name}`])],
                        ] as [string, [string, string][]][])]} />
                    <Show when={!props.template}>
                      <button class="wf-ibtn" title="Look again for local servers" onClick={() => void refetchPorts()}><Icon name="refresh-cw" /></button>
                    </Show>
                  </div>
                  <Show when={props.template}>
                    <p class="wf-dim wf-p">A project's copy can also open one of its favourites or a local port.</p>
                  </Show>
                </Show>
                <Show when={win() === "editor"}>
                  <div class="wf-row">
                    <Pick class="wf-grow" label="File" value={target()}
                      options={[...(target() ? [] : [["", paths().length ? "Pick a file…" : "No path before this node"] as [string, string]]),
                        ...paths().filter((p) => p.type === "path").map((p): [string, string] => [`{{${p.v}}}`, p.v])]}
                      onChange={(v) => set("open", { window: "editor", file: v })} />
                  </div>
                </Show>
              </Section>
              <Section label="Choices">
                <Pick label="Choices" value={y().choices ?? ""} onChange={(v) => set("choices", v || null)}
                  options={[["", "Approve or request changes"], ...lists().map((l): [string, string] => [`{{${l.v}}}`, `Pick one of ${l.v}`])]} />
              </Section>
            </>
          );
        }}
      </Show>

      <Show when={opensWindow(n())}>
        <Section label={n().kind === "worktree" ? "Setup opens on" : "Opens on"}>
          <Pick label="Opens on" value={String(n().workspace ?? "")} onChange={(v) => set("workspace", v ? Number(v) : undefined)}
            options={[["", "The active workspace"], ...Array.from({ length: WORKSPACES }, (_, i): [string, string] => [String(i + 1), `Workspace ${i + 1}`])]} />
          <Show when={n().kind === "you" && (n() as Extract<WorkflowNode, { kind: "you" }>).open?.window === "git"}>
            <p class="wf-dim wf-p">A Git window that is already open stays where it is.</p>
          </Show>
        </Section>
      </Show>

      <Section label="Gives later nodes">
        <div class="wf-gives">
          <For each={outputsOf(n())}>
            {(f) => <span class={`wf-chip ${KIND_CLASS[n().kind]}`} title={f.type}><Icon name={KIND_ICON[n().kind]} size={11} />{id()}.<b>{f.name}</b></span>}
          </For>
        </div>
      </Section>

      <Section label="Next">
        <div class="wf-row">
          <Icon name="arrow-down" class="wf-dim" />
          <Pick class="wf-grow" label="Next" value={nextOf(props.wf, id()) ?? ""} onChange={(v) => props.onWires(setNext(props.wf, id(), v || null))}
            options={[["", "End of workflow"], ...props.wf.nodes.filter((x) => x.id !== id() && !ups().some((u) => u.id === x.id)).map((x): [string, string] => [x.id, x.id])]} />
        </div>
      </Section>
      <Section label="On fail">
        <div class="wf-row">
          <Icon name="undo-2" class="wf-dim" />
          <Pick class="wf-grow" label="On fail" value={onFail(props.wf, id())?.to ?? ""}
            onChange={(v) => props.onWires(setOnFail(props.wf, id(), v || null, onFail(props.wf, id())?.max ?? 3))}
            options={[["", "Stop the run"], ...ups().map((u): [string, string] => [u.id, `Back to ${u.id}`])]} />
          <Show when={onFail(props.wf, id())}>
            {(f) => (
              <Pick label="Max times" value={String(f().max)} options={MAXES.map((m): [string, string] => [String(m), `max ${m}`])}
                onChange={(v) => props.onWires(setOnFail(props.wf, id(), f().to, Number(v)))} />
            )}
          </Show>
        </div>
      </Section>

      <Show when={props.problems.length}>
        <Section label="Problems">
          <ul class="wf-plist wf-bad"><For each={props.problems}>{(p) => <li>{p.message}</li>}</For></ul>
        </Section>
      </Show>
    </>
  );
}

/** The issue-to-merge workflow from the design, in a worktree of its own, with this machine's first terminal agent. */
function exampleWorkflow(name: string): Workflow {
  const agent = terminalAgents()[0]?.id ?? "";
  return {
    name,
    trigger: "issue",
    nodes: [
      { id: "worktree", kind: "worktree", branch: "{{input.issue.id}}" },
      { id: "design", kind: "agent", agent, window: "new",
        prompt: "Issue {{input.issue.id}}: {{input.issue.title}}\n{{input.issue.body}}\n\nWrite a design mockup in design/ with variants. No app code yet.",
        returns: [{ name: "path", type: "path" }, { name: "variants", type: "list" }, { name: "summary", type: "text" }] },
      { id: "approve", kind: "you", ask: "Pick a variant for {{input.issue.title}}", open: { window: "browser", url: "{{design.path}}" }, choices: "{{design.variants}}" },
      { id: "build", kind: "agent", agent, window: "continue:design",
        prompt: "Build variant {{approve.choice}} of {{design.path}}.\nReview notes: {{approve.comment}}", returns: [{ name: "summary", type: "text" }] },
      { id: "checks", kind: "shell", run: "bun test" },
      { id: "try", kind: "you", ask: "Try it in the app. Anything wrong?", open: null, choices: null },
      { id: "ship", kind: "you", ask: "Commit, push and open the PR for {{input.issue.id}}.\n{{build.summary}}", open: { window: "git" }, choices: null },
    ],
    edges: [
      { from: "worktree", to: "design" },
      { from: "design", to: "approve" },
      { from: "approve", to: "build" },
      { from: "approve", to: "design", on: "fail", max: 5 },
      { from: "build", to: "checks" },
      { from: "checks", to: "try" },
      { from: "checks", to: "build", on: "fail", max: 3 },
      { from: "try", to: "ship" },
      { from: "try", to: "build", on: "fail", max: 5 },
    ],
  };
}
