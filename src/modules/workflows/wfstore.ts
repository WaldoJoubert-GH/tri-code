// Where Workflows are kept, beside state.json (workflows.rs): templates in `workflows/`, and each
// project's own copies in `workflows/projects/<repo-id>/`. A project adapts a template by copying
// it; later changes to the template don't reach the copy. A Worktree uses its repo's copies.

import { invoke } from "@tauri-apps/api/core";
import { type Project, addTab, focusTab, repoOf } from "../../shared/state/state";
import { type Workflow, parseWorkflow } from "./workflow";

/** Whose workflows: the templates (null), or a project's by its repo's id. */
export type Scope = string | null;

/** The scope of a project's own workflows, shared with its Worktrees. */
export const scopeOf = (p: Project): string => repoOf(p).id;

/** The project's Workflow window, made if it has none. */
export function openWorkflowPanel(project: Project): string {
  const id = project.tabs.find((t) => t.kind === "workflow")?.id ?? addTab(project.id, "workflow");
  focusTab(project.id, id);
  return id;
}

/** Every workflow's name in a scope, A to Z. */
export const listWorkflows = (scope: Scope) => invoke<string[]>("workflows_list", { project: scope });

/** A stored workflow, null when there is none by that name; throws when the file can't be used. */
export async function loadWorkflow(scope: Scope, name: string): Promise<Workflow | null> {
  const text = await invoke<string | null>("workflow_load", { project: scope, name });
  if (text == null) return null;
  const r = parseWorkflow(text);
  if ("error" in r) throw new Error(`workflow ${name}: ${r.error}`);
  return { ...r.wf, name };
}

/** Saves under the workflow's own name, which must be letters, digits, `-` and `_`. */
export const saveWorkflow = (scope: Scope, wf: Workflow) =>
  invoke<void>("workflow_save", { project: scope, name: wf.name, json: JSON.stringify(wf, null, 2) });

export const deleteWorkflow = (scope: Scope, name: string) => invoke<void>("workflow_delete", { project: scope, name });

/** Copies a template into a project under a free name; resolves to that name. */
export async function useTemplate(template: string, scope: string): Promise<string> {
  const wf = await loadWorkflow(null, template);
  if (!wf) throw new Error(`no template called ${template}`);
  const taken = new Set(await listWorkflows(scope));
  let name = template;
  for (let i = 2; taken.has(name); i++) name = `${template}-${i}`;
  await saveWorkflow(scope, { ...wf, name, template });
  return name;
}

/** Saves a project's workflow as a new template under a free name; resolves to that name. */
export async function saveAsTemplate(wf: Workflow): Promise<string> {
  const taken = new Set(await listWorkflows(null));
  let name = wf.name;
  for (let i = 2; taken.has(name); i++) name = `${wf.name}-${i}`;
  const { template: _, ...rest } = wf;
  await saveWorkflow(null, { ...rest, name });
  return name;
}
