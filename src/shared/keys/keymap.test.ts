// bun test: which window action a pressed chord runs (src/shared/keys/keymap.ts).

import { describe, expect, test } from "bun:test";
import { ACTIONS, actionFor, chordText } from "./keymap";

const press = (code: string, mods: Partial<KeyboardEvent> = {}) =>
  ({ code, altKey: true, ctrlKey: false, shiftKey: false, metaKey: false, ...mods }) as KeyboardEvent;

describe("the Keymap", () => {
  test("a digit goes to a workspace, Shift takes the window along, Ctrl+Shift only sends it", () => {
    for (const i of [1, 2, 3, 4, 5, 6]) {
      expect(actionFor(press(`Digit${i}`))).toBe(`ws-${i}`);
      expect(actionFor(press(`Digit${i}`, { shiftKey: true }))).toBe(`move-${i}`);
      expect(actionFor(press(`Digit${i}`, { shiftKey: true, ctrlKey: true }))).toBe(`send-${i}`);
    }
  });

  test("no two window actions share a default key", () => {
    const keys = ACTIONS.filter((a) => !a.text).flatMap((a) => a.def.map(chordText));
    expect(keys.filter((x, i) => keys.indexOf(x) !== i)).toEqual([]);
  });
});
