// bun test: the daily target warning's rules (src/modules/usage/warn.ts).

import { describe, expect, test } from "bun:test";
import { dayKey, shouldWarn, targetState } from "./warn";

const H = 3_600_000;
const now = Date.parse("2026-11-11T12:00:00Z");
const resetIn = (h: number) => new Date(now + h * H).toISOString();

describe("targetState", () => {
  test("none without a target", () => {
    expect(targetState(50, undefined)).toBeUndefined();
  });
  test("under, near within 5%, past above", () => {
    expect(targetState(50, 56)).toBe("under");
    expect(targetState(51, 56)).toBe("near");
    expect(targetState(56, 56)).toBe("near");
    expect(targetState(57, 56)).toBe("past");
  });
});

describe("dayKey", () => {
  test("counts days from the week's start, as the target does", () => {
    // Resets in 4d 11h: 2d 13h into the week, so day index 2.
    expect(dayKey(resetIn(107), now)).toBe(`${now + 107 * H}:2`);
    expect(dayKey(resetIn(107), now + 12 * H)).toBe(`${now + 107 * H}:3`);
  });
  test("none without a reset time", () => {
    expect(dayKey(null, now)).toBeUndefined();
  });
});

describe("shouldWarn", () => {
  test("once into near, once more into past, not again", () => {
    let r = shouldWarn("near", "d1", undefined);
    expect(r.warn).toBe(true);
    r = shouldWarn("near", "d1", r.seen);
    expect(r.warn).toBe(false);
    r = shouldWarn("past", "d1", r.seen);
    expect(r.warn).toBe(true);
    expect(shouldWarn("past", "d1", r.seen).warn).toBe(false);
    // Back to near the same day (a target raised) is no news.
    expect(shouldWarn("near", "d1", r.seen).warn).toBe(false);
  });

  test("straight to past warns once", () => {
    const r = shouldWarn("past", "d1", undefined);
    expect(r).toEqual({ warn: true, seen: { day: "d1", warned: "past" } });
    expect(shouldWarn("near", "d1", r.seen).warn).toBe(false);
  });

  test("never under", () => {
    expect(shouldWarn("under", "d1", undefined).warn).toBe(false);
  });

  test("Not today holds for the day, and a new day starts over", () => {
    const dismissed = { day: "d1", warned: "near" as const, dismissed: true as const };
    expect(shouldWarn("past", "d1", dismissed).warn).toBe(false);
    expect(shouldWarn("near", "d2", dismissed)).toEqual({ warn: true, seen: { day: "d2", warned: "near" } });
  });
});
