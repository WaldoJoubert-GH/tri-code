// bun test: the names transfers give files kept beside one already there, and when a download asks about ignored files.

import { expect, test } from "bun:test";
import { holdsIgnored, localJoin, numbered } from "./transfernames";

test("a kept file gets the first free number before its extension", () => {
  expect(numbered("a.png", new Set(["a.png"]), false)).toBe("a (1).png");
  expect(numbered("a.png", new Set(["a.png", "a (1).png"]), false)).toBe("a (2).png");
  expect(numbered("x.tar.gz", new Set(), false)).toBe("x.tar (1).gz");
  expect(numbered(".env", new Set([".env"]), false)).toBe(".env (1)");
  expect(numbered("v1.2", new Set(["v1.2"]), true)).toBe("v1.2 (1)");
});

test("a download asks only when git ignores something inside the folder", () => {
  const ignored = new Set(["/srv/app/api/node_modules", "/srv/app/dist"]);
  expect(holdsIgnored(ignored, "/srv/app/api")).toBe(true);
  expect(holdsIgnored(ignored, "/srv/app/")).toBe(true);
  expect(holdsIgnored(ignored, "/srv/app/src")).toBe(false);
  // Asked for by name: it comes whole.
  expect(holdsIgnored(ignored, "/srv/app/dist")).toBe(false);
  expect(holdsIgnored(ignored, "/srv/app/api/node_modules/x")).toBe(false);
  expect(holdsIgnored(new Set(["/srv/app/api-old"]), "/srv/app/api")).toBe(false);
});

test("local paths keep their separator", () => {
  expect(localJoin("C:\\Users\\me\\Downloads", "api")).toBe("C:\\Users\\me\\Downloads\\api");
  expect(localJoin("D:\\", "api")).toBe("D:\\api");
  expect(localJoin("/home/me", "api")).toBe("/home/me/api");
});
