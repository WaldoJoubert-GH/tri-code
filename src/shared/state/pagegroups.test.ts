// bun test: Page Groups and Side Tabs (state.movePage and friends). A group's pages always sit together,
// a group goes with its last page, and a page opened from a grouped one joins its group.

import { beforeEach, describe, expect, test } from "bun:test";
import {
  type Page, type PageGroup, type Project, type Tab, addPage, addTab, app, editPageGroup, groupName, isPageGroup, detachPages, groupPagesTogether, mergePages, migrate, movePage, movePageGroup,
  newPageGroup, pageRows, pageSeen, removePage, setApp, setPageInGroup, setTabsAt, setTabsFolded, showPage, ungroupPages,
} from "./state";

const space = () => ({ layout: "master", ratio: 0.55 });
const project = (tabs: Tab[]) =>
  ({ id: "tri", name: "tri", host: "local", path: "~", tabs, ws: 0, favs: [], spaces: [space(), space(), space(), space()] }) as unknown as Project;
const t = () => app.projects[0].tabs[0];
const pg = (id: string) => t().pages!.find((x) => x.id === id)!;
/** The order, with each grouped page as group:page. */
const order = () => t().pages!.map((p) => (p.group ? `${p.group}:${p.id}` : p.id)).join(" ");
const group = (id: string): PageGroup => ({ id, name: id.toUpperCase(), color: "blue" });

beforeEach(() => {
  setApp("settings", { modKey: "alt" });
  const pages: Page[] = [{ id: "a", url: "u", group: "g" }, { id: "b", url: "u", group: "g" }, { id: "c", url: "u" }, { id: "d", url: "u", group: "h" }, { id: "e", url: "u" }];
  setApp("projects", [project([{ id: "w", kind: "browser", space: 0, pages, page: "a", groups: [group("g"), group("h")] } as Tab])]);
});

describe("moving", () => {
  test("a page into a group, out of it, and to the end", () => {
    movePage("tri", "w", "c", { page: "a", after: true, group: "g" });
    expect(order()).toBe("g:a g:c g:b h:d e");
    movePage("tri", "w", "a", { page: "a", after: false });
    expect(order()).toBe("a g:c g:b h:d e");
    movePage("tri", "w", "a", { after: true });
    expect(order()).toBe("g:c g:b h:d e a");
  });

  test("a loose page can't split a group", () => {
    movePage("tri", "w", "e", { page: "a", after: true });
    expect(order()).toBe("g:a g:b e c h:d");
  });

  test("a group takes its last page with it when that page leaves", () => {
    movePage("tri", "w", "d", { page: "e", after: true });
    expect(order()).toBe("g:a g:b c e d");
    expect(t().groups!.map((g) => g.id)).toEqual(["g"]);
  });

  test("a whole group, but not beside its own page", () => {
    movePageGroup("tri", "w", "g", { page: "e", after: true });
    expect(order()).toBe("c h:d e g:a g:b");
    movePageGroup("tri", "w", "g", { page: "a", after: true });
    expect(order()).toBe("c h:d e g:a g:b");
  });
});

describe("grouping", () => {
  test("a new group takes the page out of its old one, in an unused colour", () => {
    const id = newPageGroup("tri", "w", "a");
    expect(order()).toBe(`g:b ${id}:a c h:d e`);
    expect(t().groups!.find((g) => g.id === id)!.color).toBe("red");
    expect(groupName(t(), t().groups!.find((g) => g.id === id)!)).toBe("1 tab");
  });

  test("a page held on a loose one makes a group there, leaving its old one", () => {
    const id = groupPagesTogether("tri", "w", "c", "d")!;
    expect(order()).toBe(`g:a g:b ${id}:c ${id}:d e`);
    expect(t().groups!.map((g) => g.id)).toEqual(["g", id]);
  });

  test("a page held on itself, a grouped one or one now closed changes nothing", () => {
    for (const [onto, page] of [["c", "c"], ["a", "c"], ["gone", "c"], ["c", "gone"]]) expect(groupPagesTogether("tri", "w", onto, page)).toBeUndefined();
    expect(order()).toBe("g:a g:b c h:d e");
    expect(t().groups!.length).toBe(2);
  });

  test("into a group is last in it, out of one is just after it", () => {
    setPageInGroup("tri", "w", "e", "g");
    expect(order()).toBe("g:a g:b g:e c h:d");
    setPageInGroup("tri", "w", "a", undefined);
    expect(order()).toBe("g:b g:e a c h:d");
  });

  test("ungrouping keeps the pages in place", () => {
    ungroupPages("tri", "w", "g");
    ungroupPages("tri", "w", "h");
    expect(order()).toBe("a b c d e");
    expect(t().groups).toBeUndefined();
  });

  test("a folded group shows only the page on screen", () => {
    editPageGroup("tri", "w", "g", { folded: true });
    expect(t().pages!.filter((p) => pageSeen(t(), p)).map((p) => p.id)).toEqual(["a", "c", "d", "e"]);
    showPage("tri", "w", "c");
    expect(t().pages!.filter((p) => pageSeen(t(), p)).map((p) => p.id)).toEqual(["c", "d", "e"]);
  });

  test("rows have each group once, where its pages are", () => {
    expect(pageRows(t()).map((r) => (isPageGroup(r) ? `[${r.id}]` : r.id))).toEqual(["[g]", "c", "[h]", "e"]);
  });
});

describe("opening and closing", () => {
  test("a page opened from a grouped one joins its group, after the ones it opened before", () => {
    const x = addPage("tri", "w", "u", { opener: "a" }), y = addPage("tri", "w", "u", { opener: "a" });
    expect(order()).toBe(`g:a g:${x} g:${y} g:b c h:d e`);
  });

  test("one it opened that has left the group doesn't pull the next one out", () => {
    const x = addPage("tri", "w", "u", { opener: "b" });
    setPageInGroup("tri", "w", x, undefined);
    const y = addPage("tri", "w", "u", { opener: "b" });
    expect(order()).toBe(`g:a g:b g:${y} ${x} c h:d e`);
  });

  test("a new page in a group is last in it; a plain one is last and loose", () => {
    const x = addPage("tri", "w", "", { group: "g", show: true });
    expect(order()).toBe(`g:a g:b g:${x} c h:d e`);
    expect(t().page).toBe(x);
    expect(pg(addPage("tri", "w", "")).group).toBeUndefined();
  });

  test("closing a group's last page closes the group", () => {
    removePage("tri", "w", "d");
    expect(t().groups!.map((g) => g.id)).toEqual(["g"]);
  });
});

describe("between windows", () => {
  const win = (id: string) => app.projects.flatMap((p) => p.tabs).find((x) => x.id === id);
  const ids = (id: string) => win(id)?.pages!.map((p) => (p.group ? `${p.group}:${p.id}` : p.id)).join(" ");
  const focus = () => app.projects[0].spaces[0].focus;
  beforeEach(() => {
    setApp("profiles", [{ id: "default", name: "D", icon: "user", color: "blue" }, { id: "work", name: "W", icon: "user", color: "red" }] as never);
    setApp("projects", 0, "tabs", (l) => [...l, { id: "v", kind: "browser", space: 0, pages: [{ id: "z", url: "u" }], page: "z" } as Tab]);
  });

  test("a page dragged out gets a focused window after its own, which shows the next page", () => {
    const id = detachPages("tri", "w", { page: "a" })!;
    expect([ids("w"), t().page, ids(id), win(id)!.page]).toEqual(["g:b c h:d e", "b", "a", "a"]);
    expect(app.projects[0].tabs.map((x) => x.id)).toEqual(["w", id, "v"]);
    expect(focus()).toBe(id);
  });

  test("a group dragged out stays a group", () => {
    const id = detachPages("tri", "w", { group: "g" })!;
    expect([ids("w"), ids(id), win(id)!.groups!.length, t().groups!.length]).toEqual(["c h:d e", "g:a g:b", 1, 1]);
  });

  test("all a window has stays where it is", () => {
    expect(detachPages("tri", "v", { page: "z" })).toBeUndefined();
    expect(ids("v")).toBe("z");
  });

  test("a window's last page merges at its spot, in that group, and the window closes", () => {
    expect(mergePages("v", { page: "z" }, "w", { page: "a", after: true, group: "g" })).toBe(true);
    expect([ids("w"), t().page, win("v")]).toEqual(["g:a g:z g:b c h:d e", "z", undefined]);
    expect(focus()).toBe("w");
  });

  test("a group merges whole", () => {
    mergePages("w", { group: "g" }, "v", { page: "z", after: false });
    expect([ids("v"), win("v")!.groups!.map((g) => g.id), ids("w")]).toEqual(["g:a g:b z", ["g"], "c h:d e"]);
  });

  test("out and back is as it was, but for the group", () => {
    const id = detachPages("tri", "w", { page: "c" })!;
    mergePages(id, { page: "c" }, "w", { page: "b", after: true });
    expect([ids("w"), win(id)]).toEqual(["g:a g:b c h:d e", undefined]);
  });

  test("a page keeps its profile", () => {
    setApp("projects", 0, "tabs", 1, "profile", "work");
    mergePages("v", { page: "z" }, "w");
    expect([pg("z").profile, t().profileScope, pg("a").profile]).toEqual(["work", "page", undefined]);
    const id = detachPages("tri", "w", { page: "z" })!;
    expect([win(id)!.profile, win(id)!.pages![0].profile]).toEqual(["work", undefined]);
  });

  test("a page only its own host answers can't go to another host's project", () => {
    setApp("projects", (l) => [...l, { ...project([{ id: "r", kind: "browser", space: 0, pages: [{ id: "q", url: "http://localhost:3000" }, { id: "k", url: "https://x.dev" }], page: "q" } as Tab]), id: "far", host: "box" }]);
    expect(mergePages("r", { page: "q" }, "w")).toBe(false);
    expect(ids("r")).toBe("q k");
    expect(mergePages("r", { page: "k" }, "w")).toBe(true);
  });
});

describe("the window", () => {
  test("side tabs, folded, and back leave nothing behind", () => {
    setTabsAt("tri", "w", true);
    setTabsFolded("tri", "w", true);
    expect([t().tabsAt, t().tabsFolded]).toEqual(["side", true]);
    setTabsAt("tri", "w", false);
    setTabsFolded("tri", "w", false);
    expect("tabsAt" in t() || "tabsFolded" in t()).toBe(false);
  });

  test("the setting is for new windows", () => {
    setApp("settings", "sideTabs", true);
    const id = addTab("tri", "browser");
    expect(app.projects[0].tabs.find((x) => x.id === id)!.tabsAt).toBe("side");
    expect(t().tabsAt).toBeUndefined();
  });

  test("a saved window is put right on load", () => {
    const pages = [{ id: "a", url: "", group: "g" }, { id: "b", url: "", group: "gone" }, { id: "c", url: "", group: "g" }];
    const p = migrate({ projects: [{ id: "x", name: "x", path: "~", tabs: [{ id: "w", kind: "browser", pages, page: "a", groups: [group("g"), group("empty")] }] }] });
    const w = p.projects[0].tabs[0];
    expect(w.pages!.map((x) => [x.id, x.group])).toEqual([["a", "g"], ["c", "g"], ["b", undefined]]);
    expect(w.groups!.map((g) => g.id)).toEqual(["g"]);
  });
});
