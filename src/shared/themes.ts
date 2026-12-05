// Themes: named sets of the colours styles.css reads (--bg, --panel, --canvas, …) and the terminals'.
// The two tri-code themes are styles.css's own light and dark blocks, so picking one sets nothing
// inline. Every other theme is laid over the block of its kind (data-theme), which still supplies
// what a theme doesn't name: the accent's contrast, keycaps, scrims, web-page and profile colours.
//
// A project's background, dim and dither aren't part of a theme. They draw on --canvas and
// --dusk-a…d, so a theme that names no dusk gets one worked out from its colours (duskOf).

export type ThemeKind = "light" | "dark";

/** The colours a theme names. Dusk is optional: duskOf works one out. */
export type ThemeColors = {
  bg: string; panel: string; canvas: string; line: string; hover: string; raised: string;
  text: string; muted: string; accent: string; ok: string; warn: string; bad: string; violet: string; blue: string; cyan: string;
  dusk?: [string, string, string, string];
};

export type ThemeDef = {
  id: string;
  name: string;
  kind: ThemeKind;
  by: "tri-code" | "community" | "you";
  colors: ThemeColors;
  /** A theme of yours: its file in ~/.tri-code/themes/, and the theme it was made from. */
  file?: string;
  base?: string;
  /** styles.css draws it as it is: nothing is set inline. */
  native?: boolean;
};

/** An xterm.js theme: what terms.ts gives every terminal. */
export type TermColors = {
  background: string; foreground: string; cursor: string; selectionBackground: string;
  black: string; red: string; green: string; yellow: string; blue: string; magenta: string; cyan: string; white: string;
  brightBlack: string; brightWhite: string;
};

export const THEMES: ThemeDef[] = [
  { id: "tri-dark", name: "tri-code Dark", kind: "dark", by: "tri-code", native: true, colors: { bg: "#0e0f12", panel: "#15171c", canvas: "#0b0c0f", line: "#24272f", hover: "#1c1f26", raised: "#232733", text: "#d6d8de", muted: "#7d828f", accent: "#7aa2f7", ok: "#9ece6a", warn: "#e0af68", bad: "#f7768e", violet: "#bb9af7", blue: "#7aa2f7", cyan: "#7dcfff", dusk: ["#1b1533", "#2c1a3c", "#43202f", "#16100f"] } },
  { id: "tri-light", name: "tri-code Light", kind: "light", by: "tri-code", native: true, colors: { bg: "#fbfbfc", panel: "#f1f2f5", canvas: "#e6e8ed", line: "#d9dce3", hover: "#e6e8ee", raised: "#dfe2ea", text: "#23262d", muted: "#6b7080", accent: "#4a6fc0", ok: "#3d7a1c", warn: "#9a6400", bad: "#c4314b", violet: "#7c4dbd", blue: "#2f5fc4", cyan: "#0f7a8a", dusk: ["#e6e1f6", "#eedcef", "#f6dfdc", "#f3ece6"] } },
  { id: "paper", name: "Paper", kind: "light", by: "tri-code", colors: { bg: "#ffffff", panel: "#f7f5f2", canvas: "#ece7e0", line: "#e4dfd8", hover: "#efebe6", raised: "#e8e3dc", text: "#1f1d1a", muted: "#8a847b", accent: "#c2410c", ok: "#3f7d3a", warn: "#a16207", bad: "#b91c1c", violet: "#7e22ce", blue: "#1d4ed8", cyan: "#0e7490" } },
  { id: "oled", name: "Midnight OLED", kind: "dark", by: "tri-code", colors: { bg: "#000000", panel: "#0a0a0a", canvas: "#000000", line: "#1d1d1d", hover: "#141414", raised: "#1a1a1a", text: "#e6e6e6", muted: "#6e6e6e", accent: "#00d1b2", ok: "#4ade80", warn: "#fbbf24", bad: "#fb7185", violet: "#c084fc", blue: "#60a5fa", cyan: "#22d3ee" } },
  { id: "neon", name: "Neon Dusk", kind: "dark", by: "tri-code", colors: { bg: "#1b1426", panel: "#160f20", canvas: "#110b19", line: "#2f2440", hover: "#241a32", raised: "#2f2440", text: "#f1e7ff", muted: "#8b7aa8", accent: "#ff5fa2", ok: "#72f1b8", warn: "#fede5d", bad: "#fe4450", violet: "#c792ea", blue: "#6cb6ff", cyan: "#36f9f6" } },
  { id: "hc", name: "High Contrast", kind: "dark", by: "tri-code", colors: { bg: "#000000", panel: "#000000", canvas: "#000000", line: "#9a9a9a", hover: "#1f1f1f", raised: "#262626", text: "#ffffff", muted: "#cfcfcf", accent: "#ffd400", ok: "#3fff7f", warn: "#ffd400", bad: "#ff6b6b", violet: "#d6a3ff", blue: "#6cb6ff", cyan: "#3ff0ff" } },
  { id: "tokyo", name: "Tokyo Night", kind: "dark", by: "community", colors: { bg: "#1a1b26", panel: "#16161e", canvas: "#121219", line: "#292e42", hover: "#1f2335", raised: "#292e42", text: "#c0caf5", muted: "#565f89", accent: "#7aa2f7", ok: "#9ece6a", warn: "#e0af68", bad: "#f7768e", violet: "#bb9af7", blue: "#7aa2f7", cyan: "#7dcfff" } },
  { id: "mocha", name: "Catppuccin Mocha", kind: "dark", by: "community", colors: { bg: "#1e1e2e", panel: "#181825", canvas: "#11111b", line: "#313244", hover: "#262637", raised: "#313244", text: "#cdd6f4", muted: "#7f849c", accent: "#cba6f7", ok: "#a6e3a1", warn: "#f9e2af", bad: "#f38ba8", violet: "#cba6f7", blue: "#89b4fa", cyan: "#94e2d5" } },
  { id: "gruvbox", name: "Gruvbox Dark", kind: "dark", by: "community", colors: { bg: "#282828", panel: "#1d2021", canvas: "#161819", line: "#3c3836", hover: "#32302f", raised: "#3c3836", text: "#ebdbb2", muted: "#928374", accent: "#fe8019", ok: "#b8bb26", warn: "#fabd2f", bad: "#fb4934", violet: "#d3869b", blue: "#83a598", cyan: "#8ec07c" } },
  { id: "nord", name: "Nord", kind: "dark", by: "community", colors: { bg: "#2e3440", panel: "#2a2f3a", canvas: "#242933", line: "#3b4252", hover: "#353b48", raised: "#3b4252", text: "#e5e9f0", muted: "#7b88a1", accent: "#88c0d0", ok: "#a3be8c", warn: "#ebcb8b", bad: "#bf616a", violet: "#b48ead", blue: "#81a1c1", cyan: "#8fbcbb" } },
  { id: "dawn", name: "Rosé Pine Dawn", kind: "light", by: "community", colors: { bg: "#faf4ed", panel: "#f2e9e1", canvas: "#e9dfd5", line: "#dfdad9", hover: "#f4ede8", raised: "#e6ddd5", text: "#575279", muted: "#9893a5", accent: "#d7827e", ok: "#286983", warn: "#ea9d34", bad: "#b4637a", violet: "#907aa9", blue: "#286983", cyan: "#56949f" } },
  { id: "solar", name: "Solarized Light", kind: "light", by: "community", colors: { bg: "#fdf6e3", panel: "#eee8d5", canvas: "#e4ddc6", line: "#ddd6c1", hover: "#f3ecd8", raised: "#e4ddc8", text: "#586e75", muted: "#93a1a1", accent: "#268bd2", ok: "#859900", warn: "#b58900", bad: "#dc322f", violet: "#6c71c4", blue: "#268bd2", cyan: "#2aa198" } },
];

export const DEFAULT_DAY = "tri-light";
export const DEFAULT_NIGHT = "tri-dark";

/** A theme by id. "light" and "dark", the setting's old values, are the two tri-code themes. */
export function themeById(id: string | undefined): ThemeDef | undefined {
  if (id === "light") id = DEFAULT_DAY;
  else if (id === "dark") id = DEFAULT_NIGHT;
  return allThemes().find((t) => t.id === id);
}

let custom: ThemeDef[] = [];
/** The built-in themes, then yours. */
export const allThemes = () => [...THEMES, ...custom];
export const customThemes = () => custom;
/** Your themes, read from ~/.tri-code/themes/ (themefile.ts parses them, ThemeSettings.tsx loads them). */
export function setCustomThemes(list: ThemeDef[]) {
  custom = list;
}

/** The colours a theme names, in the order Customize lists them. */
export const COLOR_KEYS = ["bg", "panel", "canvas", "raised", "hover", "line", "text", "muted", "accent", "ok", "warn", "bad", "violet", "blue", "cyan"] as const;
export type ColorKey = (typeof COLOR_KEYS)[number];

/** Customize's groups: each colour with what it paints. */
export const COLOR_GROUPS: [string, [ColorKey, string][]][] = [
  ["Surfaces", [["bg", "Window"], ["panel", "Panels and bars"], ["canvas", "Canvas"], ["raised", "Raised"], ["hover", "Hover"], ["line", "Borders"]]],
  ["Text", [["text", "Text"], ["muted", "Muted"]]],
  ["Accent and signals", [["accent", "Accent"], ["ok", "Done · added · strings"], ["warn", "Blocked · modified"], ["bad", "Error · deleted"], ["violet", "Renamed · keywords"]]],
  ["Terminal and syntax", [["blue", "Blue · functions"], ["cyan", "Cyan · types"]]],
];

/** WCAG contrast of two colours, 1..21. */
export function contrast(a: string, b: string): number {
  const lum = (h: string) => {
    const [r, g, bl] = hex(h).map((v) => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** What the theme settings choose. `theme` unset follows the OS: `day` when it is light, `night` when dark. */
export type ThemeChoice = { theme?: string; themeDay?: string; themeNight?: string };

/** The theme in force: the chosen one, or the OS's slot when following it. An unknown id falls back to tri-code's. */
export function resolveTheme(c: ThemeChoice, osDark: boolean): ThemeDef {
  if (c.theme) {
    const t = themeById(c.theme);
    if (t) return t;
  }
  const slot = osDark ? themeById(c.themeNight) ?? themeById(DEFAULT_NIGHT) : themeById(c.themeDay) ?? themeById(DEFAULT_DAY);
  return slot!;
}

/** Whether the settings follow the OS: no theme chosen, or one that no longer exists. */
export const followsSystem = (c: ThemeChoice) => !themeById(c.theme);

function hex(h: string): [number, number, number] {
  const n = parseInt(h.replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** `a` moved towards `b` by `k` (0..1), as #rrggbb. */
export function mix(a: string, b: string, k: number): string {
  const x = hex(a), y = hex(b);
  return "#" + x.map((v, i) => Math.round(v + (y[i] - v) * k).toString(16).padStart(2, "0")).join("");
}

/** The four stops of the Dusk background: the theme's own, or its violet, red and amber faded into its canvas. */
export function duskOf(t: ThemeDef): [string, string, string, string] {
  const c = t.colors;
  if (c.dusk) return c.dusk;
  const base = t.kind === "dark" ? c.canvas : c.bg, s = t.kind === "dark" ? 1 : 0.55;
  return [mix(base, c.violet, 0.16 * s), mix(base, mix(c.violet, c.bad, 0.45), 0.24 * s), mix(base, c.bad, 0.26 * s), mix(base, c.warn, 0.07 * s)];
}

/** Every variable a theme can set on <html>, so switching away removes them all. */
export const THEME_VARS = ["--bg", "--panel", "--canvas", "--line", "--hover", "--raised", "--text", "--muted", "--ok", "--warn", "--bad", "--violet", "--dusk-a", "--dusk-b", "--dusk-c", "--dusk-d"];

/** The inline variables for a theme: none for a native one, whose block in styles.css already says it all. */
export function tokensOf(t: ThemeDef): Record<string, string> {
  if (t.native) return {};
  const c = t.colors, [a, b, cc, d] = duskOf(t);
  return {
    "--bg": c.bg, "--panel": c.panel, "--canvas": c.canvas, "--line": c.line, "--hover": c.hover, "--raised": c.raised,
    "--text": c.text, "--muted": c.muted, "--ok": c.ok, "--warn": c.warn, "--bad": c.bad, "--violet": c.violet,
    "--dusk-a": a, "--dusk-b": b, "--dusk-c": cc, "--dusk-d": d,
  };
}

/** The terminal colours for a theme. The tri-code ones are tuned by hand; the rest map their colours onto the ANSI eight. */
export function termColorsOf(t: ThemeDef): TermColors {
  if (t.id === "tri-dark") return {
    background: "#0e0f12", foreground: "#d6d8de", cursor: "#d6d8de", selectionBackground: "#3a3f4b",
    black: "#15171c", red: "#f7768e", green: "#9ece6a", yellow: "#e0af68", blue: "#7aa2f7", magenta: "#bb9af7", cyan: "#7dcfff", white: "#d6d8de",
    brightBlack: "#7d828f", brightWhite: "#d6d8de",
  };
  if (t.id === "tri-light") return {
    background: "#fbfbfc", foreground: "#23262d", cursor: "#23262d", selectionBackground: "#cfd6e6",
    black: "#23262d", red: "#c4314b", green: "#3d7a1c", yellow: "#9a6400", blue: "#2f5fc4", magenta: "#7c4dbd", cyan: "#0f7a8a", white: "#6b7080",
    brightBlack: "#6b7080", brightWhite: "#6b7080",
  };
  const c = t.colors, dark = t.kind === "dark";
  return {
    background: c.bg, foreground: c.text, cursor: c.text, selectionBackground: mix(c.bg, c.text, dark ? 0.22 : 0.18),
    black: dark ? c.raised : c.text, red: c.bad, green: c.ok, yellow: c.warn, blue: c.blue, magenta: c.violet, cyan: c.cyan,
    white: dark ? c.text : c.muted, brightBlack: c.muted, brightWhite: dark ? c.text : c.muted,
  };
}
