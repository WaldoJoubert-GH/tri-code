// The daily target warning: whether the week is near or past where its daily target puts it by now,
// and whether that calls for a warning. One warning when the week moves into near, one more into
// past; none after Not today, until the next day of the week. Chosen from
// design/target-warning-prototype.html (variant B). The rules are pure (warn.test.ts); what was
// warned about is kept in localStorage, so a restart doesn't warn again.

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

/** Within this many % under the target counts as near it. */
export const NEAR = 5;

export type TargetState = "under" | "near" | "past";
const RANK: Record<TargetState, number> = { under: 0, near: 1, past: 2 };

/** Where the week is against its target by now (% of the week). Undefined without a target. */
export function targetState(week: number, target: number | undefined, near = NEAR): TargetState | undefined {
  if (target === undefined) return undefined;
  const d = week - target;
  return d > 0 ? "past" : d >= -near ? "near" : "under";
}

/** The day of the week a warning belongs to, as the target counts days: the week (by its reset) and
 *  the day in it, from the week's start. Undefined without a reset time. */
export function dayKey(resetsAt: string | null, now: number): string | undefined {
  const reset = resetsAt ? Date.parse(resetsAt) : NaN;
  if (Number.isNaN(reset)) return undefined;
  const day = Math.min(6, Math.max(0, Math.floor((WEEK_MS - (reset - now)) / DAY_MS)));
  return `${reset}:${day}`;
}

/** What was warned about on a day: the worst state warned of, and whether Not today was pressed. */
export type Seen = { day: string; warned?: Exclude<TargetState, "under">; dismissed?: true };

/** Whether `state` on `day` calls for a warning, given what was `seen`, and what is seen after it. */
export function shouldWarn(state: TargetState, day: string, seen: Seen | undefined): { warn: boolean; seen: Seen } {
  const today: Seen = seen?.day === day ? seen : { day };
  if (state === "under" || today.dismissed || RANK[state] <= RANK[today.warned ?? "under"]) return { warn: false, seen: today };
  return { warn: true, seen: { ...today, warned: state } };
}

const KEY = "tri.usage.targetWarn";

export function loadSeen(): Seen | undefined {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null") ?? undefined;
  } catch {
    return undefined;
  }
}

export function saveSeen(seen: Seen) {
  localStorage.setItem(KEY, JSON.stringify(seen));
}
