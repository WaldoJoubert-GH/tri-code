// bun test: what the branch menu lists (branches.ts).

import { expect, test } from "bun:test";
import { type BranchRef, type Checkout, branchRows } from "./branches";

const b = (name: string, at = 0, remote: string | null = null): BranchRef => ({ name, at, remote });
const w = (branch: string | null, path: string, prunable = false): Checkout => ({ path, branch, main: false, prunable });
const all = [b("main", 9), b("old", 1), b("fix/sync", 5), b("wt", 7), b("gone", 2), b("theirs", 8, "origin")];
const checkouts = [w("main", "/r"), w("wt", "/r.worktrees/wt"), w("gone", "/r.worktrees/gone", true), w(null, "/tmp/d")];

test("local first, newest first, then those in another folder, then remote-only; never the current one", () => {
  expect(branchRows(all, checkouts, "main", "").map((r) => `${r.kind} ${r.name}`)).toEqual([
    "local fix/sync", "local gone", "local old", "elsewhere wt", "remote theirs",
  ]);
  expect(branchRows(all, checkouts, "main", "wt")[0].path).toBe("/r.worktrees/wt");
});

test("in a worktree, the repo's own branch is elsewhere; a detached HEAD lists them all", () => {
  expect(branchRows(all, checkouts, "wt", "main")).toEqual([{ kind: "elsewhere", name: "main", at: 9, path: "/r" }]);
  expect(branchRows(all, [], null, "")).toHaveLength(all.length);
});

test("typed text filters, and offers a new branch when no branch has the name", () => {
  expect(branchRows(all, checkouts, "main", "SYNC").map((r) => r.kind)).toEqual(["local", "new"]);
  expect(branchRows(all, checkouts, "main", " my new thing ")).toEqual([{ kind: "new", name: "my-new-thing", at: 0 }]);
  for (const taken of ["fix/sync", "Old", "MAIN", "theirs"]) {
    expect(branchRows(all, checkouts, "main", taken).some((r) => r.kind === "new")).toBe(false);
  }
});
