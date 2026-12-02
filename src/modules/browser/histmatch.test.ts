import { expect, test } from "bun:test";
import { KEEP_MS, type Visit, addVisit, cleanUrl, completion, openableOn, patchVisit, prune, removeVisit, suggest } from "./histmatch";

const NOW = 1_800_000_000_000;
const visit = (url: string, title = "", more: Partial<Visit> = {}): Visit => ({ url, title, n: 1, at: NOW - 1000, projects: [], ...more });
const ask = (q: string, visits: Visit[], more = {}) =>
  suggest({ q, visits, favs: [], project: "p", now: NOW, target: `https://search/?q=${q}`, isSearch: true, complete: true, ...more });

test("only pages are kept, without the sign-in in their address", () => {
  expect(cleanUrl("https://me:secret@a.com/x")).toBe("https://a.com/x");
  for (const u of ["about:blank", "data:text/html,x", "nonsense", `https://a.com/${"x".repeat(2100)}`]) expect(cleanUrl(u)).toBe("");
});

test("a page opened again moves up and counts", () => {
  let l = addVisit([], { url: "https://a.com/", title: "A", project: "p" }, NOW);
  l = addVisit(l, { url: "https://b.com/", title: "B", project: "p" }, NOW + 1);
  l = addVisit(l, { url: "https://a.com/", title: "", project: "q" }, NOW + 2);
  expect(l.map((v) => [v.url, v.title, v.n])).toEqual([["https://a.com/", "A", 2], ["https://b.com/", "B", 1]]);
  expect(l[0].projects).toEqual(["p", "q"]);
});

test("the same localhost address on two hosts is two pages", () => {
  let l = addVisit([], { url: "http://localhost:5173/", title: "here", host: "local", project: "p" }, NOW);
  l = addVisit(l, { url: "http://localhost:5173/", title: "there", host: "dev", project: "q" }, NOW);
  expect(l.length).toBe(2);
  expect(openableOn(l, "dev").map((v) => v.title)).toEqual(["there"]);
  l = patchVisit(l, "http://localhost:5173/", "dev", { title: "new" });
  expect(l.map((v) => v.title)).toEqual(["new", "here"]);
  expect(removeVisit(l, l[0]).map((v) => v.title)).toEqual(["here"]);
});

test("old visits are dropped", () => {
  expect(prune([visit("https://a.com/"), visit("https://b.com/", "", { at: NOW - KEEP_MS })], NOW).length).toBe(1);
});

test("an address is finished one step at a time", () => {
  const u = "https://www.github.com/acme/shop?tab=1";
  expect(completion("git", u)).toEqual({ text: "github.com", url: "https://www.github.com/" });
  expect(completion("github.com/ac", u)?.text).toBe("github.com/acme");
  expect(completion("github.com/acme/s", u)?.text).toBe("github.com/acme/shop");
  for (const q of ["github.com", "github.com/acme", "git hub", "https://git", "lab"]) {
    expect(completion(q, u)).toBeNull();
  }
});

test("an address that ends in a slash is not made longer", () => {
  expect(completion("github.com/", "https://github.com/acme")).toBeNull();
});

test("the finished address is the first row, then what was typed", () => {
  const r = ask("git", [visit("https://github.com/acme", "acme")]);
  expect(r.text).toBe("github.com");
  expect(r.rows.map((x) => [x.kind, x.url])).toEqual([["go", "https://github.com/"], ["search", "https://search/?q=git"], ["hist", "https://github.com/acme"]]);
});

test("a page at the finished address is listed once", () => {
  const r = ask("git", [visit("https://github.com/", "GitHub")]);
  expect(r.rows.map((x) => x.kind)).toEqual(["hist", "search"]);
});

test("while deleting, what is typed comes first", () => {
  const r = ask("git", [visit("https://github.com/", "GitHub")], { complete: false });
  expect(r.text).toBeUndefined();
  expect(r.rows[0].kind).toBe("search");
});

test("every word must match, in the title or the address", () => {
  const v = [visit("https://docs.solidjs.com/stores", "Stores"), visit("https://other.com/", "Solid things")];
  expect(ask("solid store", v).rows.slice(1).map((x) => x.url)).toEqual(["https://docs.solidjs.com/stores"]);
});

test("a favourite comes before a page that fits as well, and is not listed twice", () => {
  const v = [visit("https://x.com/board-a", "Board"), visit("https://y.com/board-b", "Board")];
  const r = ask("board", v, { favs: [{ url: "https://y.com/board-b", name: "Board" }] });
  expect(r.rows.map((x) => x.kind)).toEqual(["search", "fav", "hist"]);
});

test("nothing typed lists favourites, then recent pages", () => {
  const r = ask("", [visit("https://a.com/"), visit("https://b.com/")], { favs: [{ url: "https://b.com/", name: "B" }] });
  expect(r.rows.map((x) => [x.kind, x.url])).toEqual([["fav", "https://b.com/"], ["hist", "https://a.com/"]]);
});
