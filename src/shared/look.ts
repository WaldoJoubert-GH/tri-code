// The app-wide look (Settings › Appearance): the theme, applied to <html> as data-theme and the
// theme's colour variables (themes.ts); the Style on top of any theme (density, corners, windows,
// text size, as data-density, data-corners, data-chrome, --rk and --fk); the fonts (--ui, --mono),
// the key colour (data-keys) and motion (data-motion, "reduce" or "full": every stylesheet reads it
// in place of prefers-reduced-motion, so the setting can overrule the system).
// The last look is kept in localStorage too, with your themes: state.json and ~/.tri-code/themes/
// load after the first paint, and a forced theme would otherwise start in the OS's colours.

import { THEME_VARS, type ThemeChoice, type ThemeDef, customThemes, followsSystem, resolveTheme, setCustomThemes, themeById, tokensOf } from "./themes";

export type Theme = "system" | "light" | "dark";
export type FontKind = "ui" | "mono";
export type Density = "compact" | "cozy" | "roomy";
export type Corners = "sharp" | "soft" | "round";
export type Chrome = "flat" | "lifted" | "glass";
export type Motion = "system" | "reduce" | "full";
/** The settings this module reads. Unset is the system's theme, Cozy, Soft, Flat, 13px and the default fonts. */
export type Look = ThemeChoice & {
  fontUi?: string; fontMono?: string; accentKeys?: boolean;
  density?: Density; corners?: Corners; chrome?: Chrome; textSize?: number;
  /** false: one accent everywhere, so project tiles take it too (data-tiles="accent"). */
  projectColors?: boolean;
  /** Unset follows the system's reduced-motion setting. */
  motion?: Exclude<Motion, "system">;
};

const KEY = "tri-code-look";
const THEMES_KEY = "tri-code-themes";
/** Fired on window whenever the theme in force changes, previews and edits included: canvases and terminals redraw. */
export const THEME_EVENT = "tri-theme";

/** Text size: the default, and the range Settings offers. Every font size in the CSS scales by size / 13 (--fk). */
export const TEXT_SIZE = 13, TEXT_MIN = 11, TEXT_MAX = 16;
/** How much each corner style multiplies the CSS's radii by (--rk). */
const CORNER_SCALE: Record<Corners, number> = { sharp: 0, soft: 1, round: 1.8 };

/** The default fonts, from styles.css. Terminals have their own: see TERMINAL_STACK. */
const STACK: Record<FontKind, string> = {
  ui: 'system-ui, "Segoe UI", sans-serif',
  mono: '"JetBrains Mono", ui-monospace, "Cascadia Mono", Consolas, monospace',
};
const TERMINAL_STACK = '"Cascadia Mono", "JetBrains Mono", Menlo, Consolas, monospace';

/** `name` as a CSS font family. It can come from an imported file, so it can't close the string. */
const family = (name: string) => `"${name.replace(/["\\]/g, "\\$&")}"`;

/** The value of --ui or --mono: the chosen font, falling back to the default when it isn't installed. */
export const fontStack = (kind: FontKind, name?: string) => (name ? `${family(name)}, ${STACK[kind]}` : STACK[kind]);

/** The fontFamily of every terminal. */
export const terminalFont = (name?: string) => (name ? `${family(name)}, ${TERMINAL_STACK}` : TERMINAL_STACK);

/** Light or dark when a theme is chosen, else the system's. For the title bar and the Welcome screen's choice. */
export const themeOf = (look: ThemeChoice): Theme => (followsSystem(look) ? "system" : themeById(look.theme)!.kind);

/** A text size within the range, or the default. */
export const textSizeOf = (n: number | undefined) => (typeof n === "number" && n >= TEXT_MIN && n <= TEXT_MAX ? n : TEXT_SIZE);

const darkQuery = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)") : undefined;
const reducedMotion = typeof window !== "undefined" ? window.matchMedia("(prefers-reduced-motion: reduce)") : undefined;
let saved: Look = {};
let previewId: string | null = null;
let current: ThemeDef = resolveTheme({}, !!darkQuery?.matches);
let painted = false;

/** Whether movement is turned down: the Motion setting, else the system's. CSS reads it as data-motion. */
export const motionReduced = () => (saved.motion ? saved.motion === "reduce" : !!reducedMotion?.matches);
const paintMotion = () => (document.documentElement.dataset.motion = motionReduced() ? "reduce" : "full");

/** The theme in force now, a preview included. Set at once, though a cross-fade paints it a frame later. */
export const currentTheme = () => current;

/** The theme the settings choose, without a preview. */
const chosen = () => resolveTheme(saved, !!darkQuery?.matches);

function paintTheme(t: ThemeDef, force = false) {
  const changed = force || t.id !== current.id || t.colors !== current.colors;
  if (!changed && painted) return;
  const fade = painted && !force && !motionReduced();
  current = t;
  painted = true;
  const apply = () => {
    const root = document.documentElement;
    root.dataset.theme = t.kind;
    root.style.colorScheme = t.kind;
    const tokens = tokensOf(t);
    for (const v of THEME_VARS) {
      if (tokens[v]) root.style.setProperty(v, tokens[v]);
      else root.style.removeProperty(v);
    }
    window.dispatchEvent(new Event(THEME_EVENT));
  };
  // A cross-fade between two themes, as a view transition: the browser fades a snapshot of the old
  // look into the new one, rather than every element transitioning its colours. None on the first
  // paint, while editing a colour, with reduced motion, or where the webview has no view transitions
  // (older WebKitGTK): there the theme changes at once. A new change skips one still running, and the
  // changes apply in order, so moving quickly through themes ends on the last one.
  if (fade && typeof document.startViewTransition === "function") document.startViewTransition(apply);
  else apply();
}

function setData(key: string, value: string | undefined) {
  const root = document.documentElement;
  if (value) root.dataset[key] = value;
  else delete root.dataset[key];
}

function paint(look: Look) {
  saved = look;
  const root = document.documentElement;
  paintTheme(previewId ? themeById(previewId) ?? chosen() : chosen());
  // Set or removed, as the git colours are, so an unset font is exactly what styles.css says.
  if (look.fontUi) root.style.setProperty("--ui", fontStack("ui", look.fontUi));
  else root.style.removeProperty("--ui");
  if (look.fontMono) root.style.setProperty("--mono", fontStack("mono", look.fontMono));
  else root.style.removeProperty("--mono");
  setData("keys", look.accentKeys !== false ? "accent" : undefined);
  setData("density", look.density && look.density !== "cozy" ? look.density : undefined);
  setData("chrome", look.chrome && look.chrome !== "flat" ? look.chrome : undefined);
  setData("tiles", look.projectColors === false ? "accent" : undefined);
  paintMotion();
  root.style.setProperty("--rk", String(CORNER_SCALE[look.corners ?? "soft"] ?? 1));
  root.style.setProperty("--fk", String(textSizeOf(look.textSize) / TEXT_SIZE));
}

// Following the OS's reduced-motion setting when Motion is System.
reducedMotion?.addEventListener("change", paintMotion);

// Following the OS: switch the Day and Night themes when it does.
darkQuery?.addEventListener("change", () => {
  if (!previewId) paintTheme(chosen());
});

/** Paint a Look and remember it for the next launch. */
export function applyLook(look: Look) {
  paint(look);
  try {
    localStorage.setItem(KEY, JSON.stringify(look));
  } catch {
    // only costs the first paint of the next launch
  }
}

/** Show a theme without choosing it (hovering a card, moving through Switch theme); null goes back to the chosen one. */
export function previewTheme(id: string | null) {
  previewId = id && themeById(id) ? id : null;
  paintTheme(previewId ? themeById(previewId)! : chosen());
}

/** The previewed theme becomes the chosen one: forget the preview without painting, so the screen
 *  doesn't fade back to the old theme before the new choice paints. Then paint what the settings
 *  choose, once they've been applied (a no-op when that is what's on screen). */
export function keepPreview() {
  previewId = null;
  queueMicrotask(() => {
    if (!previewId) paintTheme(chosen());
  });
}

/** Your themes changed (loaded, imported, edited, deleted): keep them for the next launch and paint again. */
export function themesChanged() {
  try {
    localStorage.setItem(THEMES_KEY, JSON.stringify(customThemes()));
  } catch {
    // the next launch reads them from disk a moment later
  }
  paintTheme(previewId ? themeById(previewId) ?? chosen() : chosen(), true);
}

/** Paint the last launch's Look, before the app renders. */
export function restoreLook() {
  try {
    const list = JSON.parse(localStorage.getItem(THEMES_KEY) ?? "[]");
    if (Array.isArray(list)) setCustomThemes(list.filter((t) => t && typeof t.id === "string" && t.colors));
  } catch {
    // they load from ~/.tri-code/themes/ shortly
  }
  try {
    const last = JSON.parse(localStorage.getItem(KEY) ?? "null");
    paint(last && typeof last === "object" ? last : {});
  } catch {
    paint({}); // nothing usable saved: the OS's theme and the default fonts
  }
}

/** Whether a saved font should warn: it isn't in the installed list. Unknown until the list has loaded. */
export const fontMissing = (name: string | undefined, installed: string[] | null) =>
  !!name && !!installed && !installed.some((f) => f.toLowerCase() === name.toLowerCase());
