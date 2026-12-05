// Check setup: looks for what would stop a Workflow's Run before it starts. Changes nothing and starts
// none of the programs it looks for.

import { invoke } from "@tauri-apps/api/core";
import { type Project, app, isRemote, repoOf } from "../../shared/state/state";
import { refreshSetup, setupStatus } from "../agents";
import { type Workflow, problems } from "./workflow";
import { type Check, programsIn, programsNeeded } from "./wfdebug";

export async function checkSetup(project: Project, wf: Workflow): Promise<Check[]> {
  const out: Check[] = [];
  const wrong = problems(wf);
  if (!wf.nodes.length) out.push({ level: "bad", what: "Workflow", message: "It has no nodes." });
  else if (!wrong.length) out.push({ level: "ok", what: "Workflow", message: "No problems in the graph." });
  for (const p of wrong) out.push({ level: "bad", node: p.node, what: p.node || "Workflow", message: p.message });

  const commandOf = (id: string) => app.agents.find((a) => a.id === id && !a.url)?.command;
  const agents = wf.nodes.filter((n) => n.kind === "agent");
  for (const n of agents) {
    if (n.agent && commandOf(n.agent) === undefined) out.push({ level: "bad", node: n.id, what: n.id, message: `The Command ${n.agent} isn't in your Commands.`, fix: "agents" });
  }

  const needed = programsNeeded(wf, commandOf);
  const boxed = !!project.sandbox;
  // A sandboxed worktree's agents run in the sandbox, which this can't look into.
  if (boxed) for (const n of agents) for (const p of programsIn(commandOf(n.agent) ?? "").slice(0, 1)) needed.set(p, (needed.get(p) ?? []).filter((x) => x !== n.id));
  if (boxed && agents.length) out.push({ level: "warn", what: "Sandbox", message: "Agents run in a sandbox here. Check setup can't look inside it." });
  const programs = [...needed].filter(([, nodes]) => nodes.length);
  if (programs.length) {
    try {
      const missing = new Set(await invoke<string[]>("workflow_programs", { host: project.host, path: project.path, programs: programs.map(([p]) => p) }));
      for (const [p, nodes] of programs) {
        out.push({ level: missing.has(p) ? "bad" : "ok", node: nodes[0], what: [...new Set(nodes)].join(", "), message: missing.has(p) ? `${p} was not found.` : `${p} was found.` });
      }
    } catch (e) {
      out.push({ level: "bad", what: "Programs", message: `Couldn't look for programs: ${e}` });
    }
  }

  if (agents.length && isRemote(project)) {
    out.push({ level: "warn", what: "Agents", message: "Agents on a remote host can't use workflow_return. Results are read off the screen." });
  } else if (agents.length && !boxed) {
    await refreshSetup(true);
    const s = setupStatus();
    const used = new Map<string, string[]>();
    for (const n of agents) {
      const program = programsIn(commandOf(n.agent) ?? "")[0];
      if (program) used.set(program, [...(used.get(program) ?? []), n.id]);
    }
    for (const [program, nodes] of used) {
      const key = program.replace(/\.(cmd|exe)$/i, "");
      const what = nodes.join(", ");
      if (key !== "claude" && key !== "pi") out.push({ level: "warn", node: nodes[0], what, message: `Can't tell if ${program} has workflow_return. Without it, results are read off the screen.` });
      else if (!s) out.push({ level: "warn", what, message: `Couldn't read ${key}'s setup.`, fix: "agents" });
      else if (!s.node) out.push({ level: "warn", what, message: "Node isn't installed, so agents can't use workflow_return. Results are read off the screen.", fix: "agents" });
      else if (s[key].state === "installed") out.push({ level: "ok", what, message: `${key} is set up to use workflow_return.` });
      else out.push({ level: "warn", what, message: `${key} isn't set up to use this app's workflow_return. Results are read off the screen.`, fix: "agents" });
    }
  }

  const wt = wf.nodes.find((n) => n.kind === "worktree");
  if (wt) {
    const set = !!repoOf(project).setup?.trim();
    out.push({ level: set ? "ok" : "warn", node: wt.id, what: wt.id, message: set ? "The project has a setup script." : "The project has no setup script, so nothing is installed in a new worktree." });
  }
  return out;
}
