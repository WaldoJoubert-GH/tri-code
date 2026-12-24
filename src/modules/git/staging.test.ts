// bun test: moving a row between Staged and Changes before git answers (staging.ts).

import { expect, test } from "bun:test";
import type { Change } from "./git";
import { moved } from "./staging";

const c = (x: string, y: string, over: Partial<Change> = {}): Change => ({ path: "a", x, y, ...over });
const one = (f: Change, staged: boolean) => moved([f], ["a"], staged)[0];

test("staging a file moves both sides to the index", () => {
  expect(one(c(".", "M", { work: [2, 1] }), true)).toEqual(c("M", ".", { index: [2, 1], work: undefined }));
  expect(one(c("M", "M", { index: [1, 0], work: [2, 1] }), true)).toMatchObject({ x: "M", y: ".", index: [3, 1] });
  expect(one(c("?", "?"), true)).toMatchObject({ x: "A", y: "." });
  expect(one(c("A", "M"), true)).toMatchObject({ x: "A", y: "." });
  expect(one(c("M", "D"), true)).toMatchObject({ x: "D", y: "." });
  expect(one(c("U", "U"), true)).toMatchObject({ x: "M", y: "." });
});

test("unstaging moves it back, and leaves a rename to git", () => {
  expect(one(c("M", ".", { index: [2, 1] }), false)).toEqual(c(".", "M", { index: undefined, work: [2, 1] }));
  expect(one(c("A", "."), false)).toMatchObject({ x: "?", y: "?" });
  const r = c("R", ".", { orig: "b" });
  expect(one(r, false)).toBe(r);
});

test("other files are the same objects", () => {
  const other = { ...c(".", "M"), path: "b" };
  expect(moved([other], ["a"], true)[0]).toBe(other);
});
