// bun test: the Actions tab's model (runs.ts).

import { expect, test } from "bun:test";
import {
  type Job, type Run, ago, dispatchOf, duration, fileTokens, headRun, isError, jobColumns, logLines, repoPath, stateOf, usualSeconds, whyFailed, wordOf,
  workflowJobs,
} from "./runs";

const run = (id: number, over: Partial<Run> = {}): Run => ({
  id, name: "Release", number: id, attempt: 1, event: "push", branch: "main", sha: `s${id}`, title: "t", status: "completed", conclusion: "success",
  started: "2026-12-01T10:00:00Z", updated: "2026-12-01T10:10:00Z", url: "", path: ".github/workflows/release.yml", workflow: 1, ...over,
});
const job = (name: string): Job => ({ id: 1, name, status: "completed", conclusion: "success", started: null, completed: null, url: "", steps: [] });

test("gh's status and conclusion come down to five states", () => {
  const s = (status: string, conclusion: string | null = null) => stateOf({ status, conclusion });
  expect([s("in_progress"), s("queued"), s("waiting"), s("completed", "success"), s("completed", "timed_out"), s("completed", "cancelled"), s("completed", "skipped")])
    .toEqual(["run", "wait", "wait", "pass", "fail", "off", "off"]);
  expect(wordOf({ status: "completed", conclusion: "timed_out" })).toBe("timed out");
  expect(wordOf({ status: "completed", conclusion: "failure" })).toBe("failed");
});

test("durations and ages", () => {
  expect([duration(5), duration(65), duration(3720), duration(undefined)]).toEqual(["5s", "1m 05s", "1h 02m", ""]);
  const now = Date.parse("2026-12-03T12:00:00Z");
  expect([ago("2026-12-03T11:59:40Z", now), ago("2026-12-03T09:00:00Z", now), ago("2026-12-01T09:00:00Z", now)]).toEqual(["now", "3h ago", "2d ago"]);
});

test("the usual time is the median of the workflow's own passes", () => {
  const took = (id: number, min: number, over: Partial<Run> = {}) => run(id, { updated: `2026-12-01T10:${min}:00Z`, ...over });
  const now = run(9, { status: "in_progress", conclusion: null });
  expect(usualSeconds([now, took(1, 20), took(2, 50), took(3, 30), took(4, 59, { conclusion: "failure" }), took(5, 59, { workflow: 2 })], now)).toBe(1800);
  expect(usualSeconds([now], now)).toBeUndefined();
});

test("the branch's run is the most pressing one on its last commit that has any", () => {
  const runs = [run(3, { sha: "b", workflow: 2 }), run(2, { sha: "b", conclusion: "failure" }), run(1, { sha: "a", workflow: 3, conclusion: "failure" })];
  expect(headRun(runs, "main", ["c", "b", "a"])?.id).toBe(2);
  // A re-run that passed hides the failure before it.
  expect(headRun([run(4, { sha: "b" }), ...runs.slice(1)], "main", ["b"])?.id).toBe(4);
  expect(headRun(runs, "feat", ["x"])).toBeUndefined();
});

const WF = `
on:
  push:
    tags: ["v*"]
jobs:
  # a comment
  create-release:
    runs-on: ubuntu-latest
    steps:
      - name: needs nothing
        run: echo
  build:
    needs: create-release
    strategy:
      matrix: { os: [a, b] }
  lint:
    name: Lint \${{ matrix.v }} (all)
    needs: [create-release] # why
  publish:
    needs:
    - create-release
    - build
`;

test("the job graph comes from the workflow file's needs", () => {
  expect(workflowJobs(WF)).toEqual([
    { key: "create-release", name: undefined, needs: [] },
    { key: "build", name: undefined, needs: ["create-release"] },
    { key: "lint", name: "Lint ${{ matrix.v }} (all)", needs: ["create-release"] },
    { key: "publish", name: undefined, needs: ["create-release", "build"] },
  ]);
  const cols = jobColumns(["create-release", "build (a)", "build (b)", "Lint 20 (all)", "publish"].map(job), workflowJobs(WF));
  expect(cols?.map((c) => c.map((j) => j.name))).toEqual([["create-release"], ["build (a)", "build (b)", "Lint 20 (all)"], ["publish"]]);
  expect(jobColumns([job("something else")], workflowJobs(WF))).toBeNull();
  expect(jobColumns([job("a")], [{ key: "a", needs: ["b"] }, { key: "b", needs: ["a"] }])).toHaveLength(1);
});

test("which workflows can be started by hand", () => {
  expect(dispatchOf(WF)).toBe("no");
  expect(dispatchOf("on: [push, workflow_dispatch]")).toBe("yes");
  expect(dispatchOf("on: push # not workflow_dispatch")).toBe("no");
  expect(dispatchOf("on:\n  push:\n  workflow_dispatch:\njobs:\n  a:\n    inputs: x")).toBe("yes");
  expect(dispatchOf("on:\n  workflow_dispatch:\n    inputs:\n      v: { type: string }")).toBe("inputs");
});

const T = "2026-11-09T10:39:37.3334780Z ";
const LOG = ["\uFEFF" + T + "##[group]Run bun test", T + "error: from an earlier step", T + "##[group]Run cargo build", ...Array(30).fill(T + "   Compiling x"),
  T + "\x1b[1m\x1b[91merror[E0502]\x1b[0m\x1b[1m: cannot borrow `order`\x1b[0m", T + "   --> src/leftovers.rs:225:9", ...Array(40).fill(T + "noise"),
  T + "##[error]Process completed with exit code 1.", T + "Post job cleanup.", T + "##[error]from cleanup", ""].join("\r\n");

test("a failed job's log is cut to its first error and the end of that step", () => {
  const lines = logLines(LOG);
  expect(lines[0]).toBe("##[group]Run bun test");
  const why = whyFailed(lines)!;
  expect(why.headline).toBe("cannot borrow `order`");
  expect(why.parts).toHaveLength(2);
  expect(lines[why.parts[0].from + 1]).toBe("error[E0502]: cannot borrow `order`");
  expect(why.parts[1].lines.at(-1)).toBe("##[error]Process completed with exit code 1.");
  expect(why.parts[1].from + why.parts[1].lines.length - 1).toBe(lines.indexOf("Post job cleanup."));
});

test("a log with no error of its own shows what led up to the exit code", () => {
  const why = whyFailed(["##[group]Run ./check", "a", "b", "##[error]Process completed with exit code 2."])!;
  expect(why.parts).toEqual([{ from: 1, lines: ["##[group]Run ./check", "a", "b", "##[error]Process completed with exit code 2."] }]);
  expect(whyFailed([])).toBeUndefined();
  expect(isError("0 errors, no Error here")).toBe(false);
});

test("file places in a log line, as repo paths", () => {
  const at = (l: string) => fileTokens(l).filter((t) => t.file).map((t) => [repoPath(t.file!), t.line]);
  expect(at("   --> src/leftovers.rs:225:9")).toEqual([["src/leftovers.rs", 225]]);
  expect(at("src/app/App.tsx(12,3): error TS2304")).toEqual([["src/app/App.tsx", 12]]);
  expect(at("at /home/runner/work/tri-code/tri-code/src/a.ts:7:1")).toEqual([["src/a.ts", 7]]);
  expect(at("D:\\a\\tri-code\\tri-code\\src\\a.ts:7")).toEqual([["src/a.ts", 7]]);
  expect(at("https://example.com:443/x at 10:39:37")).toEqual([]);
  expect(fileTokens("plain").map((t) => t.text)).toEqual(["plain"]);
});
