// Names and choices for transfers.ts, kept free of the app's state so bun can test them.

/** `name` with the first free number: "a.png" → "a (1).png". A folder's or dotfile's dot is no extension. */
export function numbered(name: string, taken: ReadonlySet<string>, dir: boolean): string {
  const dot = dir ? -1 : name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let i = 1; ; i++) {
    const next = `${stem} (${i})${ext}`;
    if (!taken.has(next)) return next;
  }
}

/** Whether git ignores something inside the folder `path`, but not the folder itself: a download then asks. */
export function holdsIgnored(ignored: ReadonlySet<string>, path: string): boolean {
  const at = path.replace(/\\/g, "/").replace(/\/+$/, "");
  for (let p = at; p.includes("/"); p = p.slice(0, p.lastIndexOf("/"))) if (ignored.has(p)) return false;
  for (const i of ignored) if (i.startsWith(`${at}/`)) return true;
  return false;
}

/** `name` inside a folder of this machine, with the separator the folder's path uses. */
export const localJoin = (dir: string, name: string) => {
  const sep = dir.includes("\\") ? "\\" : "/";
  return dir.endsWith(sep) ? dir + name : dir + sep + name;
};
