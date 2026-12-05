// bun test: themes and how the theme settings resolve (themes.ts).

import { describe, expect, test } from "bun:test";
import { THEMES, THEME_VARS, duskOf, followsSystem, mix, resolveTheme, termColorsOf, themeById, tokensOf } from "./themes";

describe("resolveTheme", () => {
  test("unset follows the OS with tri-code Light and Dark", () => {
    expect(resolveTheme({}, false).id).toBe("tri-light");
    expect(resolveTheme({}, true).id).toBe("tri-dark");
  });

  test("the old light and dark values are the tri-code themes", () => {
    expect(resolveTheme({ theme: "light" }, true).id).toBe("tri-light");
    expect(resolveTheme({ theme: "dark" }, false).id).toBe("tri-dark");
  });

  test("a chosen theme wins whatever the OS says", () => {
    expect(resolveTheme({ theme: "nord", themeDay: "paper" }, false).id).toBe("nord");
  });

  test("following the OS uses the Day and Night themes", () => {
    const c = { themeDay: "paper", themeNight: "gruvbox" };
    expect(resolveTheme(c, false).id).toBe("paper");
    expect(resolveTheme(c, true).id).toBe("gruvbox");
  });

  test("an unknown id, as from a hand-edited file, follows the OS", () => {
    expect(followsSystem({ theme: "blue" })).toBe(true);
    expect(resolveTheme({ theme: "blue", themeNight: "nope" }, true).id).toBe("tri-dark");
  });
});

describe("tokens", () => {
  test("the tri-code themes set nothing inline: styles.css draws them", () => {
    expect(tokensOf(themeById("tri-dark")!)).toEqual({});
    expect(tokensOf(themeById("tri-light")!)).toEqual({});
  });

  test("every other theme sets every theme variable, dusk included, as #rrggbb", () => {
    for (const t of THEMES.filter((t) => !t.native)) {
      const tokens = tokensOf(t);
      expect(Object.keys(tokens).sort()).toEqual([...THEME_VARS].sort());
      for (const v of Object.values(tokens)) expect(v).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  test("a worked-out dusk starts near the canvas", () => {
    const nord = themeById("nord")!;
    expect(duskOf(nord)[0]).toBe(mix(nord.colors.canvas, nord.colors.violet, 0.16));
  });

  test("ids are unique", () => {
    expect(new Set(THEMES.map((t) => t.id)).size).toBe(THEMES.length);
  });
});

describe("terminal colours", () => {
  test("follow the theme's colours", () => {
    const t = themeById("gruvbox")!, c = termColorsOf(t);
    expect(c.background).toBe(t.colors.bg);
    expect(c.red).toBe(t.colors.bad);
    expect(c.magenta).toBe(t.colors.violet);
  });

  test("mix", () => {
    expect(mix("#000000", "#ffffff", 0.5)).toBe("#808080");
    expect(mix("#123456", "#abcdef", 0)).toBe("#123456");
  });
});
