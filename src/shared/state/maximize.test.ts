// bun test: maximizing a window (state.toggleMono) minimises the rest of its workspace, and
// restoring it, or anything else that ends the maximize, brings back exactly those windows.

import { beforeEach, describe, expect, test } from "bun:test";
import { type Project, type Tab, app, focusTab, minimiseTab, removeTab, setApp, toggleMono } from "./state";

const space = () => ({ layout: "master", ratio: 0.55 });
const term = (id: string, extra: Partial<Tab> = {}): Tab => ({ id, kind: "term", space: 0, cmd: "", ...extra }) as Tab;
const project = (tabs: Tab[]) =>
  ({ id: "p", name: "p", host: "local", path: "~", tabs, ws: 0, spaces: [{ ...space(), focus: "a" }, space()] }) as unknown as Project;
const p = () => app.projects[0];
const tab = (id: string) => p().tabs.find((t) => t.id === id)!;
const open = () => p().tabs.filter((t) => t.space === 0 && !t.min).map((t) => t.id);

beforeEach(() => {
  // c was minimised by hand before; d is on another workspace.
  setApp("projects", [project([term("a"), term("b"), term("c", { min: 1 }), term("d", { space: 1 })])]);
});

describe("maximize", () => {
  test("the others on its workspace are minimised; other workspaces are left alone", () => {
    toggleMono("p", "a");
    expect(p().spaces[0].mono).toBe("a");
    expect(open()).toEqual(["a"]);
    expect(tab("b").maxHid).toBe(true);
    expect(tab("c").maxHid).toBeUndefined();
    expect(tab("d").min).toBeUndefined();
  });

  test("restoring brings back what it hid, and not what was minimised before", () => {
    toggleMono("p", "a");
    toggleMono("p", "a");
    expect(p().spaces[0].mono).toBeUndefined();
    expect(open()).toEqual(["a", "b"]);
    expect(tab("b").maxHid).toBeUndefined();
    expect(tab("c").min).toBe(1);
  });

  test("maximizing another window hands over: the first comes back hidden, the second is the one shown", () => {
    toggleMono("p", "a");
    focusTab("p", "b");
    toggleMono("p", "b");
    expect(open()).toEqual(["b"]);
    expect(tab("a").maxHid).toBe(true);
  });

  test("bringing back a hidden window ends the maximize", () => {
    toggleMono("p", "a");
    focusTab("p", "b");
    expect(p().spaces[0].mono).toBeUndefined();
    expect(open()).toEqual(["a", "b"]);
  });

  test("closing or minimising the maximized window brings the others back", () => {
    toggleMono("p", "a");
    removeTab("p", "a");
    expect(open()).toEqual(["b"]);

    setApp("projects", [project([term("a"), term("b")])]);
    toggleMono("p", "a");
    minimiseTab("p", "a");
    expect(open()).toEqual(["b"]);
  });
});
