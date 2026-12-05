// Settings › Appearance's three tabs: Themes (one theme or Day and Night, cards that preview on hover),
// Style (accent, layout, text size: on top of any theme) and Customize (edit a theme's colours, copy,
// export, import, delete). Your themes are JSON files in ~/.tri-code/themes/ (themes.rs, themefile.ts).
// Also Switch theme (Alt+X › Switch theme…, Alt+Shift+T), a list that previews as you move, and the
// theme chip in the status line. Everything previews through look.ts; only a pick writes a setting.

import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { GAP_MAX, app, setApp, setGap, setSettings, setTheme, setThemeSlot } from "../../shared/state/state";
import { THEME_EVENT, TEXT_MAX, TEXT_MIN, TEXT_SIZE, currentTheme, previewTheme, textSizeOf, themesChanged } from "../../shared/look";
import {
  COLOR_GROUPS, type ColorKey, DEFAULT_DAY, DEFAULT_NIGHT, THEMES, type ThemeDef, type ThemeKind, allThemes, contrast, customThemes, followsSystem, setCustomThemes, themeById,
} from "../../shared/themes";
import { fileNameOf, parseTheme, completeColors, themeFromFile, toFile } from "../../shared/themefile";
import { Icon } from "../../shared/ui/lucide";
import { flash } from "../../shared/ui/ui";

type Slot = "day" | "night";
export type AppearanceTab = "themes" | "style" | "custom";

const osDark = () => window.matchMedia("(prefers-color-scheme: dark)").matches;

// ── Reactive views of look.ts and themes.ts ────────────────────────────────────────────────

const [rev, setRev] = createSignal(0);
/** Every theme, yours included; re-read when yours change. */
const themesList = () => (rev(), allThemes());
const [now, setNow] = createSignal(currentTheme(), { equals: false });
window.addEventListener(THEME_EVENT, () => setNow(currentTheme()));
/** The theme in force now, previews included (for the status chip and the app accent). */
export const themeNow = now;

const [osIsDark, setOsIsDark] = createSignal(osDark());
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => setOsIsDark(e.matches));

const slotTheme = (slot: Slot) => (rev(), themeById(slot === "day" ? app.settings.themeDay : app.settings.themeNight) ?? themeById(slot === "day" ? DEFAULT_DAY : DEFAULT_NIGHT)!);
/** The theme the settings choose now: the one theme, or the OS's slot. Customize edits this one. */
const chosenTheme = () => (rev(), followsSystem(app.settings) ? slotTheme(osIsDark() ? "night" : "day") : themeById(app.settings.theme)!);

const [badFiles, setBadFiles] = createSignal<string[]>([]);

/** Read ~/.tri-code/themes/. A file that isn't a theme is listed under Customize with why. */
export async function loadThemes() {
  try {
    const files = await invoke<{ file: string; text: string }[]>("themes_list");
    const good: ThemeDef[] = [], bad: string[] = [];
    for (const f of files) {
      const t = themeFromFile(f.file, f.text);
      if (typeof t === "string") bad.push(`${f.file}: ${t}`);
      else good.push(t);
    }
    const same = JSON.stringify(good) === JSON.stringify(customThemes());
    setBadFiles(bad);
    if (same) return;
    setCustomThemes(good);
    setRev((n) => n + 1);
    themesChanged();
  } catch (e) {
    console.warn("themes_list failed:", e);
  }
}

/** Write a theme of yours to its file and put it in the list. */
async function saveTheme(t: ThemeDef) {
  setCustomThemes([...customThemes().filter((x) => x.id !== t.id), t]);
  setRev((n) => n + 1);
  themesChanged();
  try {
    await invoke("theme_write", { file: t.file, text: toFile(t) });
  } catch (e) {
    flash(`can't save ${t.file}: ${e}`);
  }
}

/** A file name no theme of yours has yet. */
function freeFile(name: string) {
  const taken = new Set(customThemes().map((t) => t.file));
  const base = fileNameOf(name).replace(/\.json$/, "");
  let file = `${base}.json`;
  for (let n = 2; taken.has(file); n++) file = `${base}-${n}.json`;
  return file;
}

/** A new theme of yours from colours, saved and chosen. */
async function addTheme(name: string, kind: ThemeKind, colors: ThemeDef["colors"], base?: string) {
  const file = freeFile(name);
  const t: ThemeDef = { id: `file:${file}`, name, kind, by: "you", file, base, colors: { ...colors, dusk: undefined } };
  delete t.colors.dusk;
  await saveTheme(t);
  chooseTheme(t.id);
  return t;
}

/** Choose a theme: the one theme, or, while following the OS, the slot it is in now (or `slot`). */
export function chooseTheme(id: string, slot?: Slot) {
  previewTheme(null);
  if (followsSystem(app.settings)) setThemeSlot(slot ?? (osDark() ? "night" : "day"), id);
  else setTheme(id);
}

// ── Pieces ────────────────────────────────────────────────────────────────────────────────

/** Five of a theme's colours in a row: accent, done, blocked, error, renamed. */
export function Dots(props: { t: ThemeDef }) {
  const c = () => props.t.colors;
  return (
    <span class="th-dots" aria-hidden="true">
      <For each={[c().accent, c().ok, c().warn, c().bad, c().violet]}>{(col) => <i style={{ background: col }} />}</For>
    </span>
  );
}

/** A small picture of a theme: a sidebar, a window and its colours, in the theme's own colours. */
function Mini(props: { t: ThemeDef }) {
  const c = () => props.t.colors;
  const rows = () => [
    [[c().violet, 18], [c().blue, 30], [c().muted, 20]],
    [[c().muted, 10], [c().text, 22], [c().ok, 34]],
    [[c().muted, 10], [c().cyan, 16], [c().warn, 12], [c().text, 18]],
    [[c().violet, 14], [c().bad, 26]],
  ] as [string, number][][];
  return (
    <span class="th-mini" aria-hidden="true" style={{ "--tb": c().bg, "--tp": c().panel, "--tc": c().canvas, "--tl": c().line, "--tr": c().raised, "--ta": c().accent }}>
      <span class="th-side"><i class="on" /><i /><i /></span>
      <span class="th-win">
        <span class="th-bar"><b style={{ background: c().muted }} /></span>
        <span class="th-code">
          <For each={rows()}>{(r) => <span><For each={r}>{([col, w]) => <b style={{ background: col, width: `${w}%` }} />}</For></span>}</For>
        </span>
      </span>
      <span class="th-pal"><For each={[c().bad, c().ok, c().warn, c().blue, c().violet, c().cyan]}>{(col) => <i style={{ background: col }} />}</For></span>
    </span>
  );
}

function Seg<T extends string>(props: { label: string; value: T; options: [T, string, string?][]; onPick: (v: T) => void }) {
  return (
    <span class="set-seg" role="radiogroup" aria-label={props.label}>
      <For each={props.options}>
        {([v, name, title]) => (
          <button type="button" role="radio" aria-checked={props.value === v} title={title} onClick={() => props.onPick(v)}>{name}</button>
        )}
      </For>
    </span>
  );
}

// ── The page ──────────────────────────────────────────────────────────────────────────────

const [tab, setTab] = createSignal<AppearanceTab>("themes");
export const appearanceTab = tab;
/** Settings › Appearance on one of its tabs (the palette's Customize theme and Layout and fonts). */
export const setAppearanceTab = setTab;

/** The tabs over Settings › Appearance. */
export function AppearanceTabs() {
  return (
    <nav class="th-tabs" role="tablist" aria-label="Appearance">
      <For each={[["themes", "Themes"], ["style", "Style"], ["custom", "Customize"]] as const}>
        {([t, name]) => (
          <button type="button" role="tab" aria-selected={tab() === t} onClick={() => setTab(t)}>{name}</button>
        )}
      </For>
    </nav>
  );
}

/** Themes: one theme or follow the OS, then a card per theme that previews on hover. */
export function ThemeSection() {
  const follow = () => followsSystem(app.settings);
  const [slot, setSlot] = createSignal<Slot>(osDark() ? "night" : "day");
  const [filter, setFilter] = createSignal<"all" | ThemeKind>("all");
  const [q, setQ] = createSignal("");
  const picked = () => (follow() ? slotTheme(slot()) : themeById(app.settings.theme)!).id;
  const shown = () => {
    const s = q().trim().toLowerCase();
    return themesList().filter((t) => (filter() === "all" || t.kind === filter()) && (!s || t.name.toLowerCase().includes(s)));
  };
  onCleanup(() => previewTheme(null));

  const setMode = (system: boolean) => {
    previewTheme(null);
    if (system) setTheme("system");
    else setTheme(currentTheme().id); // keep what is on screen
  };
  const hover = (t: ThemeDef) => {
    previewTheme(t.id);
    flash(`previewing ${t.name} · click to keep`);
  };
  const unhover = () => {
    previewTheme(null);
    flash("");
  };

  return (
    <>
      <h4>Mode</h4>
      <div class="row">
        <Seg
          label="Theme mode"
          value={follow() ? "system" : "one"}
          options={[["one", "One theme", "One theme, whatever your OS is set to"], ["system", "Follow system", "A Day theme while your OS is light, a Night theme while it is dark"]]}
          onPick={(v) => setMode(v === "system")}
        />
      </div>
      <Show when={follow()}>
        <div class="th-slots">
          <For each={[["day", "Day", "sun"], ["night", "Night", "moon"]] as const}>
            {([s, name, icon]) => (
              <button
                type="button"
                class="th-slot"
                aria-pressed={slot() === s}
                title={`Pick the ${name} theme below. Hover to see it now.`}
                onClick={() => setSlot(s)}
                onMouseEnter={() => previewTheme(slotTheme(s).id)}
                onMouseLeave={() => previewTheme(null)}
              >
                <span class="lbl"><Icon name={icon} size={11} />{name}<Show when={(s === "night") === osIsDark()}><em>showing</em></Show></span>
                <span class="nm"><Dots t={slotTheme(s)} />{slotTheme(s).name}</span>
              </button>
            )}
          </For>
        </div>
        <p class="note">Pick a slot, then a theme for it. tri-code swaps when your OS switches between light and dark.</p>
      </Show>
      <h4>Themes</h4>
      <div class="th-filter">
        <label class="th-search">
          <Icon name="search" size={12} />
          <input placeholder="Search themes" spellcheck={false} value={q()} onInput={(e) => setQ(e.currentTarget.value)} />
        </label>
        <For each={[["all", "All"], ["dark", "Dark"], ["light", "Light"]] as const}>
          {([f, name]) => (
            <button type="button" class="chip" aria-pressed={filter() === f} onClick={() => setFilter(f)}>{name}</button>
          )}
        </For>
      </div>
      <div class="th-cards" onMouseLeave={unhover}>
        <For each={shown()}>
          {(t) => (
            <button type="button" class="th-card" aria-pressed={picked() === t.id} onMouseEnter={() => hover(t)} onClick={() => (chooseTheme(t.id, follow() ? slot() : undefined), flash(`theme: ${t.name}`))}>
              <Mini t={t} />
              <span class="meta">
                <span class="nm">{t.name}</span>
                <span class="tag">{t.by === "you" ? "yours" : t.kind}</span>
                <Show when={picked() === t.id}><span class="ok"><Icon name="check" size={10} /></span></Show>
              </span>
            </button>
          )}
        </For>
        <button type="button" class="th-card add" onClick={() => openImport()}>
          <Icon name="plus" size={16} />
          Import a theme
        </button>
      </div>
      <p class="note">
        Hover a theme to preview it, click to keep it{follow() ? ` for ${slot() === "day" ? "Day" : "Night"}` : ""}. Terminals and the editor change too. Each
        project keeps its own background, dim, dither and transparency (the project's Appearance); they redraw in the theme's canvas colours.
      </p>
    </>
  );
}

const ACCENTS = ["#7aa2f7", "#bb9af7", "#ff5fa2", "#f7768e", "#ff9e64", "#e0af68", "#9ece6a", "#2ac3de"];

/** Style: what sits on top of any theme. The Type section (fonts) and Keys follow it in Settings.tsx. */
export function StyleSection() {
  const own = () => app.settings.projectColors !== false;
  const accent = () => app.settings.accent;
  const themeAccent = () => now().colors.accent;
  const size = () => textSizeOf(app.settings.textSize);
  return (
    <>
      <h4>Accent</h4>
      <div class="row">
        <button
          type="button"
          class="rc-switch"
          role="switch"
          aria-checked={own()}
          title="On: the active project's accent colours the app, and each project's tile uses its own. Off: one accent for everything."
          onClick={() => setSettings({ projectColors: own() ? false : undefined })}
        >
          <span class="track" />
          Projects keep their own colour
        </button>
      </div>
      <div class="th-accents" classList={{ off: own() }} aria-disabled={own()}>
        <button type="button" class="acc auto" aria-pressed={!accent()} style={{ "--c": themeAccent() }} title="The theme's accent" onClick={() => setSettings({ accent: undefined, projectColors: false })} />
        <For each={ACCENTS}>
          {(a) => <button type="button" class="acc" aria-pressed={accent() === a} style={{ "--c": a }} title={a} onClick={() => setSettings({ accent: a, projectColors: false })} />}
        </For>
        <label class="acc custom" classList={{ on: !!accent() && !ACCENTS.includes(accent()!) }} style={{ "--c": accent() ?? "#888888" }} title="Any colour">
          <Icon name="pipette" size={11} />
          <input type="color" value={accent() ?? themeAccent()} onInput={(e) => setSettings({ accent: e.currentTarget.value, projectColors: false })} />
        </label>
      </div>
      <p class="note">{own() ? "Each project's accent colours the app while it is active. Pick an accent to use one everywhere instead." : "One accent for the whole app, project tiles included. The first swatch is the theme's own."}</p>
      <h4>Layout</h4>
      <div class="row">
        Density
        <Seg label="Density" value={app.settings.density ?? "cozy"} options={[["compact", "Compact"], ["cozy", "Cozy"], ["roomy", "Roomy"]]} onPick={(v) => setSettings({ density: v === "cozy" ? undefined : v })} />
      </div>
      <div class="row">
        Corners
        <Seg label="Corners" value={app.settings.corners ?? "soft"} options={[["sharp", "Sharp"], ["soft", "Soft"], ["round", "Round"]]} onPick={(v) => setSettings({ corners: v === "soft" ? undefined : v })} />
      </div>
      <div class="row">
        Windows
        <Seg
          label="Windows"
          value={app.settings.chrome ?? "flat"}
          options={[["flat", "Flat", "A border, no shadow"], ["lifted", "Lifted", "A soft shadow under each window"], ["glass", "Glass", "Frosted: the project's background shows through"]]}
          onPick={(v) => setSettings({ chrome: v === "flat" ? undefined : v })}
        />
      </div>
      <div class="row">
        Window gap
        <input type="range" min={0} max={Math.min(GAP_MAX, 24)} step={2} value={app.gap} onInput={(e) => setGap(+e.currentTarget.value)} />
        <span class="th-val">{app.gap}px</span>
      </div>
      <h4>Text size</h4>
      <div class="row">
        Text size
        <input type="range" min={TEXT_MIN} max={TEXT_MAX} step={0.5} value={size()} onInput={(e) => setSettings({ textSize: +e.currentTarget.value === TEXT_SIZE ? undefined : +e.currentTarget.value })} />
        <span class="th-val">{size()}px</span>
      </div>
      <p class="note">Menus, panels, tabs and the editor. Terminals keep their own size. Style sits on top of whichever theme is active, so switching themes keeps it.</p>
    </>
  );
}

/** Customize: the theme in use, its colours editable. Editing a built-in makes an editable copy of it first. */
export function CustomizeSection() {
  const t = chosenTheme;
  const mine = () => t().by === "you";
  let timer = 0;

  /** The theme to change: this one if it is yours, else a copy of it that becomes the chosen theme.
   *  A drag sends many inputs before the copy is saved; they all wait for the one copy. */
  let copying: Promise<ThemeDef> | null = null;
  const editable = async (): Promise<ThemeDef> => {
    if (copying) {
      const made = await copying;
      return customThemes().find((x) => x.id === made.id) ?? made;
    }
    if (mine()) return t();
    copying = addTheme(`${t().name} (mine)`, t().kind, t().colors, t().name);
    try {
      return await copying;
    } finally {
      copying = null;
    }
  };

  const setColor = async (k: ColorKey, v: string, save: boolean) => {
    const base = await editable();
    const next: ThemeDef = { ...base, colors: { ...base.colors, [k]: v } };
    setCustomThemes(customThemes().map((x) => (x.id === next.id ? next : x)));
    setRev((n) => n + 1);
    themesChanged();
    clearTimeout(timer);
    if (save) timer = window.setTimeout(() => void saveTheme(next), 150);
  };
  const rename = (name: string) => {
    if (!mine()) return;
    void saveTheme({ ...t(), name: name.trim() || "Untitled" });
  };
  const duplicate = () => void addTheme(`${t().name} copy`, t().kind, t().colors, t().base ?? t().name).then(() => flash("copied: rename it above"));
  const remove = async () => {
    const gone = t();
    if (!gone.file) return;
    try {
      await invoke("theme_remove", { file: gone.file });
    } catch (e) {
      return flash(`can't delete ${gone.file}: ${e}`);
    }
    const back = THEMES.find((b) => b.name === gone.base)?.id;
    const s = app.settings;
    if (s.theme === gone.id) setTheme(back ?? (gone.kind === "light" ? DEFAULT_DAY : DEFAULT_NIGHT));
    if (s.themeDay === gone.id) setApp("settings", "themeDay", undefined);
    if (s.themeNight === gone.id) setApp("settings", "themeNight", undefined);
    setCustomThemes(customThemes().filter((x) => x.id !== gone.id));
    setRev((n) => n + 1);
    themesChanged();
    flash(`deleted ${gone.name}`);
  };
  const showFolder = async () => {
    try {
      const dir = await invoke<string>("themes_folder");
      await revealItemInDir(dir);
    } catch (e) {
      flash(`can't open the themes folder: ${e}`);
    }
  };
  const READABLE: ColorKey[] = ["text", "muted", "accent", "ok", "warn", "bad", "violet", "blue", "cyan"];

  return (
    <>
      <div class="th-edit-head">
        <Dots t={t()} />
        <div class="nm">
          <input value={t().name} readOnly={!mine()} spellcheck={false} aria-label="Theme name" onChange={(e) => rename(e.currentTarget.value)} />
          <small>{mine() ? `yours · ${t().kind}${t().base ? ` · based on ${t().base}` : ""} · ${t().file}` : `built in · ${t().kind} · by ${t().by}`}</small>
        </div>
      </div>
      <div class="th-btns">
        <button type="button" class="set-btn" onClick={duplicate}><Icon name="copy" size={12} />Duplicate</button>
        <button type="button" class="set-btn" onClick={() => openExport(t())}><Icon name="download" size={12} />Export</button>
        <button type="button" class="set-btn" onClick={() => openImport()}><Icon name="upload" size={12} />Import</button>
        <Show when={mine()}><button type="button" class="set-btn" onClick={() => void remove()}><Icon name="trash-2" size={12} />Delete</button></Show>
        <button type="button" class="set-btn" onClick={() => void showFolder()}><Icon name="folder-open" size={12} />Themes folder</button>
      </div>
      <p class="note">{mine() ? "Changes show everywhere as you drag, and save to the theme's file." : "Editing a built-in theme makes an editable copy of it, chosen in its place."}</p>
      <For each={COLOR_GROUPS}>
        {([group, keys]) => (
          <>
            <h4>{group}</h4>
            <div class="th-tokens">
              <For each={keys}>
                {([k, label]) => {
                  const v = () => t().colors[k];
                  const ratio = () => (READABLE.includes(k) ? contrast(v(), t().colors.bg) : null);
                  return (
                    <label class="th-tok">
                      <span class="sw" style={{ "--c": v() }}>
                        <input type="color" value={v()} onInput={(e) => void setColor(k, e.currentTarget.value, false)} onChange={(e) => void setColor(k, e.currentTarget.value, true)} />
                      </span>
                      <span class="tn">{label}</span>
                      <Show when={ratio()}>
                        {(r) => <span class={`contrast ${r() >= 4.5 ? "good" : r() >= 3 ? "meh" : "bad"}`} title="Contrast against Window: 4.5 reads well, under 3 is hard to read">{r().toFixed(1)}</span>}
                      </Show>
                      <span class="var">--{k}</span>
                      <span class="tv">{v()}</span>
                    </label>
                  );
                }}
              </For>
            </div>
          </>
        )}
      </For>
      <Show when={badFiles().length}>
        <h4>Files that aren't themes</h4>
        <For each={badFiles()}>{(b) => <p class="note warn">{b}</p>}</For>
      </Show>
      <p class="note">
        Themes are JSON in <code>~/.tri-code/themes/</code>. Drop a file in and it shows up here; VS Code colour themes (<code>.json</code>) and iTerm schemes (<code>.itermcolors</code>) import too.
      </p>
    </>
  );
}

// ── Export and Import ─────────────────────────────────────────────────────────────────────

type Dlg = { kind: "export" | "import"; title: string; hint: string; text: string; err: string };
const [dlg, setDlg] = createSignal<Dlg | null>(null);

function openExport(t: ThemeDef) {
  setDlg({ kind: "export", title: `Export “${t.name}”`, hint: `Its file is ${t.file ? `~/.tri-code/themes/${t.file}` : fileNameOf(t.name)}. Share the JSON; any tri-code can import it.`, text: toFile(t), err: "" });
}

const SAMPLE = JSON.stringify(
  { name: "Forest", kind: "dark", colors: { bg: "#1b2420", panel: "#151d19", canvas: "#101613", line: "#2a3a31", hover: "#1f2b25", raised: "#273730", text: "#dfe9df", muted: "#7f9487", accent: "#7fd18b" } },
  null,
  2,
);

export function openImport() {
  setDlg({ kind: "import", title: "Import a theme", hint: "Paste a tri-code theme, a VS Code colour theme or an iTerm scheme, or choose a file. Colours it leaves out come from tri-code's own.", text: SAMPLE, err: "" });
}

/** Mount inside Settings › Appearance. */
export function ThemeDialog() {
  const chooseFile = async () => {
    const path = await openDialog({ title: "Import a theme", multiple: false, directory: false, filters: [{ name: "Themes", extensions: ["json", "itermcolors", "jsonc"] }] });
    if (typeof path !== "string") return;
    try {
      const text = await invoke<string>("config_read", { path });
      const name = path.split(/[\\/]/).pop()!.replace(/\.(json|jsonc|itermcolors)$/i, "");
      setDlg((d) => d && { ...d, text, err: "", hint: `From ${name}. Import adds it to your themes.` });
    } catch (e) {
      setDlg((d) => d && { ...d, err: String(e) });
    }
  };
  const doImport = async () => {
    const d = dlg();
    if (!d) return;
    const parsed = parseTheme(d.text);
    if (typeof parsed === "string") return setDlg({ ...d, err: parsed });
    const t = await addTheme(parsed.name, parsed.kind, completeColors(parsed.kind, parsed.colors), parsed.base ?? "import");
    setDlg(null);
    flash(`imported ${t.name}`);
  };
  const copy = () => {
    const d = dlg();
    if (!d) return;
    navigator.clipboard.writeText(d.text).then(() => flash("theme JSON copied"), (e) => setDlg({ ...d, err: String(e) }));
  };
  return (
    <Show when={dlg()}>
      {(d) => (
        <div class="th-dlg" role="dialog" aria-label={d().title} onPointerDown={(e) => e.target === e.currentTarget && setDlg(null)}>
          <div class="box">
            <h3>{d().title}</h3>
            <p class="note">{d().hint}</p>
            <textarea spellcheck={false} value={d().text} readOnly={d().kind === "export"} onInput={(e) => setDlg({ ...d(), text: e.currentTarget.value, err: "" })} />
            <div class="err">{d().err}</div>
            <div class="th-btns end">
              <Show when={d().kind === "import"}><button type="button" class="set-btn" onClick={() => void chooseFile()}><Icon name="folder-open" size={12} />Choose file…</button></Show>
              <span class="grow" />
              <button type="button" class="set-btn" onClick={() => setDlg(null)}>Close</button>
              <Show when={d().kind === "import"} fallback={<button type="button" class="set-btn primary" onClick={copy}><Icon name="copy" size={12} />Copy JSON</button>}>
                <button type="button" class="set-btn primary" onClick={() => void doImport()}>Import</button>
              </Show>
            </div>
          </div>
        </div>
      )}
    </Show>
  );
}

// ── The status line's theme chip ──────────────────────────────────────────────────────────

export function ThemeChip() {
  return (
    <button type="button" class="themechip" title="Switch theme (Alt+Shift+T)" onClick={() => openThemeSwitch()}>
      <Dots t={now()} />
      <span>{now().name}</span>
    </button>
  );
}

// ── Switch theme ──────────────────────────────────────────────────────────────────────────

const [open, setOpen] = createSignal(false);
export const themeSwitchOpen = open;
export const openThemeSwitch = () => setOpen(true);
export const closeThemeSwitch = () => {
  previewTheme(null);
  setOpen(false);
};
export const toggleThemeSwitch = () => (open() ? closeThemeSwitch() : openThemeSwitch());

/** Mount once (in App). */
export function ThemeSwitch() {
  return (
    <Show when={open()}>
      <SwitchBox />
    </Show>
  );
}

function SwitchBox() {
  const [q, setQ] = createSignal("");
  const start = currentTheme().id;
  const rows = createMemo(() => {
    const s = q().trim().toLowerCase();
    const hit = themesList().filter((t) => t.name.toLowerCase().includes(s));
    return [...hit.filter((t) => t.kind === "dark"), ...hit.filter((t) => t.kind === "light")];
  });
  const [hi, setHi] = createSignal(Math.max(0, rows().findIndex((t) => t.id === start)));
  let listEl!: HTMLDivElement;

  const show = (k: number) => {
    const n = rows().length;
    if (!n) return;
    k = Math.max(0, Math.min(n - 1, k));
    setHi(k);
    previewTheme(rows()[k].id);
    listEl?.querySelector(`[data-k="${k}"]`)?.scrollIntoView({ block: "nearest" });
  };
  const keep = (k = hi()) => {
    const t = rows()[k];
    if (!t) return;
    chooseTheme(t.id);
    setOpen(false);
    flash(`theme: ${t.name}`);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") show(hi() + 1);
    else if (e.key === "ArrowUp") show(hi() - 1);
    else if (e.key === "PageDown") show(hi() + 6);
    else if (e.key === "PageUp") show(hi() - 6);
    else if (e.key === "Enter") keep();
    else if (e.key === "Escape") closeThemeSwitch();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const onDown = (e: PointerEvent) => {
    if (!(e.target as Element).closest(".theme-pal, .themechip")) closeThemeSwitch();
  };
  onMount(() => document.addEventListener("pointerdown", onDown));
  onCleanup(() => document.removeEventListener("pointerdown", onDown));

  const group = (k: number) => {
    const t = rows()[k], prev = rows()[k - 1];
    return !prev || prev.kind !== t.kind ? (t.kind === "dark" ? "Dark" : "Light") : null;
  };

  return (
    <div class="gtf pal theme-pal" role="dialog" aria-label="Switch theme">
      <div class="gin">
        <Icon name="palette" size={14} />
        <input
          ref={(el) => requestAnimationFrame(() => el.focus())}
          spellcheck={false}
          autocomplete="off"
          placeholder="Switch theme"
          aria-label="Search themes"
          onInput={(e) => {
            setQ(e.currentTarget.value);
            show(0);
          }}
          onKeyDown={onKey}
        />
      </div>
      <div class="glist" role="listbox" ref={listEl}>
        <Show when={rows().length} fallback={<div class="gnone">No theme matches “{q().trim()}”</div>}>
          <For each={rows()}>
            {(t, k) => (
              <>
                <Show when={group(k())}>{(g) => <h5>{g()}</h5>}</Show>
                <button
                  type="button"
                  class="grow prow"
                  classList={{ hi: k() === hi() }}
                  data-k={k()}
                  role="option"
                  aria-selected={k() === hi()}
                  onMouseMove={() => hi() !== k() && show(k())}
                  onClick={() => keep(k())}
                >
                  <Dots t={t} />
                  <span class="gn">{t.name}</span>
                  <span class="ph">{t.id === start ? "current" : t.by === "you" ? "yours" : t.by === "community" ? "community" : ""}</span>
                </button>
              </>
            )}
          </For>
        </Show>
      </div>
      <div class="gfoot">
        <span>↑↓ preview</span>
        <span>↵ keep</span>
        <span>Esc go back</span>
        <span class="src">{followsSystem(app.settings) ? `following the OS: sets the ${osDark() ? "Night" : "Day"} theme` : "Settings › Appearance for Day and Night"}</span>
      </div>
    </div>
  );
}
