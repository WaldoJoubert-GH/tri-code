// The parts of agent tools (agenttools.ts) that need no app: which tools are on, which palette Commands
// count as risky, and finding an issue by what an agent calls it. Pure, for bun test.

/** Palette Commands that destroy or restart something, or act on the user's own window: run_command
 *  refuses them unless the user switches on Risky Commands. close_window closes an agent's own windows. */
export const RISKY_COMMANDS = new Set(["close", "remove-worktree", "update", "config-import"]);

/** The switch for RISKY_COMMANDS: a key in `agentTools` like a tool's name, though no tool is called that. */
export const RISKY = "risky_commands";

/** Switches that start off: everything else is on until the user turns it off. */
export const OFF_BY_DEFAULT = new Set([RISKY]);

/** Whether `name` is on, from the user's changed switches. */
export const toolOn = (changed: Record<string, boolean> | undefined, name: string) => changed?.[name] ?? !OFF_BY_DEFAULT.has(name);

/** The switches to keep after setting `name` to `on`: only those that differ from their default. */
export function setTool(changed: Record<string, boolean> | undefined, name: string, on: boolean): Record<string, boolean> | undefined {
  const next = { ...changed };
  if (on === !OFF_BY_DEFAULT.has(name)) delete next[name];
  else next[name] = on;
  return Object.keys(next).length ? next : undefined;
}

/** Every switch that is off, of `names`: what Rust leaves out of the tool list and refuses. */
export const offOf = (changed: Record<string, boolean> | undefined, names: readonly string[]) => names.filter((n) => !toolOn(changed, n));

const bare = (s: string) => s.trim().toLowerCase().replace(/^#/, "");

/**
 * The item an agent means by `want`: its slug (`TRI-12`, `#12`, `lo-3`), any case, with or without `#`.
 * A bare number is the one item whose slug ends in it; two such items (Plane's TRI-12 and GitHub's #12)
 * are a question for the agent, not a guess.
 */
export function findBySlug<T>(items: readonly T[], slug: (t: T) => string, want: string): T | { ambiguous: string[] } | undefined {
  const w = bare(want);
  if (!w) return undefined;
  if (!/^\d+$/.test(w)) return items.find((t) => bare(slug(t)) === w);
  const ends = items.filter((t) => new RegExp(`(^|[^0-9])${w}$`).test(bare(slug(t))));
  if (ends.length > 1) return { ambiguous: ends.map(slug) };
  return ends[0];
}

export const isAmbiguous = (r: unknown): r is { ambiguous: string[] } => !!r && typeof r === "object" && "ambiguous" in r;

/** A name the agent wrote matched to one of `items` by id or name, any case. */
export function byName<T extends { id: string; name: string }>(items: readonly T[], want: string): T | undefined {
  const w = want.trim().toLowerCase();
  return items.find((t) => t.id.toLowerCase() === w) ?? items.find((t) => t.name.trim().toLowerCase() === w);
}

/** A path the agent wrote, made absolute against the project's folder unless it already is. */
export function absolutePath(projectPath: string, path: string): string {
  const p = path.trim().replace(/\\/g, "/");
  if (/^([a-z]:\/|\/|~\/)/i.test(p)) return p;
  return `${projectPath.replace(/[\\/]+$/, "")}/${p.replace(/^\.\//, "")}`;
}
