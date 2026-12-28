// bun test: the Shared Workspaces (5 and 6): one pair for every project, whose windows stay on screen
// while the active project changes, and still belong to a project of their own.

import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  type Project, type Tab, addProject, addTab, app, canvasTabs, dropProject, focusTab, focusedTab, goSpace, hideHosts, migrate, minimiseTab, moveTab, promote, removeTab,
  restoreTab, secondWs, sendTo, setApp, setLayout, setSpaceName, shownOn, space, spaceLabel, swapTabs, takeTo, toggleMono, userIsIn, visibleTabs, wsOf,
} from "./state";
import { setSecond } from "../screens";

const spaces = () => Array.from({ length: 4 }, () => ({ layout: "master", ratio: 0.55 }));
const term = (id: string, at = 0) => ({ id, kind: "term", space: at, cmd: "" }) as Tab;
const web = (id: string, at = 0, url = "https://mail.example.com") => ({ id, kind: "browser", space: at, pages: [{ id: `${id}1`, url }], page: `${id}1` }) as Tab;
const project = (id: string, tabs: Tab[], extra = {}) => ({ id, name: id, host: "local", path: "~", tabs, ws: 0, spaces: spaces(), favs: [], ...extra }) as unknown as Project;
const p = (id: string) => app.projects.find((x) => x.id === id)!;
const ids = (tabs: Tab[]) => tabs.map((t) => t.id);
const popup = { document: { hasFocus: () => false } } as unknown as Window;

const g = globalThis as { document?: unknown };
const had = g.document;
const reset = (projects: Project[], active = "a") => {
  setApp("shared", { spaces: [{ layout: "master", ratio: 0.55 }, { layout: "master", ratio: 0.55 }], order: [], at: undefined, at2: undefined });
  setApp("projects", projects);
  setApp("activeProject", active);
};

beforeEach(() => {
  g.document ??= { hasFocus: () => true, addEventListener() {}, removeEventListener() {} };
  setSecond(undefined);
  reset([project("a", [term("a1"), web("aw")]), project("b", [term("b1", 2), web("bw", 2)], { ws: 2 })]);
});
afterAll(() => {
  setSecond(undefined);
  hideHosts(() => false);
  reset([]);
  g.document = had;
});

describe("moving with a window", () => {
  test("takeTo goes to the workspace with the window focused; sendTo stays", () => {
    sendTo("a", "aw", 1);
    expect(wsOf(p("a"))).toBe(0);
    takeTo("a", "a1", 1);
    expect(wsOf(p("a"))).toBe(1);
    expect(focusedTab(p("a"))?.id).toBe("a1");
  });

  test("to a Shared Workspace and back, the active project stays for a browser window", () => {
    takeTo("b", "bw", 4);
    expect([app.activeProject, wsOf(p("a"))]).toEqual(["a", 4]);
    expect(takeTo("b", "bw", 1)?.id).toBe("a");
    expect([app.activeProject, wsOf(p("a")), focusedTab(p("a"))?.id]).toEqual(["a", 1, "bw"]);
  });

  test("a terminal leaving a Shared Workspace takes you to its own project", () => {
    takeTo("b", "b1", 4);
    expect(takeTo("b", "b1", 3)?.id).toBe("b");
    expect([app.activeProject, wsOf(p("b")), focusedTab(p("b"))?.id]).toEqual(["b", 3, "b1"]);
  });

  test("a maximized window there makes room for the one that came", () => {
    sendTo("a", "aw", 1);
    toggleMono("a", "aw");
    takeTo("a", "a1", 1);
    expect(space(p("a"), 1).mono).toBeUndefined();
    expect(ids(canvasTabs(p("a")))).toEqual(["a1", "aw"]);
  });
});

describe("userIsIn", () => {
  const isIn = (id: string, tab: string) => userIsIn(p(id), p(id).tabs.find((t) => t.id === tab)!);

  test("only the active project's workspace that is up", () => {
    expect([isIn("a", "aw"), isIn("b", "bw")]).toEqual([true, false]);
    goSpace("a", 1);
    expect(isIn("a", "aw")).toBe(false);
  });

  test("a Shared Workspace that is up, whichever project the window is from", () => {
    sendTo("b", "bw", 4);
    expect(isIn("b", "bw")).toBe(false);
    goSpace("a", 4);
    expect([isIn("b", "bw"), isIn("a", "aw")]).toEqual([true, false]);
  });

  test("not the workspace on the other Screen", () => {
    sendTo("a", "aw", 1);
    setSecond(popup);
    expect(shownOn(p("a"), p("a").tabs.find((t) => t.id === "aw")!)).toBe("second");
    expect([isIn("a", "a1"), isIn("a", "aw")]).toEqual([true, false]);
  });
});

describe("shared workspaces", () => {
  test("a browser on 5 stays on screen when the project changes, and each project keeps its own workspace", () => {
    sendTo("a", "aw", 4);
    goSpace("a", 4);
    setApp("activeProject", "b");
    expect(wsOf(p("b"))).toBe(4);
    expect(ids(visibleTabs(p("b")))).toEqual(["aw"]);
    expect([p("a").ws, p("b").ws]).toEqual([0, 2]);
    goSpace("b", 2);
    expect(ids(visibleTabs(p("b")))).toEqual(["b1", "bw"]);
  });

  test("a project that isn't active is on its own workspace, so what opens there stays off 5", () => {
    goSpace("a", 4);
    const id = addTab("b", "calc");
    expect(p("b").tabs.find((t) => t.id === id)!.space).toBe(2);
    expect(shownOn(p("b"), p("b").tabs.find((t) => t.id === id)!)).toBeUndefined();
  });

  test("windows of several projects share one order, layout, name and focus", () => {
    for (const [q, t] of [["b", "bw"], ["a", "aw"], ["a", "a1"]]) sendTo(q, t, 4);
    goSpace("a", 4);
    expect(ids(visibleTabs(p("a")))).toEqual(["bw", "aw", "a1"]);
    swapTabs("a", "bw", "a1");
    expect(ids(visibleTabs(p("a")))).toEqual(["a1", "aw", "bw"]);
    promote("a", "aw");
    expect(ids(visibleTabs(p("a")))).toEqual(["aw", "a1", "bw"]);
    setLayout("a", "grid");
    setSpaceName("a", 4, "web");
    setApp("activeProject", "b");
    expect([space(p("b")).layout, spaceLabel(p("b"), 4)]).toEqual(["grid", "5 · web"]);
    expect(p("a").spaces[0].layout).toBe("master");
  });

  test("focusing another project's window on 5 leaves the active project; one on 1 to 4 goes to its project", () => {
    sendTo("b", "bw", 4);
    focusTab("a", "bw"); // the caller only knows the active project
    expect([app.activeProject, wsOf(p("a")), focusedTab(p("a"))?.id]).toEqual(["a", 4, "bw"]);
    focusTab("b", "b1");
    expect([app.activeProject, wsOf(p("b"))]).toEqual(["b", 2]);
  });

  test("closing, minimising and maximizing work across projects", () => {
    for (const [q, t] of [["a", "aw"], ["b", "bw"], ["a", "a1"]]) sendTo(q, t, 4);
    goSpace("a", 4);
    toggleMono("a", "bw");
    expect(ids(canvasTabs(p("a")))).toEqual(["bw"]);
    toggleMono("a", "bw");
    expect(canvasTabs(p("a"))).toHaveLength(3);
    minimiseTab("a", "bw");
    expect(focusedTab(p("a"))?.id).toBe("aw");
    focusTab("a", "bw");
    const gone = { ...p("b").tabs.find((t) => t.id === "bw")! };
    removeTab("a", "bw");
    expect(focusedTab(p("a"))?.id).toBe("aw");
    restoreTab("b", gone, 1);
    expect(ids(visibleTabs(p("a")))).toEqual(["aw", "bw", "a1"]);
  });

  test("sent back to 1 to 4, a browser joins the active project and a terminal goes back to its own", () => {
    sendTo("a", "aw", 4);
    sendTo("a", "a1", 4);
    setApp("activeProject", "b");
    expect(sendTo("a", "aw", 1)!.id).toBe("b");
    expect(sendTo("a", "a1", 1)!.id).toBe("a");
    expect([p("b").spaces[1].focus, p("a").spaces[1].focus]).toEqual(["aw", "a1"]);
  });

  test("a browser that changes project keeps its profile, so its page doesn't load again signed out", () => {
    setApp("profiles", (x) => [...x, { id: "work", name: "Work", icon: "user", color: "ocean" } as never]);
    reset([project("a", [web("aw", 4)], { profile: "work" }), project("b", [])], "b");
    sendTo("a", "aw", 0);
    expect(p("b").tabs[0].profile).toBe("work");
  });

  test("a dev server's page stays with its own host's project", () => {
    reset([project("a", [web("aw", 4, "http://localhost:5173")], { host: "box" }), project("b", [])], "b");
    expect(sendTo("a", "aw", 0)!.id).toBe("a");
  });

  test("closing a project leaves its browser on 5 to another; its terminals go with it", () => {
    sendTo("a", "aw", 4);
    sendTo("a", "a1", 4);
    dropProject(p("a"));
    expect(app.projects.map((x) => x.id)).toEqual(["b"]);
    expect(ids(visibleTabs(p("b"), 4))).toEqual(["aw"]);
  });

  test("an agent that moves to a worktree stays on 5, and a new project comes up on its own workspace", () => {
    sendTo("a", "a1", 4);
    goSpace("a", 4);
    moveTab("a", "b", "a1");
    expect(p("b").tabs.find((t) => t.id === "a1")!.space).toBe(4);
    const id = addProject("c", "local", "/c");
    expect(wsOf(p(id))).toBe(0);
  });

  test("a locked environment's windows are out of sight", () => {
    reset([project("a", []), project("b", [web("bw", 4)], { host: "box" })]);
    hideHosts((h) => h === "box");
    expect(visibleTabs(p("a"), 4)).toEqual([]);
    hideHosts(() => false);
    expect(visibleTabs(p("a"), 4)).toHaveLength(1);
  });

  test("in the Second Window it stays there too, and asking for it from the main one swaps", () => {
    setSecond(popup);
    goSpace("a", 4, "second");
    setApp("activeProject", "b");
    expect([wsOf(p("b"), "main"), secondWs(p("b"))]).toEqual([2, 4]);
    goSpace("b", 4, "main");
    expect([wsOf(p("b"), "main"), secondWs(p("b"))]).toEqual([4, 2]);
    goSpace("b", 2, "main");
    expect([wsOf(p("b"), "main"), secondWs(p("b"))]).toEqual([2, 4]);
  });

  test("survives a save, and a state file from before has them empty", () => {
    sendTo("b", "bw", 5);
    sendTo("a", "aw", 5);
    goSpace("a", 5);
    const back = migrate(JSON.parse(JSON.stringify(app)));
    expect([back.shared.at, back.shared.order, back.shared.spaces[1].focus]).toEqual([5, ["bw", "aw"], "aw"]);
    const old = migrate({ projects: [project("a", [term("x", 9)])] });
    expect([old.shared.order, old.shared.at, old.projects[0].tabs[0].space]).toEqual([[], undefined, 0]);
  });
});
