// Window Names: what a terminal window is called once it has a name of its own (`Tab.label`). New
// windows of a named Command take the first name of one shared list that no window of the project
// has; the user can rename any terminal window from its title bar. A name is a label only: the
// window's Command and its launch command stay. Chosen from design/agent-names.html (title B, list A).
// Pure, for bun test.

/** claude or pi as a command, before either has said anything. */
export const AGENT_CLI = /^(claude|pi)(\.cmd|\.exe)?(\s|$)/;

/** The list until Settings › Agents changes it. */
export const AGENT_NAMES = ["Ada", "Grace", "Linus", "Hedy", "Alan", "Marie", "Edsger", "Barbara"];

/** Longest window name kept. */
export const WINDOW_NAME_MAX = 32;

/** Whether a Command's new windows take a name from the list: its tick in Settings › Agents, else
 *  on for claude and pi and off for the rest (shells, dev servers, web apps). */
export const namesWindows = (a: { id: string; command: string; url?: string }, ticks?: Record<string, boolean>) =>
  ticks?.[a.id] ?? (a.url === undefined && AGENT_CLI.test(a.command.trim()));

/** The first name in `list` that no name in `taken` is (case aside). With every one taken, the
 *  Command's own name, numbered from `count + 1` once it has windows: `claude 4`. */
export function pickName(list: readonly string[], taken: readonly string[], base: string, count: number): string {
  const t = new Set(taken.map((n) => n.toLowerCase()));
  const free = list.find((n) => !t.has(n.toLowerCase()));
  if (free) return free;
  if (!count && !t.has(base.toLowerCase())) return base;
  for (let i = Math.max(2, count + 1); ; i++) if (!t.has(`${base} ${i}`.toLowerCase())) return `${base} ${i}`;
}

/** A list as typed in Settings: commas or new lines between names, blanks and repeats dropped. */
export function parseNames(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/[,\n]+/)) {
    const n = raw.trim().slice(0, WINDOW_NAME_MAX);
    if (n && !out.some((o) => o.toLowerCase() === n.toLowerCase())) out.push(n);
  }
  return out;
}
