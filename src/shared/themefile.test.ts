// bun test: theme files and imports (themefile.ts).

import { describe, expect, test } from "bun:test";
import { completeColors, fileNameOf, looseJson, normHex, parseTheme, themeFromFile, toFile } from "./themefile";
import { COLOR_KEYS, themeById } from "./themes";

describe("tri-code theme files", () => {
  test("a file round-trips", () => {
    const nord = themeById("nord")!;
    const back = themeFromFile("nord-copy.json", toFile(nord));
    expect(typeof back).toBe("object");
    if (typeof back === "string") return;
    expect(back.id).toBe("file:nord-copy.json");
    expect(back.by).toBe("you");
    for (const k of COLOR_KEYS) expect(back.colors[k]).toBe(nord.colors[k]);
  });

  test("missing and bad colours come from tri-code's theme of the same kind", () => {
    const p = parseTheme('{"name":"Half","kind":"light","colors":{"bg":"#fff","text":"nope"}}');
    expect(typeof p).toBe("object");
    if (typeof p === "string") return;
    const c = completeColors(p.kind, p.colors);
    expect(c.bg).toBe("#ffffff");
    expect(c.text).toBe(themeById("tri-light")!.colors.text);
  });

  test("the kind follows the background when the file doesn't say", () => {
    const p = parseTheme('{"colors":{"bg":"#fafafa"}}', "Untitled");
    expect(typeof p !== "string" && p.kind).toBe("light");
    expect(typeof p !== "string" && p.name).toBe("Untitled");
  });

  test("says why when it isn't a theme", () => {
    expect(parseTheme("{nope")).toStartWith("That isn't valid JSON");
    expect(parseTheme('{"name":"x"}')).toBe('A theme needs a "colors" object.');
    expect(parseTheme("<plist><dict></dict></plist>")).toStartWith("That isn't a tri-code theme");
  });

  test("file names are what themes.rs accepts", () => {
    expect(fileNameOf("Tokyo Night (mine)")).toBe("tokyo-night-mine.json");
    expect(fileNameOf("!!!")).toBe("theme.json");
  });

  test("colours", () => {
    expect(normHex("#ABC")).toBe("#aabbcc");
    expect(normHex("#11223344")).toBe("#112233");
    expect(normHex("red")).toBeUndefined();
  });
});

describe("VS Code themes", () => {
  const vscode = `{
    // a comment
    "name": "Night Owl",
    "type": "dark",
    "colors": {
      "editor.background": "#011627",
      "editor.foreground": "#d6deeb",
      "sideBar.background": "#011627",
      "focusBorder": "#122d42",
      "button.background": "#7e57c2",
      "terminal.ansiRed": "#EF5350",
      "terminal.ansiGreen": "#22da6e",
      "terminal.ansiBlue": "#82AAFF",
      "list.hoverBackground": "#011627CC", /* alpha dropped */
    },
    "tokenColors": [],
  }`;

  test("comments and trailing commas are fine", () => {
    expect(looseJson('{"a": "//not a comment", /* x */ "b": [1,],}')).toEqual({ a: "//not a comment", b: [1] });
  });

  test("maps the workbench and terminal colours", () => {
    const p = parseTheme(vscode);
    expect(typeof p).toBe("object");
    if (typeof p === "string") return;
    expect(p.name).toBe("Night Owl");
    expect(p.kind).toBe("dark");
    expect(p.base).toBe("VS Code");
    expect(p.colors.bg).toBe("#011627");
    expect(p.colors.text).toBe("#d6deeb");
    expect(p.colors.bad).toBe("#ef5350");
    expect(p.colors.hover).toBe("#011627");
    expect(p.colors.accent).toBe("#122d42");
  });
});

describe("iTerm schemes", () => {
  const comp = (r: number, g: number, b: number) =>
    `<dict><key>Blue Component</key><real>${b}</real><key>Green Component</key><real>${g}</real><key>Red Component</key><real>${r}</real></dict>`;
  const xml = `<?xml version="1.0"?><plist version="1.0"><dict>
    <key>Background Color</key>${comp(0.1, 0.1, 0.1)}
    <key>Foreground Color</key>${comp(0.9, 0.9, 0.9)}
    <key>Ansi 1 Color</key>${comp(1, 0, 0)}
    <key>Ansi 2 Color</key>${comp(0, 1, 0)}
    <key>Ansi 4 Color</key>${comp(0, 0, 1)}
    <key>Ansi 8 Color</key>${comp(0.5, 0.5, 0.5)}
  </dict></plist>`;

  test("maps the ANSI colours", () => {
    const p = parseTheme(xml, "Scheme");
    expect(typeof p).toBe("object");
    if (typeof p === "string") return;
    expect(p.kind).toBe("dark");
    expect(p.colors.bg).toBe("#1a1a1a");
    expect(p.colors.bad).toBe("#ff0000");
    expect(p.colors.ok).toBe("#00ff00");
    expect(p.colors.accent).toBe("#0000ff");
    expect(p.colors.muted).toBe("#808080");
  });
});
