// bun test: where a dragged page or group lands (tabdrop.ts).

import { describe, expect, test } from "bun:test";
import type { Tab } from "../../shared/state/state";
import { type DropRow, dropGroup, dropOnto, dropPage } from "./tabdrop";

const tab = (folded?: true) => ({
  id: "w", kind: "browser", space: 0, page: "x",
  pages: [{ id: "x", url: "" }, { id: "a", url: "", group: "g" }, { id: "b", url: "", group: "g" }, { id: "y", url: "" }],
  groups: [{ id: "g", name: "G", color: "blue", ...(folded ? { folded } : {}) }],
}) as Tab;
const row = (i: number, kind: DropRow["kind"], id: string, group?: string): DropRow => ({ kind, id, group, a: i * 10, b: i * 10 + 10 });
// x 0-10, header 10-20, a 20-30, b 30-40, New tab 40-50, y 50-60
const rows = [row(0, "page", "x"), row(1, "head", "g", "g"), row(2, "page", "a", "g"), row(3, "page", "b", "g"), row(4, "new", "g", "g"), row(5, "page", "y")];

describe("a page", () => {
  test("beside a page joins its group", () => {
    expect(dropPage(tab(), rows, 22)).toEqual({ page: "a", after: false, group: "g", row: 2, end: false });
    expect(dropPage(tab(), rows, 58)).toEqual({ page: "y", after: true, group: undefined, row: 5, end: true });
  });
  test("on a header: above the group on its first half, first in it on the second", () => {
    expect(dropPage(tab(), rows, 12)).toEqual({ page: "a", after: false, row: 1, end: false });
    expect(dropPage(tab(), rows, 18)).toEqual({ page: "a", after: false, group: "g", row: 1, end: true });
  });
  test("on a folded group's header is last in it", () => {
    expect(dropPage(tab(true), [rows[0], rows[1], row(2, "page", "y")], 18)).toEqual({ page: "b", after: true, group: "g", row: 1, end: true });
  });
  test("on a group's New tab row is last in it, past everything is loose at the end", () => {
    expect(dropPage(tab(), rows, 45)).toEqual({ page: "b", after: true, group: "g", row: 4, end: false });
    expect(dropPage(tab(), rows, 99)).toEqual({ after: true, row: 5, end: true });
  });
});

describe("a page held on another", () => {
  test("is on it only in its middle, so its edges still reorder", () => {
    expect([1, 5, 9].map((at) => dropOnto(rows, at, "y"))).toEqual([undefined, "x", undefined]);
  });
  test("never on itself, a grouped page, a header or past the end", () => {
    expect([55, 25, 15, 45, 99].map((at) => dropOnto(rows, at, "y"))).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });
});

describe("a group", () => {
  test("lands before or after another group whole", () => {
    expect(dropGroup(tab(), rows, 25)).toEqual({ page: "a", after: false, row: 1, end: false });
    expect(dropGroup(tab(), rows, 45)).toEqual({ page: "b", after: true, row: 4, end: true });
  });
  test("beside a loose page, or at the end", () => {
    expect(dropGroup(tab(), rows, 2)).toEqual({ page: "x", after: false, row: 0, end: false });
    expect(dropGroup(tab(), rows, 57)).toEqual({ page: "y", after: true, row: 5, end: true });
    expect(dropGroup(tab(), rows, 99)).toEqual({ after: true, row: 5, end: true });
  });
});
