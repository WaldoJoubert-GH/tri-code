// bun test: Workflow debug (wfdebug.ts): hints, retry and test rules, the report, and Check setup's programs.

import { describe, expect, test } from "bun:test";
import type { AgentNode, ShellNode, Workflow } from "./workflow";
import { type Try, emptyVars, givenText, hintsFor, keptValues, notFound, onlyNode, programsIn, programsNeeded, readInput, redact, report, retryBlocked, testInputs } from "./wfdebug";

const wf: Workflow = {
  name: "w", trigger: "issue",
  nodes: [
    { id: "build", kind: "agent", agent: "claude", window: "new", prompt: "Fix {{input.issue.id}}", returns: [{ name: "summary", type: "text" }, { name: "files", type: "list" }] },
    { id: "checks", kind: "shell", run: "bun test && cargo test {{build.files}}" },
    { id: "ship", kind: "you", ask: "Ship {{build.summary}}?", open: { window: "git" }, choices: null },
  ],
  edges: [{ from: "build", to: "checks" }, { from: "checks", to: "ship" }, { from: "checks", to: "build", on: "fail", max: 2 }],
};
const [build, checks] = wf.nodes as [AgentNode, ShellNode];
const make = (t: Partial<Try>): Try => ({
  id: "1", node: "checks", kind: "shell", n: 1, started: 0, ended: 65_000, ok: false, note: "exit 1", dir: "/w", given: "bun test", output: "", values: { exit: 1, output: "x" }, hints: [], project: "p", ...t,
});

describe("what a node was given", () => {
  test("has its variables filled in, and the empty ones are named", () => {
    expect(givenText(checks, { "build.files": ["a", "b"] })).toBe("bun test && cargo test a\nb");
    expect(emptyVars(checks, { "build.files": [] })).toEqual(["build.files"]);
    expect(emptyVars(checks, { "build.files": ["a"] })).toEqual([]);
  });
});

describe("hints", () => {
  test("finds the missing program in each shell's words, also wrapped", () => {
    expect(notFound("cargo : The term 'cargo' is not recognized as the name of a cmdlet")).toBe("cargo");
    expect(notFound("cargo : The term 'cargo' is not\nrecognized as")).toBe("cargo");
    expect(notFound("'bun' is not recognized as an internal or external command")).toBe("bun");
    expect(notFound("bash: line 1: cargo: command not found")).toBe("cargo");
    expect(notFound("zsh: command not found: bun")).toBe("bun");
    expect(notFound("sh: 1: jq: not found")).toBe("jq");
    expect(notFound("3 tests failed")).toBeNull();
  });

  test("a second failure with the same cause says so", () => {
    const t = make({ output: "zsh: command not found: bun" });
    expect(hintsFor(checks, t, [], t)).toEqual(["bun was not found. Install it or add it to PATH, then retry from here.", "The last try failed the same way."]);
  });

  test("an agent's missing and wrong fields, only when it passed", () => {
    expect(hintsFor(build, make({ ok: true, values: { status: "done", files: "a" } }), [])).toEqual([
      "summary was asked for but not returned. Later nodes get an empty value.",
      "files should be list, but the agent returned something else.",
    ]);
    expect(hintsFor(build, make({ ok: false, values: {} }), [])).toEqual([]);
  });
});

describe("retry and test", () => {
  test("retry needs every node before it to have passed", () => {
    expect(retryBlocked(wf, "checks", (n) => n === "build")).toBeNull();
    expect(retryBlocked(wf, "ship", (n) => n === "build")).toContain("checks comes before ship");
    expect(retryBlocked(wf, "gone", () => true)).toContain("no node gone");
  });

  test("retry keeps inputs and earlier nodes' values", () => {
    expect(keptValues(wf, "checks", { "input.issue.id": "1", "build.summary": "s", "checks.exit": 1, "ship.choice": "x" }))
      .toEqual({ "input.issue.id": "1", "build.summary": "s" });
  });

  test("a test asks for the node's variables and reads them by type", () => {
    const [i] = testInputs(wf, checks, { "build.files": ["a", "b"] });
    expect(i).toEqual({ name: "build.files", type: "list", text: "a\nb" });
    expect(readInput(i)).toEqual(["a", "b"]);
    expect(readInput({ name: "x", type: "number", text: "" })).toBeNull();
    expect(readInput({ name: "x", type: "yes/no", text: "yes" })).toBe(true);
    expect(onlyNode(wf, { ...build, window: "continue:x" })).toMatchObject({ nodes: [{ window: "new" }], edges: [] });
  });
});

describe("report", () => {
  test("lists tries, with secrets hidden", () => {
    const r = report({ workflow: "w", status: "failed", why: "checks failed", tries: [make({ output: "API_TOKEN=abc123 done", hints: ["fix me"] })] });
    expect(r).toContain("## checks, try 1: failed (exit 1), 1m 5s");
    expect(r).toContain("To fix: fix me");
    expect(r).toContain("API_TOKEN=[hidden] done");
    expect(r).not.toContain("abc123");
  });

  test("hides common kinds of secret and leaves plain text", () => {
    expect(redact("ghp_abcdefghijklmnopqrst")).toBe("[hidden]");
    expect(redact("postgres://me:hunter2@db/x")).toBe("postgres://me:[hidden]@db/x");
    expect(redact("Authorization: Bearer abcdefghijk")).toBe("Authorization: Bearer [hidden]");
    expect(redact('{"password": "hunter2"}')).toBe('{"password": [hidden]}');
    expect(redact("bun test src/a.ts")).toBe("bun test src/a.ts");
  });
});

describe("programsIn", () => {
  test("takes each command's first word", () => {
    expect(programsIn("bun test && cargo test | tee out.txt; git status")).toEqual(["bun", "cargo", "tee", "git"]);
    expect(programsIn("FOO=1 claude --x\n# note\nif grep -q a b; then npm ci; fi")).toEqual(["claude", "grep", "npm"]);
  });
  test("leaves out what it can't be sure of", () => {
    expect(programsIn('$x = 1\n./run.sh\n{{a.b}} go\necho "a; nope b"\nls 2>&1')).toEqual(["echo", "ls"]);
    expect(programsIn("go_it() { bun test; }\ngo_it")).not.toContain("go_it");
    expect(programsIn("cat <<EOF\nnope here\nEOF")).toEqual(["cat"]);
  });
  test("says which nodes need each", () => {
    expect([...programsNeeded(wf, () => "claude --resume")]).toEqual([["claude", ["build"]], ["bun", ["checks"]], ["cargo", ["checks"]]]);
  });
});
