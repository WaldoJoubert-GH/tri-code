// The usage popover's headline: one coloured verdict on the limits, and when the week runs out
// at the rate it has been used so far. Pure, so it is tested without the app (verdict.test.ts).

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
/** Under this much of the week gone, the rate so far says too little to forecast from. */
const MIN_ELAPSED_MS = 6 * 3_600_000;

export type Level = "ok" | "warn" | "bad";
type Window = { percent: number; resetsAt: string | null };

/** When the weekly limit reaches 100% at the rate it has been used since the week began, in epoch
 *  ms, if that is before it resets. Undefined when it lasts the week, is already used up, or it is
 *  too early in the week (or there's no reset time) to say. */
export function runsOutAt(week: Window, now: number): number | undefined {
  const reset = week.resetsAt ? Date.parse(week.resetsAt) : NaN;
  if (Number.isNaN(reset) || week.percent <= 0 || week.percent >= 100) return undefined;
  const elapsed = WEEK_MS - (reset - now);
  if (elapsed < MIN_ELAPSED_MS) return undefined;
  const at = now + ((100 - week.percent) / week.percent) * elapsed;
  return at < reset ? at : undefined;
}

export type Verdict = {
  level: Level;
  /** A few words, shown as the badge: "On pace", "6% ahead of target", "Session almost out". */
  badge: string;
  /** What it means, as a sentence. `{runsOut}` stands for the forecast time, formatted by the caller. */
  headline: string;
  /** The forecast the headline names, epoch ms. */
  runsOut?: number;
};

/** The headline for the limits, from the most pressing down: a session at its limit or nearly, the
 *  week at its limit, the week on course to run out before it resets, else the week lasts. The level
 *  colours it; how far the week is from the daily target (`target`, % of the week by now) adds to it. */
export function verdict(session: Window | null, week: Window | null, target: number | undefined, now: number): Verdict {
  const s = session?.percent ?? 0;
  if (s >= 100) return { level: "bad", badge: "Session limit reached", headline: "This session is used up until it resets" };
  if (s >= 90) return { level: "bad", badge: "Session almost out", headline: `${Math.max(0, Math.round(100 - s))}% of this session left` };
  if (!week) return { level: s >= 70 ? "warn" : "ok", badge: "Session", headline: `${Math.round(s)}% of this session used` };
  if (week.percent >= 100) return { level: "bad", badge: "Week limit reached", headline: "This week's limit is used up until it resets" };

  const delta = target === undefined ? undefined : Math.round(week.percent - target);
  const pace: { level: Level; badge: string } =
    delta === undefined ? { level: "ok", badge: "This week" }
    : delta > 10 ? { level: "bad", badge: `${delta}% ahead of target` }
    : delta > 2 ? { level: "warn", badge: `${delta}% ahead of target` }
    : delta < -2 ? { level: "ok", badge: `${-delta}% under target` }
    : { level: "ok", badge: "On pace" };

  const runsOut = runsOutAt(week, now);
  if (runsOut !== undefined) {
    // Running out early is a warning at least, whatever the target says.
    const level: Level = pace.level === "ok" ? "warn" : pace.level;
    return { level, badge: delta === undefined ? "Week running fast" : pace.badge, headline: "At this rate the week runs out {runsOut}", runsOut };
  }
  return { ...pace, level: week.percent >= 90 ? "bad" : pace.level, headline: "At this rate the week lasts until it resets" };
}
