// bun test: the usage popover's verdict and forecast (src/modules/usage/verdict.ts).

import { describe, expect, test } from "bun:test";
import { runsOutAt, verdict } from "./verdict";

const H = 3_600_000;
const now = Date.parse("2026-11-11T12:00:00Z");
const w = (percent: number, resetInH: number | null) => ({ percent, resetsAt: resetInH === null ? null : new Date(now + resetInH * H).toISOString() });

describe("runsOutAt", () => {
  test("projects the week's rate so far to 100%", () => {
    // 2 days in (resets in 120h), 50% used: 25%/day, so the other 50% takes 2 more days.
    expect(runsOutAt(w(50, 120), now)).toBe(now + 48 * H);
  });

  test("nothing when it lasts until the reset", () => {
    expect(runsOutAt(w(20, 120), now)).toBeUndefined();
  });

  test("nothing too early in the week, without a reset time, or at 0% or 100%", () => {
    expect(runsOutAt(w(30, 165), now)).toBeUndefined(); // 3h in
    expect(runsOutAt(w(50, null), now)).toBeUndefined();
    expect(runsOutAt(w(0, 120), now)).toBeUndefined();
    expect(runsOutAt(w(100, 120), now)).toBeUndefined();
  });
});

describe("verdict", () => {
  test("a session at or near its limit comes first", () => {
    expect(verdict(w(100, 1), w(10, 120), undefined, now)).toMatchObject({ level: "bad", badge: "Session limit reached" });
    expect(verdict(w(92, 1), w(10, 120), undefined, now)).toMatchObject({ level: "bad", badge: "Session almost out", headline: "8% of this session left" });
  });

  test("a used-up week", () => {
    expect(verdict(w(10, 1), w(100, 20), undefined, now)).toMatchObject({ level: "bad", badge: "Week limit reached" });
  });

  test("on pace against the target, and the week lasts", () => {
    // 2 days in, 26% used, target 28%.
    expect(verdict(w(40, 2), w(26, 120), 28, now)).toEqual({ level: "ok", badge: "On pace", headline: "At this rate the week lasts until it resets" });
  });

  test("ahead of the target: warn, then bad past 10%", () => {
    expect(verdict(w(40, 2), w(26, 120), 20, now)).toMatchObject({ level: "warn", badge: "6% ahead of target" });
    expect(verdict(w(40, 2), w(26, 120), 12, now)).toMatchObject({ level: "bad", badge: "14% ahead of target" });
  });

  test("running out before the reset is a warning at least, with the forecast", () => {
    const v = verdict(w(40, 2), w(50, 120), 50, now);
    expect(v).toMatchObject({ level: "warn", badge: "On pace", headline: "At this rate the week runs out {runsOut}", runsOut: now + 48 * H });
    expect(verdict(w(40, 2), w(50, 120), undefined, now)).toMatchObject({ level: "warn", badge: "Week running fast" });
  });

  test("under the target", () => {
    expect(verdict(w(10, 2), w(10, 120), 28, now)).toMatchObject({ level: "ok", badge: "18% under target" });
  });
});
