// Where a page or a Page Group dragged in a browser window's tabs would land. The same down the side
// and along the title bar: rows are measured along the list's own direction.

import { type PageSpot, type Tab, groupPages } from "../../shared/state/state";

/** One row of the list, from `a` to `b`: a page's tab, a group's header, or the New tab row at a group's end. */
export type DropRow = { kind: "page" | "head" | "new"; id: string; group?: string; a: number; b: number };
/** Beside `page` (at the end without one) and in `group`; the line is drawn at row `row`'s start or `end`. */
export type Drop = PageSpot & { group?: string; row: number; end: boolean };

/** Where a page dropped at `at` goes. Past the last row it is loose, at the end. */
export function dropPage(t: Tab, rows: DropRow[], at: number): Drop {
  for (const [row, r] of rows.entries()) {
    if (at > r.b) continue;
    const early = at < (r.a + r.b) / 2;
    if (r.kind === "page") return { page: r.id, after: !early, group: r.group, row, end: !early };
    const pages = groupPages(t, r.id), first = pages[0]?.id, last = pages.at(-1)?.id;
    if (r.kind === "new") return { page: last, after: true, group: r.id, row, end: false };
    if (early) return { page: first, after: false, row, end: false };
    const folded = t.groups?.find((g) => g.id === r.id)?.folded;
    return folded ? { page: last, after: true, group: r.id, row, end: true } : { page: first, after: false, group: r.id, row, end: true };
  }
  return { after: true, row: rows.length - 1, end: true };
}

/** The loose page whose middle `at` is on: held there, the dragged page makes a group with it. */
export function dropOnto(rows: DropRow[], at: number, pageId: string): string | undefined {
  return rows.find((r) => {
    const edge = (r.b - r.a) / 5;
    return r.kind === "page" && !r.group && r.id !== pageId && at >= r.a + edge && at <= r.b - edge;
  })?.id;
}

/** Where a whole group dropped at `at` goes: between the other groups and the loose pages, never into one. */
export function dropGroup(t: Tab, rows: DropRow[], at: number): Drop {
  for (let i = 0; i < rows.length; ) {
    const g = rows[i].group;
    let j = i;
    while (g && rows[j + 1]?.group === g) j++;
    const ids = g ? groupPages(t, g).map((p) => p.id) : [rows[i].id];
    if (at < (rows[i].a + rows[j].b) / 2) return { page: ids[0], after: false, row: i, end: false };
    if (at < rows[j].b) return { page: ids.at(-1), after: true, row: j, end: true };
    i = j + 1;
  }
  return { after: true, row: rows.length - 1, end: true };
}
