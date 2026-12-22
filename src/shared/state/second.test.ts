// bun test: the Second Window's workspace (state.secondWs, goSpace, focusTab): it follows the project,
// never shows the main window's workspace, swaps when either asks for the other's, and is kept per project.

import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { type Project, type Tab, addTab, app, focusTab, goSpace, keepSecondWs, migrate, screenOf, secondWs, setApp, space, visibleTabs, wsOf } from "./state";
import { screen, setSecond, toScreen } from "../screens";

const spaces = () => Array.from({ length: 4 }, () => ({ layout: "master", ratio: 0.55 }));
const term = (id: string, at: number): Tab => ({ id, kind: "term", space: at, cmd: "" }) as Tab;
const project = (id: string, tabs: Tab[], extra = {}) => ({ id, name: id, host: "local", path: "~", tabs, ws: 0, spaces: spaces(), ...extra }) as unknown as Project;
const p = () => app.projects[0];
/** Enough of a window for screens.ts: nothing here listens or draws. */
const popup = { document: { hasFocus: () => false } } as unknown as Window;

const g = globalThis as { document?: unknown };
const had = g.document;

beforeEach(() => {
  g.document ??= { hasFocus: () => true, addEventListener() {}, removeEventListener() {} };
  setSecond(undefined);
  setApp("projects", [project("p", [term("a", 0), term("c", 2)]), project("q", [term("x", 0), term("y", 3)])]);
  setApp("activeProject", "p");
  setSecond(popup);
});
afterAll(() => {
  setSecond(undefined);
  g.document = had;
});

describe("second window", () => {
  test("starts on the next workspace with windows on it", () => {
    expect([wsOf(p(), "main"), wsOf(p(), "second")]).toEqual([0, 2]);
  });

  test("stays put once written down, though windows open on an earlier workspace", () => {
    keepSecondWs("p");
    addTab("p", "calc", { space: 1 });
    expect(secondWs(p())).toBe(2);
  });

  test("each window goes to a workspace of its own", () => {
    goSpace("p", 3, "second");
    goSpace("p", 1, "main");
    expect([p().ws, secondWs(p())]).toEqual([1, 3]);
  });

  test("asking for the other window's workspace swaps the two, from either", () => {
    goSpace("p", 2, "main");
    expect([p().ws, secondWs(p())]).toEqual([2, 0]);
    goSpace("p", 2, "second");
    expect([p().ws, secondWs(p())]).toEqual([0, 2]);
  });

  test("each project keeps its own", () => {
    goSpace("p", 1, "second");
    expect(secondWs(app.projects[1])).toBe(3);
    expect(secondWs(p())).toBe(1);
  });

  test("the window in use decides what space(), visibleTabs() and a new window mean", () => {
    toScreen("second");
    expect(visibleTabs(p()).map((t) => t.id)).toEqual(["c"]);
    const id = addTab("p", "calc");
    expect(p().tabs.find((t) => t.id === id)!.space).toBe(2);
    expect(space(p()).focus).toBe(id);
  });

  test("focusing a window on the other Screen goes there and moves neither workspace", () => {
    focusTab("p", "c");
    expect(screen()).toBe("second");
    expect([p().ws, secondWs(p())]).toEqual([0, 2]);
  });

  test("focusing one on neither brings its workspace up in the window in use", () => {
    setApp("projects", 0, "tabs", 2, term("b", 1));
    toScreen("second");
    focusTab("p", "b");
    expect([p().ws, secondWs(p()), screen()]).toEqual([0, 1, "second"]);
  });

  test("closed, there is one window: no swap, and its workspace is remembered", () => {
    keepSecondWs("p");
    toScreen("second");
    setSecond(undefined);
    expect([screen(), screenOf(p(), 2)]).toEqual(["main", undefined]);
    goSpace("p", 2);
    goSpace("p", 1);
    expect([p().ws, secondWs(p())]).toEqual([1, 2]);
  });

  test("survives a save; a workspace that doesn't exist is dropped", () => {
    keepSecondWs("p");
    const saved = JSON.parse(JSON.stringify({ projects: app.projects, second: true }));
    expect(migrate(saved).projects[0].ws2).toBe(2);
    expect(migrate(saved).second).toBe(true);
    saved.projects[0].ws2 = 9;
    expect(migrate(saved).projects[0].ws2).toBeUndefined();
  });
});
