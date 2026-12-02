// bun test: Workflows (workflow.ts): the stored shape, which variables a node can use, the
// problems that stop a run, the edits the inspector makes, and filling variables into text.

import { describe, expect, test } from "bun:test";
import {
  type AgentNode, type Workflow, addNode, after, agentAsk, ancestors, fill, firstNode, lastJson, nextOf, onFail, opensWindow, outputsOf,
  parseWorkflow, problems, removeNode, renameNode, setNext, setOnFail, shellCommand, variablesFor, varsIn, worktreeOf,
} from "./workflow";

/** The issue-to-merge workflow from design/workflow-nodes.html. */
const sample = (): Workflow => ({
  name: "issue-to-merge",
  trigger: "issue",
  nodes: [
    { id: "design", kind: "agent", agent: "claude", window: "new", prompt: "Issue {{input.issue.id}}: {{input.issue.title}}",
      returns: [{ name: "path", type: "path" }, { name: "variants", type: "list" }] },
    { id: "approve", kind: "you", ask: "Pick a variant", open: { window: "browser", url: "{{design.path}}" }, choices: "{{design.variants}}" },
    { id: "build", kind: "agent", agent: "claude", window: "continue:design", prompt: "Build {{approve.choice}} of {{design.path}}",
      returns: [{ name: "summary", type: "text" }] },
    { id: "checks", kind: "shell", run: "bun test" },
    { id: "ship", kind: "you", ask: "Ship it. {{build.summary}}", open: { window: "git" }, choices: null },
  ],
  edges: [
    { from: "design", to: "approve" },
    { from: "approve", to: "build" },
    { from: "approve", to: "design", on: "fail", max: 5 },
    { from: "build", to: "checks" },
    { from: "checks", to: "build", on: "fail", max: 3 },
    { from: "checks", to: "ship" },
  ],
});

describe("parseWorkflow", () => {
  test("reads back what was stored", () => {
    const wf = sample();
    expect(parseWorkflow(JSON.stringify(wf))).toEqual({ wf });
  });

  test("fills in what an older or hand-made file leaves out", () => {
    const r = parseWorkflow(JSON.stringify({
      name: "x",
      nodes: [{ id: "a", kind: "agent", prompt: "hi" }, { id: "b", kind: "you", ask: "ok?" }, { id: "c", kind: "shell", run: "ls" }],
    }));
    expect(r).toEqual({ wf: {
      name: "x", trigger: "manual", edges: [],
      nodes: [
        { id: "a", kind: "agent", agent: "", window: "new", prompt: "hi", returns: [] },
        { id: "b", kind: "you", ask: "ok?", open: null, choices: null },
        { id: "c", kind: "shell", run: "ls" },
      ],
    } });
  });

  test("a project's copy remembers its template", () => {
    const wf = { ...sample(), template: "issue-to-merge" };
    expect(parseWorkflow(JSON.stringify(wf))).toEqual({ wf });
  });

  test("says why a file can't be used", () => {
    expect(parseWorkflow("{nope")).toHaveProperty("error");
    expect(parseWorkflow("[]")).toEqual({ error: "not a workflow" });
    expect(parseWorkflow(JSON.stringify({ name: "x", nodes: [{ id: "a", kind: "robot" }] }))).toEqual({ error: "node a: unknown kind robot" });
  });
});

describe("variables", () => {
  test("a node sees the nodes before it along normal arrows, not along fail arrows", () => {
    const wf = sample();
    expect(ancestors(wf, "build").map((n) => n.id)).toEqual(["design", "approve"]);
    // checks → build is a fail arrow: build must not see checks.
    expect(ancestors(wf, "design").map((n) => n.id)).toEqual([]);
  });

  test("each kind gives a fixed set; an agent adds its returns after status", () => {
    const [design, approve, , checks] = sample().nodes;
    expect(outputsOf(design)).toEqual([{ name: "status", type: "text" }, { name: "path", type: "path" }, { name: "variants", type: "list" }]);
    expect(outputsOf(approve).map((v) => v.name)).toEqual(["choice", "comment"]);
    expect(outputsOf(checks).map((v) => v.name)).toEqual(["output", "exit"]);
  });

  test("the picker lists the run's inputs first, then each node before this one", () => {
    const groups = variablesFor(sample(), "build");
    expect(groups.map((g) => g.source)).toEqual(["input.issue", "design", "approve"]);
    expect(groups[0].vars.map((v) => v.name)).toEqual(["id", "title", "body", "url"]);
    expect(groups[1].kind).toBe("agent");
  });

  test("varsIn finds every {{var}}, trimmed", () => {
    expect(varsIn("a {{ x.y }} b {{input.issue.id}}{{x.y}}")).toEqual(["x.y", "input.issue.id", "x.y"]);
  });
});

describe("problems", () => {
  test("the sample has none", () => {
    expect(problems(sample())).toEqual([]);
  });

  test("a variable from a node that runs later, or doesn't exist, is a problem", () => {
    const wf = sample();
    (wf.nodes[0] as { prompt: string }).prompt = "{{build.summary}} {{nope.x}} {{design.path}}";
    expect(problems(wf)).toEqual([
      { node: "design", message: "build.summary isn't available here" },
      { node: "design", message: "nope.x isn't available here" },
      { node: "design", message: "design.path isn't available here" },
    ]);
  });

  test("a field the source doesn't give is a problem", () => {
    const wf = sample();
    (wf.nodes[2] as { prompt: string }).prompt = "{{design.url}}";
    expect(problems(wf)).toEqual([{ node: "build", message: "design.url isn't available here" }]);
  });

  test("open needs a path or url, choices need a list", () => {
    const wf = sample();
    wf.nodes[1] = { ...wf.nodes[1], open: { window: "browser", url: "{{input.issue.title}}" }, choices: "{{design.path}}" } as Workflow["nodes"][number];
    expect(problems(wf)).toEqual([
      { node: "approve", message: "open needs a path or url, input.issue.title is text" },
      { node: "approve", message: "choices need a list, design.path is path" },
    ]);
  });

  test("a browser opens a variable or a fixed address; it must have one", () => {
    const wf = sample();
    const at = (open: unknown) => { wf.nodes[1] = { ...wf.nodes[1], open } as Workflow["nodes"][number]; return problems(wf).map((p) => p.message); };
    expect(at({ window: "browser", url: "http://localhost:5173/" })).toEqual([]);
    expect(at({ window: "browser", url: "" })).toEqual(["pick what the browser opens"]);
    expect(at({ window: "browser", url: "localhost:5173" })).toEqual(["localhost:5173 isn't an address"]);
    expect(at({ window: "editor", file: "" })).toEqual(["pick what the editor opens"]);
  });

  test("an older file's browser `file` reads as its url", () => {
    const r = parseWorkflow(JSON.stringify({ name: "x", nodes: [{ id: "a", kind: "you", open: { window: "browser", file: "{{d.path}}" } }] }));
    expect(r).toMatchObject({ wf: { nodes: [{ open: { window: "browser", url: "{{d.path}}" } }] } });
  });

  test("arrows must join real nodes; a fail arrow must go back; one next per node", () => {
    const wf = sample();
    wf.edges.push({ from: "ship", to: "gone" }, { from: "design", to: "checks", on: "fail", max: 1 }, { from: "checks", to: "approve" });
    expect(problems(wf)).toEqual([
      { node: "ship", message: "arrow to gone, which doesn't exist" },
      { node: "design", message: "on fail can only go back to an earlier node" },
      { node: "checks", message: "more than one next node" },
    ]);
  });

  test("an agent can only continue an earlier agent's window", () => {
    const wf = sample();
    (wf.nodes[2] as { window: string }).window = "continue:approve";
    expect(problems(wf)).toEqual([{ node: "build", message: "can't continue approve, it isn't an earlier agent" }]);
  });

  test("an agent node needs an agent picked", () => {
    const wf = sample();
    (wf.nodes[0] as { agent: string }).agent = "";
    expect(problems(wf)).toEqual([{ node: "design", message: "pick an agent" }]);
  });

  test("names must be unique and not empty", () => {
    const wf = sample();
    wf.nodes[4] = { ...wf.nodes[4], id: "checks" };
    expect(problems(wf)).toContainEqual({ node: "checks", message: "two nodes are called checks" });
  });
});

describe("edits", () => {
  test("next and on fail replace the node's existing arrow", () => {
    let wf = setNext(sample(), "checks", null);
    expect(nextOf(wf, "checks")).toBeNull();
    wf = setNext(wf, "checks", "ship");
    expect(nextOf(wf, "checks")).toBe("ship");
    wf = setOnFail(wf, "checks", "design", 2);
    expect(onFail(wf, "checks")).toEqual({ to: "design", max: 2 });
    expect(wf.edges.filter((e) => e.from === "checks")).toHaveLength(2);
    wf = setOnFail(wf, "checks", null);
    expect(onFail(wf, "checks")).toBeNull();
  });

  test("renaming a node updates its arrows, every variable that names it, and continued windows", () => {
    const wf = renameNode(sample(), "design", "mockup");
    expect(wf.nodes[0].id).toBe("mockup");
    expect(wf.edges[0]).toEqual({ from: "mockup", to: "approve" });
    expect(wf.nodes[1]).toMatchObject({ open: { url: "{{mockup.path}}" }, choices: "{{mockup.variants}}" });
    expect(wf.nodes[2]).toMatchObject({ window: "continue:mockup", prompt: "Build {{approve.choice}} of {{mockup.path}}" });
    expect(problems(wf)).toEqual([]);
  });

  test("renaming to a name that's taken does nothing", () => {
    const wf = sample();
    expect(renameNode(wf, "design", "build")).toBe(wf);
  });

  test("removing a node drops its arrows; what used it shows up as problems", () => {
    const wf = removeNode(sample(), "approve");
    expect(wf.edges.some((e) => e.from === "approve" || e.to === "approve")).toBe(false);
    expect(problems(wf).map((p) => p.message)).toContain("approve.choice isn't available here");
  });

  test("a new node gets a free name and empty fields", () => {
    const { wf, id } = addNode(sample(), "shell");
    expect(id).toBe("shell");
    expect(addNode(wf, "shell").id).toBe("shell-2");
    expect(wf.nodes.at(-1)).toEqual({ id: "shell", kind: "shell", run: "" });
  });
});

describe("workspace", () => {
  const read = (workspace: unknown) => {
    const r = parseWorkflow(JSON.stringify({ name: "x", nodes: [{ id: "a", kind: "shell", run: "ls", workspace }] }));
    return "wf" in r ? r.wf.nodes[0].workspace : r.error;
  };
  test("is kept when it is one there is, else dropped", () => {
    expect(read(2)).toBe(2);
    for (const bad of [0, 5, 1.5, "2", null]) expect(read(bad)).toBeUndefined();
  });
  test("stays with a renamed node, and is only for nodes that open a window", () => {
    const wf = sample();
    wf.nodes[0].workspace = 1;
    expect(renameNode(wf, "design", "mockup").nodes[0].workspace).toBe(1);
    expect(sample().nodes.map(opensWindow)).toEqual([true, true, false, true, true]);
    expect(opensWindow({ id: "y", kind: "you", ask: "", open: null, choices: null })).toBe(false);
  });
});

describe("triggers", () => {
  test("an older file with an issue input starts from an issue", () => {
    const r = parseWorkflow(JSON.stringify({ name: "x", inputs: { issue: "issue" }, nodes: [] }));
    expect(r).toMatchObject({ wf: { trigger: "issue" } });
  });

  test("a manual run has no issue variables, so using one is a problem", () => {
    const wf = { ...sample(), trigger: "manual" as const };
    expect(variablesFor(wf, "design")).toEqual([]);
    expect(problems(wf)).toContainEqual({ node: "design", message: "input.issue.id isn't available here" });
  });
});

describe("worktree node", () => {
  const withWorktree = (): Workflow => {
    const wf = sample();
    return {
      ...wf,
      nodes: [{ id: "wt", kind: "worktree", branch: "{{input.issue.id}}" }, ...wf.nodes],
      edges: [{ from: "wt", to: "design" }, ...wf.edges],
    };
  };

  test("gives its path and branch, and everything after it runs there", () => {
    const wf = withWorktree();
    expect(problems(wf)).toEqual([]);
    expect(variablesFor(wf, "design").map((g) => g.source)).toEqual(["input.issue", "wt"]);
    expect(variablesFor(wf, "design")[1].vars.map((v) => v.name)).toEqual(["path", "branch"]);
    expect(worktreeOf(wf, "ship")).toBe("wt");
    expect(worktreeOf(wf, "wt")).toBeNull();
    expect(firstNode(wf)).toBe("wt");
  });

  test("needs a branch, and a run makes only one", () => {
    const wf = withWorktree();
    (wf.nodes[0] as { branch: string }).branch = "";
    wf.nodes.push({ id: "wt2", kind: "worktree", branch: "x" });
    wf.edges.push({ from: "ship", to: "wt2" });
    expect(problems(wf)).toEqual([
      { node: "wt", message: "name the branch" },
      { node: "wt2", message: "already runs in wt's worktree; a run makes one worktree" },
    ]);
  });

  test("renaming it updates the variables that name it", () => {
    const wf = withWorktree();
    (wf.nodes[1] as { prompt: string }).prompt = "work in {{wt.path}}";
    expect(renameNode(wf, "wt", "tree").nodes[1]).toMatchObject({ prompt: "work in {{tree.path}}" });
  });
});

describe("running", () => {
  test("a pass goes next, the last pass finishes", () => {
    expect(after(sample(), "design", true, {})).toEqual({ to: "approve", fails: {} });
    expect(after(sample(), "ship", true, {})).toEqual({ end: "done", why: "finished", fails: {} });
  });

  test("a fail goes back along its arrow until it has used its turns", () => {
    let s = after(sample(), "checks", false, {});
    expect(s).toEqual({ to: "build", fails: { "checks>build": 1 } });
    s = after(sample(), "checks", false, { "checks>build": 3 });
    expect(s).toEqual({ end: "failed", why: "checks failed 4 times", fails: { "checks>build": 3 } });
    expect(after(sample(), "ship", false, {})).toMatchObject({ end: "failed", why: "ship failed" });
  });

  test("the agent is asked for status and its fields", () => {
    const ask = agentAsk(sample().nodes[0] as AgentNode, "Draw it");
    expect(ask).toStartWith("Draw it\n\nWhen you are finished, call the tri-code tool workflow_return with ");
    expect(ask).toContain('{"status": <"done" or "blocked">, "path": <path>, "variants": <list>}');
  });

  test("the ask itself, echoed on the agent's screen, is never read as its result", () => {
    const design = sample().nodes[0] as AgentNode;
    for (const n of [design, { ...design, returns: [] }]) {
      const ask = agentAsk(n, "Draw it");
      expect(lastJson(ask)).toBeNull();
      expect(lastJson(ask.replace(/(.{40})/g, "$1\n"))).toBeNull();
      expect(lastJson(`${ask}\n{"status":"done","path":"design/x.html"}`)).toEqual({ status: "done", path: "design/x.html" });
    }
    expect(lastJson('{"status":"done","path":"…","variants":["…"]}')).toBeNull();
  });
  test("reads the last JSON with a status off a screen, boxed or not", () => {
    expect(lastJson('x\n```json\n{"status":"blocked"}\n```\nthen\n```json\n{"status":"done","path":"a.html"}\n```')).toEqual({ status: "done", path: "a.html" });
    expect(lastJson('│ {"status": "done",\n│ "variants": ["A", "B"]} │')).toEqual({ status: "done", variants: ["A", "B"] });
    expect(lastJson("no json here")).toBeNull();
  });

  test("a shell node's command reports its exit code and leaves a shell", () => {
    const sh = shellCommand("bun test", false, (s) => s);
    expect(sh).toBe("{ bun test\n}; c=$?; printf '\\033]7502;exit=%s\\007' \"$c\"; exec \"${SHELL:-/bin/sh}\" -l");
    const ps = shellCommand("bun test", true, (s) => `<${s}>`);
    expect(ps).toStartWith("powershell -NoLogo -EncodedCommand <bun test\n$c = if ($?)");
    expect(ps).toEndWith("exit $c>");
  });
});

describe("fill", () => {
  test("puts values in, lists one per line, missing ones empty", () => {
    const values = { "design.path": "design/x.html", "design.variants": ["A", "B"], "build.n": 3 };
    expect(fill("open {{design.path}}\n{{design.variants}} {{build.n}} [{{nope.x}}]", values)).toBe("open design/x.html\nA\nB 3 []");
  });
});
