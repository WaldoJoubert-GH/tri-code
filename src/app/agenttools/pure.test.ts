import { describe, expect, test } from "bun:test";
import { RISKY, absolutePath, byName, findBySlug, isAmbiguous, offOf, setTool, toolOn } from "./pure";

describe("tool switches", () => {
  test("tools are on and risky commands off until changed", () => {
    expect(toolOn(undefined, "send")).toBe(true);
    expect(toolOn(undefined, RISKY)).toBe(false);
    expect(toolOn({ send: false }, "send")).toBe(false);
  });

  test("only switches away from their default are kept", () => {
    expect(setTool(undefined, "send", false)).toEqual({ send: false });
    expect(setTool({ send: false }, "send", true)).toBeUndefined();
    expect(setTool(undefined, RISKY, true)).toEqual({ [RISKY]: true });
    expect(setTool({ [RISKY]: true }, RISKY, false)).toBeUndefined();
  });

  test("the off list is every name that isn't on", () => {
    expect(offOf({ read: false }, ["read", "send", RISKY])).toEqual(["read", RISKY]);
  });
});

describe("finding an issue", () => {
  const slugs = ["TRI-12", "#7", "lo-3", "#12"];
  const find = (w: string) => findBySlug(slugs, (s) => s, w);

  test("by its slug, any case, with or without #", () => {
    expect(find("tri-12")).toBe("TRI-12");
    expect(find("7")).toBe("#7");
    expect(find("#7")).toBe("#7");
    expect(find("LO-3")).toBe("lo-3");
  });

  test("a bare number two sources share is a question", () => {
    const r = find("12");
    expect(isAmbiguous(r) && r.ambiguous).toEqual(["TRI-12", "#12"]);
  });

  test("a number that only ends another doesn't match it", () => {
    expect(find("2")).toBeUndefined();
    expect(find("")).toBeUndefined();
  });
});

test("names match by id or name", () => {
  const states = [{ id: "todo", name: "Todo" }, { id: "s2", name: "In Progress" }];
  expect(byName(states, "in progress")?.id).toBe("s2");
  expect(byName(states, "TODO")?.id).toBe("todo");
  expect(byName(states, "done")).toBeUndefined();
});

test("relative paths are made absolute in the project", () => {
  expect(absolutePath("C:/p/tri/", "src/a.ts")).toBe("C:/p/tri/src/a.ts");
  expect(absolutePath("/home/me/x", "./a.ts")).toBe("/home/me/x/a.ts");
  expect(absolutePath("C:/p/tri", "D:\\other\\b.ts")).toBe("D:/other/b.ts");
  expect(absolutePath("/home/me/x", "/etc/hosts")).toBe("/etc/hosts");
});
