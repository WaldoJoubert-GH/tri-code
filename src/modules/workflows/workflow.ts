// Workflows: a graph of nodes joined by arrows. A node runs a shell command, sends a prompt to an
// agent, waits for you, or makes a Worktree that every later node then runs in. Each node gives later
// nodes variables (`{{node.field}}`); an agent's come from the JSON it returns. Arrows are `next` (on
// pass) or `on fail` (back to an earlier node, at most `max` times). A run starts by hand or from an
// issue (the Trigger). Pure: no storage, no running. Chosen from design/workflow-nodes.html.

export type NodeKind = "shell" | "agent" | "you" | "worktree";
/** How a run starts: from an issue (its fields become `input.issue.*`), or by hand with nothing. */
export type Trigger = "issue" | "manual";
export const TRIGGERS: Trigger[] = ["issue", "manual"];
export type FieldType = "text" | "path" | "url" | "list" | "yes/no" | "number";

export interface Field { name: string; type: FieldType }

/** The workspace (1 to WORKSPACES) a node's window opens on; unset is the active one. */
export interface OnWorkspace { workspace?: number }
export const WORKSPACES = 4;

export interface ShellNode extends OnWorkspace { id: string; kind: "shell"; run: string }
export interface AgentNode extends OnWorkspace {
  id: string; kind: "agent";
  /** The Command (`app.agents` id) to start; "" until one is picked. */
  agent: string;
  /** `new`, or `continue:<id>` to keep talking to an earlier agent node's window. */
  window: string;
  prompt: string;
  /** What the agent must hand back besides `status`. */
  returns: Field[];
}
/** What a You Node opens for the user. A browser opens `url`: a path or url variable, or a fixed
 *  address (a project favourite, a local port). An editor opens `file`, a path variable. */
export type OpenTarget = { window: "git" } | { window: "browser"; url: string } | { window: "editor"; file: string };

/** The variable or address a target opens, "" for the Git Window. */
export const openedBy = (o: OpenTarget) => (o.window === "browser" ? o.url : o.window === "editor" ? o.file : "");

function readOpen(raw: unknown): OpenTarget | null {
  const o = raw as Record<string, unknown> | null;
  if (o?.window === "git") return { window: "git" };
  if (o?.window === "browser") return { window: "browser", url: str(o.url ?? o.file) };
  if (o?.window === "editor") return { window: "editor", file: str(o.file) };
  return null;
}
export interface YouNode extends OnWorkspace {
  id: string; kind: "you";
  ask: string;
  open: OpenTarget | null;
  /** null: approve or request changes. `{{node.list}}`: pick one of that list. */
  choices: string | null;
}
/** Makes a Worktree of the run's repo on `branch` (variables allowed, made into a branch name at run
 *  time) with the repo's setup. Every node after it runs there: shells, agents and opened windows. */
export interface WorktreeNode extends OnWorkspace { id: string; kind: "worktree"; branch: string }
export type WorkflowNode = ShellNode | AgentNode | YouNode | WorktreeNode;

export interface Edge { from: string; to: string; on?: "fail"; max?: number }

export interface Workflow {
  name: string;
  /** A project's copy: the template it was made from. Unset for a template or one made blank. */
  template?: string;
  trigger: Trigger;
  nodes: WorkflowNode[];
  edges: Edge[];
}

/** What the inspector's Returns list offers, with each field's type. */
export const RETURN_FIELDS: Record<string, FieldType> = { summary: "text", path: "path", url: "url", variants: "list", files: "list", notes: "text" };

const ISSUE_FIELDS: Field[] = [
  { name: "id", type: "text" }, { name: "title", type: "text" }, { name: "body", type: "text" }, { name: "url", type: "url" },
];

// ── reading ────────────────────────────────────────────────────────

const str = (v: unknown, d = "") => (typeof v === "string" ? v : d);

function readNode(raw: Record<string, unknown>): WorkflowNode | string {
  const id = str(raw.id);
  switch (raw.kind) {
    case "shell": return { id, kind: "shell", run: str(raw.run) };
    case "agent": return {
      id, kind: "agent", agent: str(raw.agent), window: str(raw.window, "new"), prompt: str(raw.prompt),
      returns: Array.isArray(raw.returns) ? raw.returns.filter((f) => typeof f?.name === "string").map((f) => ({ name: f.name, type: f.type ?? "text" })) : [],
    };
    case "you": return { id, kind: "you", ask: str(raw.ask), open: readOpen(raw.open), choices: typeof raw.choices === "string" ? raw.choices : null };
    case "worktree": return { id, kind: "worktree", branch: str(raw.branch) };
    default: return `node ${id}: unknown kind ${String(raw.kind)}`;
  }
}

/** A stored workflow, with what an older or hand-made file leaves out filled in. */
export function parseWorkflow(text: string): { wf: Workflow } | { error: string } {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) { return { error: String(e) }; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Array.isArray((raw as Workflow).nodes)) return { error: "not a workflow" };
  const r = raw as Record<string, unknown>;
  const nodes: WorkflowNode[] = [];
  for (const n of r.nodes as Record<string, unknown>[]) {
    const node = readNode(n ?? {});
    if (typeof node === "string") return { error: node };
    const ws = n?.workspace;
    if (typeof ws === "number" && Number.isInteger(ws) && ws >= 1 && ws <= WORKSPACES) node.workspace = ws;
    nodes.push(node);
  }
  const edges = (Array.isArray(r.edges) ? r.edges : []).filter((e): e is Edge => typeof e?.from === "string" && typeof e?.to === "string");
  // Before triggers, a workflow listed what it started with as `inputs`; an issue there means the issue trigger.
  const trigger: Trigger = TRIGGERS.includes(r.trigger as Trigger) ? (r.trigger as Trigger)
    : (r.inputs as Record<string, unknown> | undefined)?.issue ? "issue" : "manual";
  return { wf: { name: str(r.name), ...(typeof r.template === "string" ? { template: r.template } : {}), trigger, nodes, edges } };
}

// ── variables ──────────────────────────────────────────────────────

/** The nodes that always run before `id`, following next arrows backwards, in node order. */
export function ancestors(wf: Workflow, id: string): WorkflowNode[] {
  const seen = new Set<string>(), stack = [id];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const e of wf.edges) if (!e.on && e.to === cur && !seen.has(e.from)) { seen.add(e.from); stack.push(e.from); }
  }
  seen.delete(id);
  return wf.nodes.filter((n) => seen.has(n.id));
}

/** What a node gives later nodes. */
export function outputsOf(n: WorkflowNode): Field[] {
  if (n.kind === "shell") return [{ name: "output", type: "text" }, { name: "exit", type: "number" }];
  if (n.kind === "you") return [{ name: "choice", type: "text" }, { name: "comment", type: "text" }];
  if (n.kind === "worktree") return [{ name: "path", type: "path" }, { name: "branch", type: "text" }];
  return [{ name: "status", type: "text" }, ...n.returns];
}

/** The Worktree node `id` runs in, if an earlier one made one; null runs where the run started. */
export const worktreeOf = (wf: Workflow, id: string): string | null =>
  ancestors(wf, id).filter((n) => n.kind === "worktree").at(-1)?.id ?? null;

/** Where a run starts: the first node nothing leads to along a next arrow. */
export const firstNode = (wf: Workflow): string | null =>
  wf.nodes.find((n) => !wf.edges.some((e) => !e.on && e.to === n.id))?.id ?? null;

export interface VarGroup { source: string; label: string; kind: NodeKind | "input"; vars: Field[] }

/** Every variable `id` can use, grouped by where it comes from: the run's inputs, then earlier nodes. */
export function variablesFor(wf: Workflow, id: string): VarGroup[] {
  return [
    ...(wf.trigger === "issue" ? [{ source: "input.issue", label: "issue", kind: "input" as const, vars: ISSUE_FIELDS }] : []),
    ...ancestors(wf, id).map((n) => ({ source: n.id, label: n.id, kind: n.kind, vars: outputsOf(n) })),
  ];
}

/** A variable's type where `id` uses it, or null when it isn't available there. */
export function typeAt(wf: Workflow, id: string, v: string): FieldType | null {
  const dot = v.lastIndexOf(".");
  const g = variablesFor(wf, id).find((g) => g.source === v.slice(0, dot));
  return g?.vars.find((f) => f.name === v.slice(dot + 1))?.type ?? null;
}

const VAR = /\{\{\s*([^}]*?)\s*\}\}/g;
export const varsIn = (text: string) => [...text.matchAll(VAR)].map((m) => m[1]);

/** Every text a node fills variables into. */
export function textsOf(n: WorkflowNode): string[] {
  if (n.kind === "shell") return [n.run];
  if (n.kind === "agent") return [n.prompt];
  if (n.kind === "worktree") return [n.branch];
  return [n.ask, n.open ? openedBy(n.open) : "", n.choices ?? ""];
}

// ── problems ───────────────────────────────────────────────────────

export interface Problem { node: string; message: string }

/** What's wrong with a workflow; a run won't start while there is anything. */
export function problems(wf: Workflow): Problem[] {
  const out: Problem[] = [];
  const ids = new Set<string>();
  for (const n of wf.nodes) {
    if (!n.id.trim()) out.push({ node: n.id, message: "a node has no name" });
    else if (ids.has(n.id)) out.push({ node: n.id, message: `two nodes are called ${n.id}` });
    ids.add(n.id);

    for (const v of textsOf(n).flatMap(varsIn)) if (!typeAt(wf, n.id, v)) out.push({ node: n.id, message: `${v} isn't available here` });

    if (n.kind === "you") {
      const target = n.open ? openedBy(n.open).trim() : "";
      const file = varsIn(target)[0];
      const ft = file && typeAt(wf, n.id, file);
      if (ft && ft !== "path" && ft !== "url") out.push({ node: n.id, message: `open needs a path or url, ${file} is ${ft}` });
      if (n.open && n.open.window !== "git" && !target) out.push({ node: n.id, message: `pick what the ${n.open.window} opens` });
      if (n.open?.window === "browser" && target && !file && !/^(https?|file):\/\//i.test(target)) out.push({ node: n.id, message: `${target} isn't an address` });
      const list = n.choices ? varsIn(n.choices)[0] : undefined;
      const lt = list && typeAt(wf, n.id, list);
      if (lt && lt !== "list") out.push({ node: n.id, message: `choices need a list, ${list} is ${lt}` });
    }
    if (n.kind === "worktree") {
      if (!n.branch.trim()) out.push({ node: n.id, message: "name the branch" });
      const outer = worktreeOf(wf, n.id);
      if (outer) out.push({ node: n.id, message: `already runs in ${outer}'s worktree; a run makes one worktree` });
    }
    if (n.kind === "agent" && !n.agent) out.push({ node: n.id, message: "pick an agent" });
    if (n.kind === "agent" && n.window.startsWith("continue:")) {
      const other = n.window.slice("continue:".length);
      if (!ancestors(wf, n.id).some((a) => a.id === other && a.kind === "agent")) out.push({ node: n.id, message: `can't continue ${other}, it isn't an earlier agent` });
    }
  }

  const nexts = new Set<string>();
  for (const e of wf.edges) {
    const missing = [e.from, e.to].find((x) => !ids.has(x));
    if (missing) { out.push({ node: e.from, message: `arrow to ${missing}, which doesn't exist` }); continue; }
    if (e.on === "fail") {
      if (!ancestors(wf, e.from).some((a) => a.id === e.to)) out.push({ node: e.from, message: "on fail can only go back to an earlier node" });
    } else if (nexts.has(e.from)) out.push({ node: e.from, message: "more than one next node" });
    else nexts.add(e.from);
  }
  return out;
}

/** Whether a node opens a window of its own, so its workspace can be picked. */
export const opensWindow = (n: WorkflowNode): boolean =>
  n.kind === "agent" ? !n.window.startsWith("continue:") : n.kind === "you" ? !!n.open : true;

// ── edits (the inspector's) ────────────────────────────────────────

export const nextOf = (wf: Workflow, id: string) => wf.edges.find((e) => e.from === id && !e.on)?.to ?? null;
export function onFail(wf: Workflow, id: string): { to: string; max: number } | null {
  const e = wf.edges.find((e) => e.from === id && e.on === "fail");
  return e ? { to: e.to, max: e.max ?? 1 } : null;
}

export function setNext(wf: Workflow, id: string, to: string | null): Workflow {
  const edges = wf.edges.filter((e) => !(e.from === id && !e.on));
  return { ...wf, edges: to ? [...edges, { from: id, to }] : edges };
}

export function setOnFail(wf: Workflow, id: string, to: string | null, max = 3): Workflow {
  const edges = wf.edges.filter((e) => !(e.from === id && e.on === "fail"));
  return { ...wf, edges: to ? [...edges, { from: id, to, on: "fail", max }] : edges };
}

/** Renames a node everywhere it is named. A name that's empty or taken leaves `wf` as it is. */
export function renameNode(wf: Workflow, from: string, to: string): Workflow {
  if (!to.trim() || wf.nodes.some((n) => n.id === to)) return wf;
  const re = new RegExp(`\\{\\{\\s*${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.([^}]*?)\\s*\\}\\}`, "g");
  const sub = (s: string) => s.replace(re, `{{${to}.$1}}`);
  const nodes = wf.nodes.map((n): WorkflowNode => {
    const id = n.id === from ? to : n.id;
    if (n.kind === "shell") return { ...n, id, run: sub(n.run) };
    if (n.kind === "agent") return { ...n, id, prompt: sub(n.prompt), window: n.window === `continue:${from}` ? `continue:${to}` : n.window };
    if (n.kind === "worktree") return { ...n, id, branch: sub(n.branch) };
    const open: OpenTarget | null = !n.open || n.open.window === "git" ? n.open
      : n.open.window === "browser" ? { window: "browser", url: sub(n.open.url) } : { window: "editor", file: sub(n.open.file) };
    return { ...n, id, ask: sub(n.ask), choices: n.choices && sub(n.choices), open };
  });
  const edges = wf.edges.map((e) => ({ ...e, from: e.from === from ? to : e.from, to: e.to === from ? to : e.to }));
  return { ...wf, nodes, edges };
}

/** Removes a node and its arrows. Variables that named it are left, so they show as problems. */
export function removeNode(wf: Workflow, id: string): Workflow {
  return { ...wf, nodes: wf.nodes.filter((n) => n.id !== id), edges: wf.edges.filter((e) => e.from !== id && e.to !== id) };
}

const EMPTY: { [K in NodeKind]: Omit<Extract<WorkflowNode, { kind: K }>, "id"> } = {
  shell: { kind: "shell", run: "" },
  agent: { kind: "agent", agent: "", window: "new", prompt: "", returns: [] },
  you: { kind: "you", ask: "", open: null, choices: null },
  worktree: { kind: "worktree", branch: "" },
};

/** Adds an empty node named after its kind (`shell`, `shell-2`, …), not joined to anything yet. */
export function addNode(wf: Workflow, kind: NodeKind): { wf: Workflow; id: string } {
  let id: string = kind;
  for (let i = 2; wf.nodes.some((n) => n.id === id); i++) id = `${kind}-${i}`;
  return { wf: { ...wf, nodes: [...wf.nodes, { id, ...EMPTY[kind] } as WorkflowNode] }, id };
}

// ── running ────────────────────────────────────────────────────────

/** `text` with each variable's value in; a list goes one item per line, a missing value is empty. */
export function fill(text: string, values: Record<string, unknown>): string {
  return text.replace(VAR, (_, v: string) => {
    const x = values[v];
    if (x == null) return "";
    if (Array.isArray(x)) return x.map(String).join("\n");
    return typeof x === "object" ? JSON.stringify(x) : String(x);
  });
}

/** Where a run goes after a node: its next node, or back along its fail arrow while that has turns
 *  left, else the end. `fails` counts each fail arrow's turns so far, by `from>to`. */
export type Step = { to: string; fails: Record<string, number> } | { end: "done" | "failed"; why: string; fails: Record<string, number> };
export function after(wf: Workflow, id: string, passed: boolean, fails: Record<string, number>): Step {
  if (passed) {
    const to = nextOf(wf, id);
    return to ? { to, fails } : { end: "done", why: "finished", fails };
  }
  const back = onFail(wf, id);
  if (!back) return { end: "failed", why: `${id} failed`, fails };
  const key = `${id}>${back.to}`;
  const n = fails[key] ?? 0;
  if (n >= back.max) return { end: "failed", why: `${id} failed ${back.max + 1} times`, fails };
  return { to: back.to, fails: { ...fails, [key]: n + 1 } };
}

/** What an agent node is told, after its prompt: hand back `status` and its fields. */
export function agentAsk(n: AgentNode, prompt: string): string {
  // Not valid JSON on purpose: the agent's screen echoes this, and lastJson must not take it for the result.
  const example = `{${['"status": <"done" or "blocked">', ...n.returns.map((f) => `"${f.name}": <${f.type}>`)].join(", ")}}`;
  const fields = n.returns.map((f) => `${f.name} (${f.type === "list" ? "a list of strings" : f.type})`).join(", ");
  return [
    prompt.trim(),
    "",
    `When you are finished, call the tri-code tool workflow_return with ${example}${fields ? `, where ${fields}` : ""}.`,
    `If you can't finish, call it with "status": "blocked" and "notes" saying why. Without that tool, end your reply with the same JSON in a \`\`\`json block.`,
  ].join("\n");
}

/** A value that only stands in for one, as in an example. */
const isPlaceholder = (v: unknown): boolean => (Array.isArray(v) ? v.some(isPlaceholder) : typeof v === "string" && /^(…|\.\.\.)$/.test(v.trim()));

/** The JSON an agent handed back in its reply: the last ```json block (or bare object) with a
 *  `status`, read off a terminal screen where a TUI may have boxed and wrapped it. */
export function lastJson(screen: string): Record<string, unknown> | null {
  const text = screen.split("\n").map((l) => l.replace(/^[\s│┃|>●⎿]+/, "").replace(/[\s│┃|]+$/, "")).join("\n");
  const blocks = [...text.matchAll(/```json\s*\n([\s\S]*?)```/g)].map((m) => m[1]);
  const bare = [...text.matchAll(/\{[^{}]*"status"[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g)].map((m) => m[0]);
  for (const b of [...blocks, ...bare].reverse()) {
    for (const s of [b, b.replace(/\n/g, "")]) {
      try {
        const v = JSON.parse(s);
        if (v && typeof v === "object" && !Array.isArray(v) && typeof v.status === "string" && !Object.values(v).some(isPlaceholder)) return v;
      } catch { /* the next try */ }
    }
  }
  return null;
}

/** The OSC a shell node's command prints when it ends, so its exit code reaches tri-code even where
 *  tmux or shpool keep the program's own exit code to themselves. */
export const EXIT_OSC = 7502;

/** One command line that runs a shell node's `script`, then reports its exit code (EXIT_OSC) and
 *  leaves a shell in the window to look around in. Windows: PowerShell, encoded like a setup's. */
export function shellCommand(script: string, windows: boolean, encode: (s: string) => string): string {
  if (windows) {
    const ps = `${script}\n$c = if ($?) { 0 } elseif ($LASTEXITCODE) { $LASTEXITCODE } else { 1 }\nWrite-Host -NoNewline "$([char]27)]${EXIT_OSC};exit=$c$([char]7)"\nexit $c`;
    return `powershell -NoLogo -EncodedCommand ${encode(ps)}`;
  }
  return `{ ${script}\n}; c=$?; printf '\\033]${EXIT_OSC};exit=%s\\007' "$c"; exec "\${SHELL:-/bin/sh}" -l`;
}
