// Theme files: tri-code's own JSON (one per theme in ~/.tri-code/themes/), and importing a VS Code
// colour theme or an iTerm `.itermcolors` scheme into it. Colours a file leaves out come from
// tri-code's theme of the same kind, so any file gives a whole theme.

import { COLOR_KEYS, type ColorKey, DEFAULT_DAY, DEFAULT_NIGHT, type ThemeColors, type ThemeDef, type ThemeKind, contrast, mix, themeById } from "./themes";

/** What a theme file holds. */
export type ThemeFile = { name: string; kind: ThemeKind; base?: string; colors: Partial<Record<ColorKey, string>> };

/** A colour as #rrggbb: #rgb grows, #rrggbbaa loses its alpha. Anything else is undefined. */
export function normHex(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(v.trim());
  if (!m) return undefined;
  const h = m[1].toLowerCase();
  return "#" + (h.length === 3 ? [...h].map((c) => c + c).join("") : h.slice(0, 6));
}

/** A file name for a theme's name: `tokyo-night-mine.json` (themes.rs accepts only these). */
export const fileNameOf = (name: string) => `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "theme"}.json`;

/** A theme as its file's text. */
export function toFile(t: ThemeDef): string {
  const colors = Object.fromEntries(COLOR_KEYS.map((k) => [k, t.colors[k]]));
  return JSON.stringify({ $schema: "https://tri-code.dev/theme.v1.json", name: t.name, kind: t.kind, base: t.base, colors }, null, 2) + "\n";
}

/** A whole set of colours from a partial one: the missing ones from tri-code's theme of the same kind. */
export function completeColors(kind: ThemeKind, colors: Partial<Record<ColorKey, string>>): ThemeColors {
  const base = themeById(kind === "light" ? DEFAULT_DAY : DEFAULT_NIGHT)!.colors;
  const out = { ...base, dusk: undefined } as ThemeColors;
  delete out.dusk;
  for (const k of COLOR_KEYS) out[k] = normHex(colors[k]) ?? base[k];
  return out;
}

/** A theme of yours from its file. A file that isn't a theme says why. */
export function themeFromFile(file: string, text: string): ThemeDef | string {
  const parsed = parseTheme(text, file.replace(/\.json$/i, ""));
  if (typeof parsed === "string") return parsed;
  return { id: `file:${file}`, name: parsed.name, kind: parsed.kind, by: "you", file, base: parsed.base, colors: completeColors(parsed.kind, parsed.colors) };
}

const kindOfBg = (bg: string | undefined): ThemeKind => (bg && contrast(bg, "#000000") > contrast(bg, "#ffffff") ? "light" : "dark");

/** JSON that may have comments and trailing commas, as VS Code's theme files do. */
export function looseJson(text: string): unknown {
  let out = "";
  let str = false;
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    if (str) {
      out += c;
      if (c === "\\") {
        out += text[i + 1] ?? "";
        i++;
      } else if (c === '"') str = false;
      i++;
    } else if (c === '"') {
      str = true;
      out += c;
      i++;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
    } else {
      out += c;
      i++;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

/**
 * A theme from text in any of three formats: tri-code's own, a VS Code colour theme, or an iTerm
 * `.itermcolors` file. Returns why not when it is none of them.
 */
export function parseTheme(text: string, fallbackName = "Imported"): ThemeFile | string {
  const t = text.replace(/^﻿/, "").trim();
  if (t.startsWith("<")) return parseIterm(t, fallbackName);
  let j: any;
  try {
    j = looseJson(t);
  } catch (e) {
    return `That isn't valid JSON: ${(e as Error).message}`;
  }
  if (!j || typeof j !== "object" || !j.colors || typeof j.colors !== "object") return 'A theme needs a "colors" object.';
  const name = typeof j.name === "string" && j.name.trim() ? j.name.trim().slice(0, 60) : fallbackName;
  if (Object.keys(j.colors).some((k) => k.includes("."))) return fromVsCode(j, name);
  const kind: ThemeKind = j.kind === "light" || j.kind === "dark" ? j.kind : kindOfBg(normHex(j.colors.bg));
  return { name, kind, base: typeof j.base === "string" ? j.base : undefined, colors: j.colors };
}

function fromVsCode(j: any, name: string): ThemeFile {
  const c = (...keys: string[]) => keys.map((k) => normHex(j.colors[k])).find(Boolean);
  const bg = c("editor.background") ?? "#1e1e1e";
  const type = String(j.type ?? "").toLowerCase();
  const kind: ThemeKind = type === "light" || type === "hc-light" ? "light" : type === "dark" || type === "hc-black" || type === "hc" ? "dark" : kindOfBg(bg);
  const text = c("editor.foreground", "foreground") ?? (kind === "dark" ? "#d4d4d4" : "#333333");
  const panel = c("sideBar.background", "activityBar.background", "panel.background") ?? mix(bg, kind === "dark" ? "#000000" : text, 0.06);
  return {
    name,
    kind,
    base: "VS Code",
    colors: {
      bg, panel, text,
      canvas: c("editorGroupHeader.tabsBackground", "titleBar.activeBackground") ?? mix(panel, "#000000", kind === "dark" ? 0.2 : 0.05),
      line: c("panel.border", "editorGroup.border", "sideBar.border", "contrastBorder") ?? mix(bg, text, 0.14),
      hover: c("list.hoverBackground") ?? mix(bg, text, 0.07),
      raised: c("dropdown.background", "input.background", "editorWidget.background") ?? mix(bg, text, 0.11),
      muted: c("descriptionForeground", "editorLineNumber.foreground", "tab.inactiveForeground") ?? mix(text, bg, 0.45),
      accent: c("focusBorder", "button.background", "textLink.foreground", "activityBarBadge.background"),
      ok: c("terminal.ansiGreen", "gitDecoration.addedResourceForeground"),
      warn: c("terminal.ansiYellow", "gitDecoration.modifiedResourceForeground", "editorWarning.foreground"),
      bad: c("terminal.ansiRed", "errorForeground", "gitDecoration.deletedResourceForeground"),
      violet: c("terminal.ansiMagenta"),
      blue: c("terminal.ansiBlue"),
      cyan: c("terminal.ansiCyan"),
    },
  };
}

function parseIterm(xml: string, name: string): ThemeFile | string {
  const colors: Record<string, string> = {};
  const entry = /<key>([^<]+)<\/key>\s*<dict>([\s\S]*?)<\/dict>/g;
  for (let m = entry.exec(xml); m; m = entry.exec(xml)) {
    const body = m[2];
    const comp = (n: string) => {
      const r = new RegExp(`<key>${n} Component</key>\\s*<(?:real|integer)>([^<]+)<`).exec(body);
      return r ? Math.round(Math.max(0, Math.min(1, parseFloat(r[1]))) * 255) : 0;
    };
    colors[m[1].trim()] = "#" + [comp("Red"), comp("Green"), comp("Blue")].map((v) => v.toString(16).padStart(2, "0")).join("");
  }
  const bg = colors["Background Color"], text = colors["Foreground Color"];
  if (!bg || !text) return "That isn't a tri-code theme, a VS Code theme or an iTerm colour scheme.";
  const kind = kindOfBg(bg), ansi = (n: number) => colors[`Ansi ${n} Color`];
  const cursor = colors["Cursor Color"];
  return {
    name,
    kind,
    base: "iTerm",
    colors: {
      bg, text,
      panel: mix(bg, kind === "dark" ? "#000000" : text, kind === "dark" ? 0.18 : 0.04),
      canvas: mix(bg, kind === "dark" ? "#000000" : text, kind === "dark" ? 0.32 : 0.08),
      line: mix(bg, text, 0.14),
      hover: mix(bg, text, 0.07),
      raised: mix(bg, text, 0.11),
      muted: ansi(8) ?? mix(text, bg, 0.45),
      accent: cursor && contrast(cursor, bg) > 2 && cursor !== text ? cursor : ansi(4),
      ok: ansi(2), warn: ansi(3), bad: ansi(1), violet: ansi(5), blue: ansi(4), cyan: ansi(6),
    },
  };
}
