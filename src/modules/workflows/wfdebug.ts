// Workflow debug: what each Try of a Node was given, what came of it and what to fix, the report of a
// Run, the values a Node is tested with, and which programs Check setup looks for. Pure, for bun test.
// Chosen from design/workflow-debug.html (variant A).

import {
  type FieldType, type NodeKind, type Workflow, type WorkflowNode, agentAsk, ancestors, fill, openedBy, textsOf, typeAt, varsIn,
} from "./workflow";

/** One go of one Node in a Run. A Node that runs again gets another Try; the earlier one is kept. */
export interface Try {
  id: string;
  node: string;
  kind: NodeKind;
  /** 1 for the node's first try in this run, 2 for the next, … */
  n: number;
  started: number;
  ended?: number;
  /** Unset while it runs. */
  ok?: boolean;
  note: string;
  /** The folder it ran in. */
  dir: string;
  /** Its text with the variables filled in. */
  given: string;
  output: string;
  values: Record<string, unknown>;
  /** Where an agent's result came from. */
  source?: string;
  hints: string[];
  /** The window it ran in, and that window's project. */
  tab?: string;
  project: string;
}

const isEmpty = (v: unknown) => v == null || v === "" || (Array.isArray(v) && !v.length);

/** What a node is told or runs, with its variables filled in. */
export function givenText(n: WorkflowNode, values: Record<string, unknown>): string {
  switch (n.kind) {
    case "shell": return fill(n.run, values);
    case "agent": return agentAsk(n, fill(n.prompt, values));
    case "worktree": return fill(n.branch, values);
    case "you": {
      const target = n.open ? fill(openedBy(n.open), values) : "";
      return [
        fill(n.ask, values),
        n.open ? `Opens: ${n.open.window}${target ? ` ${target}` : ""}` : "",
        n.choices ? `Choices:\n${fill(n.choices, values)}` : "",
      ].filter(Boolean).join("\n");
    }
  }
}

/** The variables a node uses that have nothing in them. */
export const emptyVars = (n: WorkflowNode, values: Record<string, unknown>): string[] =>
  [...new Set(textsOf(n).flatMap(varsIn))].filter((v) => isEmpty(values[v]));

const NOT_FOUND = [
  /The term '([^']+)' is not recognized/i,
  /'([^']+)' is not recognized as an internal or external command/i,
  /command not found: ([\w.+-]+)/i,
  /(?:^|\s)([\w.+-]+): (?:command )?not found/im,
];

/** The program some output says isn't there, or null. */
export function notFound(output: string): string | null {
  // A terminal wraps its lines, so a message can be split anywhere.
  for (const text of [output, output.replace(/\s*\n\s*/g, " ")]) {
    for (const re of NOT_FOUND) {
      const m = re.exec(text);
      if (m) return m[1];
    }
  }
  return null;
}

const FITS: Record<FieldType, (v: unknown) => boolean> = {
  text: () => true, path: (v) => typeof v === "string", url: (v) => typeof v === "string",
  list: Array.isArray, "yes/no": (v) => typeof v === "boolean", number: (v) => typeof v === "number",
};

/** What to fix, from how a try ended. `before` is the same node's try before it, if any. */
export function hintsFor(n: WorkflowNode, t: Pick<Try, "ok" | "output" | "values" | "note">, empty: string[], before?: Pick<Try, "ok" | "output" | "note">): string[] {
  const out = empty.map((v) => `${v} was empty when this node started.`);
  const gone = !t.ok && n.kind !== "agent" && n.kind !== "you" ? notFound(t.output) : null;
  if (gone) out.push(`${gone} was not found. Install it or add it to PATH, then retry from here.`);
  if (gone && before && !before.ok && notFound(before.output) === gone) out.push("The last try failed the same way.");
  if (n.kind === "agent" && t.ok) {
    for (const f of n.returns) {
      const v = t.values[f.name];
      if (isEmpty(v)) out.push(`${f.name} was asked for but not returned. Later nodes get an empty value.`);
      else if (FITS[f.type]?.(v) === false) out.push(`${f.name} should be ${f.type}, but the agent returned something else.`);
    }
  }
  return out;
}

// ── retry and test ─────────────────────────────────────────────────

/** Why a run can't carry on from `id`, or null when it can: every node before it must have passed. */
export function retryBlocked(wf: Workflow, id: string, passed: (node: string) => boolean): string | null {
  if (!wf.nodes.some((n) => n.id === id)) return `there is no node ${id} in the workflow now`;
  const missing = ancestors(wf, id).find((n) => !passed(n.id));
  return missing ? `${missing.id} comes before ${id} and hasn't passed: retry from ${missing.id}` : null;
}

/** The values a run keeps when it carries on from `id`: its inputs, and those of the nodes before it. */
export function keptValues(wf: Workflow, id: string, values: Record<string, unknown>): Record<string, unknown> {
  const keep = new Set(ancestors(wf, id).map((n) => n.id));
  return Object.fromEntries(Object.entries(values).filter(([k]) => k.startsWith("input.") || keep.has(k.slice(0, k.lastIndexOf(".")))));
}

export interface TestInput { name: string; type: FieldType; text: string }

/** What testing a node asks for: each variable it uses, filled from an earlier run where there is one. */
export function testInputs(wf: Workflow, n: WorkflowNode, values: Record<string, unknown>): TestInput[] {
  return [...new Set(textsOf(n).flatMap(varsIn))].map((name) => ({
    name, type: typeAt(wf, n.id, name) ?? "text", text: fill(`{{${name}}}`, values),
  }));
}

/** A typed test value as its type: a list is one item per line. */
export function readInput(i: TestInput): unknown {
  if (i.type === "list") return i.text.split("\n").map((l) => l.trim()).filter(Boolean);
  if (i.type === "yes/no") return /^(y|yes|true|1)$/i.test(i.text.trim());
  if (i.type === "number") return i.text.trim() && !Number.isNaN(Number(i.text)) ? Number(i.text) : null;
  return i.text;
}

/** The workflow with only `n` in it, as testing a node runs it: an agent gets a window of its own. */
export const onlyNode = (wf: Workflow, n: WorkflowNode): Workflow =>
  ({ ...wf, nodes: [n.kind === "agent" ? { ...n, window: "new" } : n], edges: [] });

// ── the report ─────────────────────────────────────────────────────

const SECRETS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[hidden]"],
  [/\b(?:gh[pousr]_\w{16,}|github_pat_\w{16,}|sk-[\w-]{16,}|xox[abprs]-[\w-]{10,}|AKIA[A-Z0-9]{16}|glpat-[\w-]{16,})/g, "[hidden]"],
  [/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+/g, "[hidden]"],
  [/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi, "$1 [hidden]"],
  [/(:\/\/[^\s:/@]+:)[^\s@/]+@/g, "$1[hidden]@"],
  [/((?:[\w-]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key))["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1[hidden]"],
];

/** `text` with what looks like a password, key or token hidden. It can't know every kind. */
export const redact = (text: string) => SECRETS.reduce((s, [re, to]) => s.replace(re, to), text);

export function took(t: Pick<Try, "started" | "ended">): string {
  if (t.ended == null) return "";
  const s = Math.round((t.ended - t.started) / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

const block = (label: string, text: string) => (text.trim() ? [`${label}:`, ...text.trimEnd().split("\n").map((l) => `    ${l}`)] : []);

/** A run as text to paste to an agent or a person, with secrets hidden. */
export function report(run: { workflow: string; status: string; why?: string; tries: Try[] }): string {
  const lines = [`Workflow ${run.workflow}: ${run.status}${run.why ? ` (${run.why})` : ""}`];
  for (const t of run.tries) {
    lines.push("", `## ${t.node}, try ${t.n}: ${t.ok == null ? "running" : t.ok ? "passed" : "failed"}${t.note ? ` (${t.note})` : ""}${took(t) ? `, ${took(t)}` : ""}`);
    lines.push(`Kind: ${t.kind}`, `Ran in: ${t.dir}`);
    if (t.source) lines.push(`Result came from: ${t.source}`);
    for (const h of t.hints) lines.push(`To fix: ${h}`);
    lines.push(...block("Given", t.given), ...block("Output", t.output));
    if (Object.keys(gaveBack(t)).length) lines.push(...block("Gave back", JSON.stringify(gaveBack(t), null, 2)));
  }
  return redact(lines.join("\n"));
}

// ── check setup ────────────────────────────────────────────────────

const LEADS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "time", "exec", "{", "("]);
const SKIPS = new Set(["for", "foreach", "case", "select", "function", "fi", "done", "esac", "}", ")", "in", "try", "catch", "finally", "switch", "param", "return", "exit", "elseif"]);

/** The programs a script starts, as far as can be told without running it: the first word of each
 *  command. A path, a variable or anything unusual is left out, since a wrong alarm is worse. */
export function programsIn(script: string): string[] {
  const made = new Set([...script.matchAll(/(?:^|[\s;])(?:function\s+)?([\w-]+)\s*\(\)|(?:^|[\s;])function\s+([\w-]+)/g)].map((m) => m[1] ?? m[2]));
  // Quoted text can hold separators and isn't commands. Text after a heredoc or here-string isn't either.
  const plain = script.split(/<<|@['"]/)[0]
    .replace(/\{\{[^}]*\}\}/g, "$VAR")
    .replace(/\\\r?\n|`\r?\n/g, " ")
    .replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, "$Q")
    .replace(/(^|\s)#.*$/gm, "$1")
    .replace(/\d*>&\d*|&>/g, " ");
  const out = new Set<string>();
  for (const part of plain.split(/\r?\n|&&|\|\||[;|&]/)) {
    const words = part.trim().replace(/^[({]+\s*/, "").split(/\s+/);
    while (words.length && (LEADS.has(words[0]) || /^[A-Za-z_]\w*=/.test(words[0]))) words.shift();
    const w = words[0] ?? "";
    if (/^[A-Za-z0-9][\w.+-]*$/.test(w) && !SKIPS.has(w) && !made.has(w)) out.add(w);
  }
  return [...out];
}

export interface Check { level: "ok" | "warn" | "bad"; node?: string; what: string; message: string; fix?: "agents" }

/** What each node needs to be on the host: a shell node's programs, and its agent's. */
export function programsNeeded(wf: Workflow, commandOf: (agent: string) => string | undefined): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const need = (program: string, node: string) => out.set(program, [...(out.get(program) ?? []), node]);
  for (const n of wf.nodes) {
    if (n.kind === "shell") for (const p of programsIn(n.run)) need(p, n.id);
    if (n.kind === "agent") for (const p of programsIn(commandOf(n.agent) ?? "").slice(0, 1)) need(p, n.id);
  }
  return out;
}

/** The fields a try gave, for showing: a shell's output has a place of its own. */
export const gaveBack = (t: Try): Record<string, unknown> =>
  (t.kind === "shell" ? (t.values.exit == null ? {} : { exit: t.values.exit }) : t.values);
