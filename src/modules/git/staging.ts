// What ticking a file does to the lists before git has answered: the row moves at once, and the status
// read after `git add` replaces the guess (or puts the row back when git refused). Pure, for bun test.

import type { Change } from "./git";

type Lines = [number, number] | undefined;
const plus = (a: Lines, b: Lines): Lines => (a && b ? [a[0] + b[0], a[1] + b[1]] : a ?? b);

/** `files` with `paths` moved to the staged (or unstaged) list. A staged rename splits in two when
 *  unstaged, which only git can work out, so it stays until the status is read. */
export function moved(files: Change[], paths: string[], staged: boolean): Change[] {
  const set = new Set(paths);
  return files.map((c): Change => {
    if (!set.has(c.path)) return c;
    if (staged) {
      if (c.x === "?") return { ...c, x: "A", y: "." };
      if (c.x === "U" || c.y === "U") return { ...c, x: "M", y: "." };
      if (c.y === ".") return c;
      return { ...c, x: c.x === "." || c.y === "D" ? c.y : c.x, y: ".", index: plus(c.index, c.work), work: undefined };
    }
    if ("?.URC".includes(c.x)) return c;
    if (c.x === "A") return { ...c, x: "?", y: "?", index: undefined, work: undefined };
    return { ...c, x: ".", y: c.y === "." ? c.x : c.y, index: undefined, work: plus(c.index, c.work) };
  });
}
