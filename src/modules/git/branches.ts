// The branch menu's rows: which branches it lists, in what order, and what picking one does.
// Pure, so bun test can run it; the menu is BranchMenu.tsx.

/** git/mod.rs `Branch`: `remote` when only that remote has it, `at` its last commit in unix seconds. */
export type BranchRef = { name: string; remote: string | null; at: number };
/** git/mod.rs `Worktree`: a folder with a branch checked out. */
export type Checkout = { path: string; branch: string | null; main: boolean; prunable: boolean };
/** `local` and `remote` switch this folder; `elsewhere` is checked out in the folder `path`, which git
 *  won't do twice, so picking it goes there; `new` is made from the current branch. */
export type BranchRow = { kind: "local" | "elsewhere" | "remote" | "new"; name: string; at: number; remote?: string; path?: string };

const ORDER: BranchRow["kind"][] = ["local", "elsewhere", "remote", "new"];

/** The typed text as a new branch's name: git allows no spaces in one, and says what else is wrong. */
export const typedName = (query: string) => query.trim().replace(/\s+/g, "-");

/** The branches matching `query`, by kind and then the last committed to first, without the current
 *  one; then a row that makes the typed one, unless a branch has that name in any case (on Windows
 *  and macOS two such names are one file). */
export function branchRows(branches: BranchRef[], checkouts: Checkout[], current: string | null, query: string): BranchRow[] {
  const q = typedName(query).toLowerCase();
  const held = new Map(checkouts.flatMap((c) => (c.branch && !c.prunable ? [[c.branch, c.path] as const] : [])));
  const rows = branches
    .filter((b) => b.name !== current && b.name.toLowerCase().includes(q))
    .map((b): BranchRow => {
      if (b.remote) return { kind: "remote", name: b.name, at: b.at, remote: b.remote };
      const path = held.get(b.name);
      return path ? { kind: "elsewhere", name: b.name, at: b.at, path } : { kind: "local", name: b.name, at: b.at };
    })
    .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || b.at - a.at || a.name.localeCompare(b.name));
  const taken = q === current?.toLowerCase() || branches.some((b) => b.name.toLowerCase() === q);
  return q && !taken ? [...rows, { kind: "new", name: typedName(query), at: 0 }] : rows;
}
