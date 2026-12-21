// App-wide settings: a dialog with a page per topic. The Settings button at the foot of the
// sidebar opens it on the page used last; the toolbar's ? button and the "help" hotkey open the
// Hotkeys page. Chosen from design/settings-hotkeys.html; the Appearance page from variant B of
// design/settings-appearance.html. The search over every page, and the pages as cards of rows,
// from design/settings-search.html (variant A): typing swaps the page for every matching row,
// grouped by page and section and still working, and counts the matches beside each page.

import { invoke } from "@tauri-apps/api/core";
import { For, Show, batch, createMemo, createResource, type JSX } from "solid-js";
import { createStore } from "solid-js/store";
import { Dynamic } from "solid-js/web";
import { AgentState, DRAFT_COMMAND, envIcon, envName, isLocalHost, GAP_MAX, GIT_TINT, GitColor, app, setSettings, setDraftCommand, setDiffDefault, setFont, setGap, setGitColor, setGitTint, setMonoGutter, setPreview, setClaudeUsage, setClaudeDailyTarget, setMedia, setLinkedFolders, setEnvHeaders, setClaudePace, setClaudeTargetSound, setCommandCodeUsage, setSignalColor, setSkipFolders, setWorktreeAgent, skipFolders, worktreeAgent } from "../../shared/state/state";
import { type FontKind, fontMissing } from "../../shared/look";
import { AppearanceBody } from "./ThemeSettings";
import { applySignalColors, playSound, SignalsForm, SoundSelect } from "../../modules/signals";
import { keyOf } from "../../shared/keys/keymap";
import { Icon } from "../../shared/ui/lucide";
import { Modal } from "../../shared/ui/Modal";
import { Caps, Key, KeyList } from "../../shared/keys/Keys";
import { FindContext, OnOff, Seg, Section, Setting, findWords } from "../../shared/ui/settings";
import { HotkeysPage } from "./HotkeySettings";
import { RemotePage } from "../../modules/phone";
import { BrowserPage } from "../../modules/browser";
import { NewsPage } from "../../modules/news";
import { AgentsPage } from "../../modules/agents";
import { ToolsPage } from "../agenttools/ToolSettings";
import { BackupPage } from "./Backup";
import { CliPage } from "../cli/CliSettings";
import { SandboxPage } from "../../modules/sandbox";
import { LanguagesPage } from "../../shared/codemirror/LangSettings";
import { PREVIEWS, previewOn } from "../../shared/preview";
import { type SettingsPage, closeSettings, pageShown, setSettingsPage, setSettingsQuery, settingsPage, settingsQuery } from "../../shared/nav";
import { openEnvDialog } from "../../modules/environments";
import { openWelcome } from "../../modules/welcome";
import { ICON_THEMES, type IconTheme } from "../../shared/ui/fileicons";
import { FileIcon } from "../../modules/editor";
import "../files.css";
import { linksOn } from "../../shared/links";

/** Settings › Preview: each preview feature with its own switch, all off until turned on. */
function PreviewPage() {
  return (
    <Section title="Preview features" note="Still being built and off by default. Turn one on to try it. Off, it is hidden everywhere; turning it on again brings back what it made.">
      <For each={PREVIEWS}>
        {(f) => (
          <Setting label={<span class="set-ic"><Icon name={f.icon} size={13} />{f.name}</span>} desc={f.about} keywords="preview experimental beta">
            <OnOff label={f.name} on={previewOn(f.id)} set={(on) => setPreview(f.id, on)} />
          </Setting>
        )}
      </For>
    </Section>
  );
}


/** One font's row: a dropdown of what's installed, with a warning if the saved font isn't. */
function FontRow(props: { kind: FontKind; name: string; desc: string; fonts: string[] | null; installed: string[] | null }) {
  const saved = () => (props.kind === "ui" ? app.settings.fontUi : app.settings.fontMono);
  // A saved font stays in the list while it's missing, or the dropdown would say Default.
  const options = () => {
    const s = saved();
    return s && !props.fonts?.includes(s) ? [s, ...(props.fonts ?? [])] : props.fonts ?? [];
  };
  return (
    <Setting
      label={props.name} desc={props.desc} keywords="font typeface" changed={!!saved()} onReset={() => setFont(props.kind, undefined)}
      resetTitle={`Back to the default ${props.name.toLowerCase()} font`}
      below={<Show when={fontMissing(saved(), props.installed)}><p class="font-missing">{saved()} isn't installed here, so the default is showing. It comes back when the font does.</p></Show>}
    >
      <select class="set-select" aria-label={`${props.name} font`} value={saved() ?? ""} onChange={(e) => setFont(props.kind, e.currentTarget.value)}>
        <option value="">Default</option>
        <For each={options()}>{(f) => <option value={f} selected={f === saved()}>{f}</option>}</For>
      </select>
    </Setting>
  );
}

const ICON_SAMPLE: [string, boolean, boolean, number][] = [
  ["src", true, true, 0], ["FileList.tsx", false, false, 1], ["files.css", false, false, 1], ["docs", true, false, 0],
  ["node_modules", true, false, 0], ["Cargo.toml", false, false, 0], ["package.json", false, false, 0], ["README.md", false, false, 0],
];

function FileIconsSection() {
  const theme = () => app.settings.fileIcons ?? "classic";
  return (
    <Section title="File icons" note={<>The palette's <b>File Icon Theme…</b> previews each one as you move through them.</>}>
      <Setting label="Icon theme" desc="The editor's file tree, its tabs and Go to File." keywords="file icons tree">
        <Seg<IconTheme> label="File icon theme" value={theme()} items={ICON_THEMES.map((t) => [t.id, t.name, t.blurb] as const)}
          set={(v) => setSettings({ fileIcons: v === "classic" ? undefined : v })} />
      </Setting>
      <Show when={theme() === "atom" || theme() === "material"}>
        <Setting label="Folders" keywords="file icons">
          <Seg label="Folders" value={!!app.settings.iconPlainFolders}
            items={[[false, "By name", "src, docs, assets… each in its own colour and badge"], [true, "Plain", "Every folder the same grey"]]}
            set={(v) => setSettings({ iconPlainFolders: v || undefined })} />
        </Setting>
      </Show>
      <Show when={theme() === "atom"}>
        <Setting label="Open folders" keywords="file icons">
          <Seg label="Open folders" value={!!app.settings.iconFilledOpen}
            items={[[false, "Hollow", "Expanded folders as an outline"], [true, "Filled", "Expanded folders like closed ones"]]}
            set={(v) => setSettings({ iconFilledOpen: v || undefined })} />
        </Setting>
        <Setting label="Colour" keywords="file icons color mono">
          <Seg label="Icon colour" value={!!app.settings.iconMono}
            items={[[false, "Coloured", "Each kind of file in its own colour"], [true, "Mono", "Every icon in the text colour"]]}
            set={(v) => setSettings({ iconMono: v || undefined })} />
        </Setting>
      </Show>
      <div class="icon-sample" aria-hidden="true">
        <For each={ICON_SAMPLE}>
          {([name, dir, open, depth]) => (
            <div class="frow" classList={{ dir }} style={{ "padding-left": `${6 + depth * 12}px` }}>
              <span class="fchev" classList={{ open }}>{dir ? <Icon name="chevron-right" size={12} /> : ""}</span>
              <FileIcon name={name} dir={dir} open={open} />
              <span class="fname">{name}</span>
            </div>
          )}
        </For>
      </div>
    </Section>
  );
}

function AppearancePage() {
  const [fonts] = createResource(() => invoke<{ all: string[]; mono: string[] }>("font_list").catch((e) => {
    console.warn("font_list failed:", e);
    return null;
  }));
  return (
    <AppearanceBody
      style={
        <>
          <Section title="Keys">
            <Setting label="Key colour" desc="Every key the app draws, in hints, panels, dialogs and Settings." keywords="keycap hotkey colour">
              <KeyList keys={["Shift", "W"]} class="key-sample" />
              <Seg label="Key colour" value={app.settings.accentKeys !== false}
                items={[[false, "Neutral", "Plain keys, like a keyboard's"], [true, "Accent", "Keys in the project's accent colour"]]}
                set={(accent) => setSettings({ accentKeys: accent ? undefined : false })} />
            </Setting>
          </Section>
          <FileIconsSection />
          <Section title="Fonts">
            <FontRow kind="ui" name="Interface" desc="Menus, panels and labels." fonts={fonts()?.all ?? null} installed={fonts()?.all ?? null} />
            <FontRow kind="mono" name="Code" desc="Terminals, the editor and diffs, so only monospaced fonts are listed." fonts={fonts()?.mono ?? null} installed={fonts()?.all ?? null} />
            <div class="font-sample" aria-hidden="true">
              <div class="ui"><b>Open project</b><span>Worktrees and agents</span></div>
              <pre>
                <span class="fs-dir">~/tri-code</span> $ git status{"\n"}
                <span class="fs-add">A</span> src/Settings.tsx  <span class="fs-mod">M</span> src/styles.css{"\n"}
                0O 1lI {"{}[]"} =&gt; != &lt;= ===
              </pre>
            </div>
          </Section>
        </>
      }
    />
  );
}

function FilesPage() {
  return (
    <>
      <Section title="Go to File">
        <Setting
          label="Skip folders" wide keywords="ignore exclude search node_modules"
          desc={<>Folder names, separated by commas or spaces, that Go to File never looks in, gitignored or not. <code>.git</code> is always skipped. Takes effect the next time the box opens.</>}
          changed={!!app.settings.skipFolders} onReset={() => setSkipFolders(undefined)} resetTitle="Back to the default list"
        >
          <textarea
            class="set-text"
            rows={2}
            spellcheck={false}
            aria-label="Skip folders"
            value={skipFolders().join(", ")}
            title="Folder names, wherever they are. Gitignored files elsewhere are still found."
            onChange={(e) => setSkipFolders(e.currentTarget.value.split(/[,\s]+/))}
          />
        </Setting>
      </Section>
      <Section title="Linked folders">
        <Setting
          label="Linked folders" keywords="link roots"
          desc={<>Other folders beside a project's own: an extra root each in the Editor's tree, and their files in Go to File. A project on an ssh host can link a folder there or on this computer. Link one from the tree's header or Link folder… in <Caps id="palette" />. Off, they are hidden and each project's links are kept for when it is on again.</>}
        >
          <OnOff label="Linked folders" on={linksOn()} set={setLinkedFolders} />
        </Setting>
      </Section>
      <Section title="Diffs">
        <Setting
          label="Layout" keywords="diff unified split side by side"
          desc="For the git window and the editor's Diff, in every project. The toggle in a diff still switches one project; choosing here resets them all. Split shows unified in a pane narrower than about 660px."
        >
          <Seg label="Diff layout" value={app.settings.diffMode ?? "split"}
            items={[["unified", "Unified", "Stacked: removed lines above the added ones", "rows-2"], ["split", "Split", "Side by side: before on the left, after on the right", "columns-2"]]}
            set={setDiffDefault} />
        </Setting>
      </Section>
    </>
  );
}

const GIT_COLORS: { key: GitColor; name: string; letter: string; cls: string }[] = [
  { key: "add", name: "Added and untracked", letter: "A", cls: "s-A" },
  { key: "del", name: "Deleted", letter: "D", cls: "s-D" },
  { key: "mod", name: "Modified", letter: "M", cls: "s-M" },
  { key: "ren", name: "Renamed and copied", letter: "R", cls: "s-R" },
];

/** The theme's colour for a --git-* token, as #rrggbb for the colour input. */
function themeColor(key: GitColor) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(`--git-${key}`).trim();
  return /^#[0-9a-f]{6}$/i.test(v) ? v : "#888888";
}

const SIGNAL_COLORS: { key: AgentState; name: string }[] = [
  { key: "working", name: "Working" },
  { key: "blocked", name: "Needs you" },
  { key: "done", name: "Done" },
  { key: "error", name: "Error" },
];

/** The theme's colour for a --state-* token, as #rrggbb for the colour input. */
function signalThemeColor(key: AgentState) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(`--state-${key}`).trim();
  return /^#[0-9a-f]{6}$/i.test(v) ? v : "#888888";
}

/** Settings › Environments: the machines projects run on, as the Welcome window's Machines step. */
function EnvironmentsPage() {
  return (
    <Section title="Environments" note="Projects are grouped by Environment in the sidebar. A host needs ssh that logs in with a key, and ideally shpool. To remove one, right-click its header in the sidebar.">
      <For each={app.environments}>
        {(h) => (
          <Setting label={<span class="set-ic"><Icon name={envIcon(h)} size={14} />{envName(h)}</span>} desc={isLocalHost(h) ? "this computer" : `over ssh · ${h}`} keywords="machine host ssh remote server">
            <button type="button" class="set-btn" onClick={() => openEnvDialog(h)}>Edit…</button>
          </Setting>
        )}
      </For>
      <Setting label="Add an ssh host" desc="Another machine to run projects on." keywords="machine host ssh remote server new environment">
        <button type="button" class="set-btn" onClick={() => openEnvDialog()}><Icon name="plus" size={12} />Add…</button>
      </Setting>
    </Section>
  );
}

function SignalsPage() {
  // Applied at once, so the picker reads the theme's colour again straight after a reset.
  const pick = (key: AgentState, color: string | undefined) =>
    batch(() => {
      setSignalColor(key, color);
      applySignalColors();
    });
  return (
    <>
      <Section title="Sounds and alerts">
        <Setting
          label="Every project" wide desc="The status line's bell opens the same."
          keywords="sound audio volume alert notification desktop do not disturb dnd my sounds needs you blocked done error badge"
        >
          <div class="set-signals"><SignalsForm /></div>
        </Setting>
      </Section>
      <Section title="Colours" note="Used by the project and workspace badges, the tabs, the status line, window borders and the agent chip. Working is blue; the others follow the theme. A colour you pick is kept in light and dark; its reset button goes back to the theme's.">
        <For each={SIGNAL_COLORS}>
          {(s) => (
            <Setting
              label={<span class={`set-ic signal-color s-${s.key}`}><span class={`sg s-${s.key}`} />{s.name}</span>} keywords="colour color signal badge"
              changed={!!app.settings.signalColors?.[s.key]} onReset={() => pick(s.key, undefined)} resetTitle="Back to the theme's colour"
            >
              <input
                type="color"
                class="set-color"
                aria-label={`${s.name} colour`}
                value={app.settings.signalColors?.[s.key] ?? signalThemeColor(s.key)}
                onInput={(e) => pick(s.key, e.currentTarget.value)}
              />
            </Setting>
          )}
        </For>
      </Section>
    </>
  );
}

/** The three Draft Commands. Each example is a Claude Code command and the same model through pi. */
const DRAFT_ROWS = [
  { kind: "commit", name: "Commit message", examples: ['claude -p --model claude-haiku-5-5 --tools ""', "pi -p --model commandcode/claude-haiku-5-5 --no-tools --no-session"] },
  { kind: "pr", name: "Pull request", examples: ['claude -p --model claude-sonnet-5-5 --tools ""', "pi -p --model commandcode/claude-sonnet-5-5 --no-tools --no-session"] },
  { kind: "review", name: "Review", examples: ['claude -p --model opus --tools ""', "pi -p --model commandcode/claude-opus-5-5 --no-tools --no-session"] },
] as const;

function GitPage() {
  return (
    <>
      <Section title="Colours" note="Used by the git window, diffs, the file tree's status marks and the status line. A colour you pick is kept in light and dark; its reset button goes back to the theme's.">
        <For each={GIT_COLORS}>
          {(c) => (
            <Setting
              label={<span class="set-ic"><span class={`g-st ${c.cls}`}>{c.letter}</span>{c.name}</span>} keywords="colour color status"
              changed={!!app.settings.gitColors?.[c.key]} onReset={() => setGitColor(c.key, undefined)} resetTitle="Back to the theme's colour"
            >
              <input type="color" class="set-color" aria-label={`${c.name} colour`} value={app.settings.gitColors?.[c.key] ?? themeColor(c.key)} onInput={(e) => setGitColor(c.key, e.currentTarget.value)} />
            </Setting>
          )}
        </For>
        <Setting
          label="Diff line highlight" desc="How strongly added and removed lines are tinted." keywords="tint colour color"
          changed={app.settings.gitTint !== undefined} onReset={() => setGitTint(undefined)}
        >
          <input type="range" class="set-range" aria-label="Diff line highlight" min="0" max="60" step="2" value={String(app.settings.gitTint ?? GIT_TINT)} onInput={(e) => setGitTint(+e.currentTarget.value)} />
          <span class="set-val">{app.settings.gitTint ?? GIT_TINT}%</span>
        </Setting>
        <div class="git-preview" aria-hidden="true">
          <For each={[["", 41, 41, "export function togglePin(id: string) {"], ["d", 42, "", "  edit(id, (p) => { p.pinned = !p.pinned; });"], ["a", "", 42, "  edit(id, (p) => (p.pinned = !p.pinned));"], ["", 43, 43, "}"]] as const}>
            {([k, o, n, t]) => (
              <div class={`dv-urow ${k}`}>
                <span class="ln">{o}</span><span class="ln">{n}</span><span class="mk">{k === "a" ? "+" : k === "d" ? "−" : ""}</span><span class="tx">{t}</span>
              </div>
            )}
          </For>
        </div>
      </Section>
      <Section title="Worktrees">
        <Setting
          label="New worktree opens" desc="The command the New worktree dialog starts with under “and open”; you can pick more there." keywords="branch agent command"
          changed={app.settings.worktreeAgent !== undefined} onReset={() => setWorktreeAgent(undefined)} resetTitle="Back to the first agent with a command"
        >
          <select class="set-select" aria-label="New worktree opens" value={worktreeAgent()} onChange={(e) => setWorktreeAgent(e.currentTarget.value)}>
            <For each={app.agents}>{(a) => <option value={a.id}>{a.name || "untitled"}</option>}</For>
            <option value="">nothing</option>
          </select>
        </Setting>
      </Section>
      <Section title="Drafts" note="Each command runs in the project folder on the project's host, with the prompt on stdin. Its stdout is the draft. A failure on stderr, or a non-zero exit, shows as ✦ draft failed.">
        <For each={DRAFT_ROWS}>
          {(d) => (
            <Setting
              label={d.name} wide keywords="draft command ai claude pi commit message pull request pr review"
              changed={app.settings.draftCommands?.[d.kind] !== undefined} onReset={() => setDraftCommand(d.kind, undefined)} resetTitle={`Back to ${DRAFT_COMMAND}`}
              below={<ul class="draft-eg"><For each={d.examples}>{(e) => <li>{e}</li>}</For></ul>}
            >
              <input
                type="text"
                class="set-input mono"
                spellcheck={false}
                aria-label={`${d.name} draft command`}
                value={app.settings.draftCommands?.[d.kind] ?? DRAFT_COMMAND}
                onChange={(e) => setDraftCommand(d.kind, e.currentTarget.value)}
              />
            </Setting>
          )}
        </For>
      </Section>
    </>
  );
}

function WindowsPage() {
  const steps = () => [keyOf("gap-less"), keyOf("gap-more")].filter(Boolean).join(" / ");
  return (
    <>
      <Section title="Windows">
        <Setting label="Gap between windows" desc={steps() ? `${steps()} step it.` : undefined} keywords="spacing margin padding">
          <span class="px">
            <input
              type="number" min={0} max={GAP_MAX} value={app.gap} aria-label="Gap between windows"
              onInput={(e) => e.currentTarget.value !== "" && setGap(+e.currentTarget.value)}
              onBlur={(e) => (e.currentTarget.value = String(app.gap))}
            />
            px
          </span>
        </Setting>
        <Setting label="Carousel gutter" desc="The space each side of the centred window. Leave it empty for auto; 0 hides the neighbours." keywords="mono peek neighbours">
          <span class="px">
            <input
              type="number" min={0} placeholder="auto" value={app.settings.monoGutter ?? ""} aria-label="Carousel gutter"
              onInput={(e) => setMonoGutter(e.currentTarget.value === "" ? undefined : +e.currentTarget.value)}
            />
            px
          </span>
        </Setting>
      </Section>
      <Section title="Sidebar">
        <Setting
          label="Environment headers" keywords="ssh host group"
          desc="Hidden, the projects run on as one list, still grouped by Environment. Right-click a project for its Environment, and a lock on its icon shows when it has a PIN. An Environment with no projects shows only in Open project."
        >
          <Seg label="Environment headers" value={app.settings.envHeaders ?? "show"}
            items={[["show", "Show", "A header over each Environment, always"], ["auto", "Auto", "Hidden while there's only one Environment"], ["hide", "Hide", "No headers: one list of projects"]]}
            set={setEnvHeaders} />
        </Setting>
      </Section>
      <Section title="Media">
        <Setting
          label="Media controls" keywords="music spotify play pause"
          desc={<>What this computer is playing (Spotify, a browser tab, anything in Windows' media flyout; MPRIS players through playerctl on Linux) shows above Settings in the sidebar, with play, pause, skip and seek. Hidden while nothing plays. <Caps id="media-play" /> plays or pauses, <Caps id="media-next" /> and <Caps id="media-prev" /> skip. Off, nothing is watched. Not on macOS yet.</>}
        >
          <OnOff label="Media controls" on={app.settings.media !== false} set={setMedia} />
        </Setting>
      </Section>
      <Section title="Status line">
        <Setting label="Claude usage" desc="The session and weekly limits at the bottom right, read with Claude Code's login every 5 minutes. Hidden, it isn't fetched." keywords="limits quota meter">
          <OnOff label="Claude usage" on={app.settings.claudeUsage !== false} set={setClaudeUsage} names={["Show", "Hide"]} />
        </Setting>
        <Setting label="Claude daily target" desc="A red line on Claude's week meter at where your daily target puts you by now: the target × days since the week began. Empty or 0 is off." keywords="pace budget limits">
          <span class="px">
            <input
              type="number" min={0} max={100} step={1} placeholder="off" value={app.settings.claudeDailyTarget ?? ""} aria-label="Claude daily target"
              onInput={(e) => setClaudeDailyTarget(e.currentTarget.value === "" ? undefined : +e.currentTarget.value)}
            />
            % / day
          </span>
        </Setting>
        <Setting label="Pace line moves" desc="Per day, it jumps to each day's full allowance at the day boundary; smoothly, it creeps forward through the day." keywords="claude daily target">
          <Seg label="Pace line moves" value={app.settings.claudePace ?? "day"} items={[["day", "Per day"], ["smooth", "Smoothly"]]} set={setClaudePace} />
        </Setting>
        <Setting label="Target warning sound" desc="A warning pops up above Claude's meter when the week gets within 5% of your daily target, and again when it passes it: once each a day, none after Not today. This is the sound it plays; Do not disturb silences it." keywords="claude daily target alert pace">
          <SoundSelect
            label="Target warning sound"
            value={app.settings.claudeTargetSound ?? "chime"}
            onPick={(id) => {
              setClaudeTargetSound(id);
              playSound(id);
            }}
          />
        </Setting>
        <Setting label="Command Code usage" desc="Command Code's 5-hour and weekly limits, read with its own login every 5 minutes. It shows nothing until you're signed in there, and is not fetched when hidden." keywords="limits quota meter">
          <OnOff label="Command Code usage" on={app.settings.commandCodeUsage !== false} set={setCommandCodeUsage} names={["Show", "Hide"]} />
        </Setting>
      </Section>
    </>
  );
}

const PAGES: { page: SettingsPage; name: string; icon: string; blurb: string; body: () => JSX.Element }[] = [
  { page: "appearance", name: "Appearance", icon: "palette", blurb: "The theme, keys, file icons and fonts.", body: AppearancePage },
  { page: "windows", name: "Windows", icon: "layout-panel-left", blurb: "The canvas, the sidebar and the status line.", body: WindowsPage },
  { page: "agents", name: "Agents", icon: "bot", blurb: "What the + menu offers, and agents that open windows.", body: AgentsPage },
  { page: "tools", name: "Agent tools", icon: "wrench", blurb: "What agents can do in tri-code, each switched on or off.", body: ToolsPage },
  { page: "environments", name: "Environments", icon: "server", blurb: "This computer and the ssh hosts projects run on.", body: EnvironmentsPage },
  { page: "files", name: "Files", icon: "folder-search", blurb: "Go to File, linked folders and diffs.", body: FilesPage },
  { page: "languages", name: "Languages", icon: "code", blurb: "Syntax grammars for the editor.", body: LanguagesPage },
  { page: "git", name: "Git", icon: "git-branch", blurb: "Colours, worktrees and drafted messages.", body: GitPage },
  { page: "sandbox", name: "Sandbox", icon: "shield", blurb: "Docker Sandboxes for Sandboxed Worktrees.", body: SandboxPage },
  { page: "signals", name: "Signals", icon: "bell", blurb: "Sounds, alerts and colours for what agents report.", body: SignalsPage },
  { page: "browser", name: "Browser", icon: "globe", blurb: "Browser windows and their profiles.", body: BrowserPage },
  { page: "news", name: "News", icon: "rss", blurb: "The topics the News window lists feeds under.", body: NewsPage },
  { page: "remote", name: "Remote", icon: "smartphone", blurb: "tri-code on your phone.", body: RemotePage },
  { page: "cli", name: "Command line", icon: "square-terminal", blurb: "The tri command, to open folders and files from a terminal.", body: CliPage },
  { page: "hotkeys", name: "Hotkeys", icon: "keyboard", blurb: "The modifier and every key.", body: HotkeysPage },
  { page: "backup", name: "Backup", icon: "archive", blurb: "Export this computer's configuration, or import one.", body: BackupPage },
  { page: "preview", name: "Preview", icon: "flask-conical", blurb: "Features still being built.", body: PreviewPage },
];

/** Matching Settings per page while searching; each adds and removes itself (settings.tsx). */
const [hits, setHits] = createStore<Partial<Record<SettingsPage, number>>>({});
const shownPages = () => PAGES.filter((o) => pageShown(o.page));

/** Every page, filtered to what matches the search, as one list. Pages and sections with no match hide. */
function Results(props: { open: (page: SettingsPage, section?: string) => void }) {
  const words = createMemo(() => findWords(settingsQuery()));
  const total = () => shownPages().reduce((n, o) => n + (hits[o.page] ?? 0), 0);
  return (
    <div class="set-results">
      <Show
        when={total()}
        fallback={
          <div class="set-empty">
            Nothing matches <b>“{settingsQuery().trim()}”</b>.
            <span>Try a word from a setting's name, such as <For each={["font", "port", "sound", "diff"]}>{(w, i) => <>{i() ? ", " : ""}<button type="button" onClick={() => setSettingsQuery(w)}>{w}</button></>}</For>.</span>
          </div>
        }
      >
        <div class="set-rhead"><b>{total() === 1 ? "1 setting" : `${total()} settings`}</b> match “{settingsQuery().trim()}”</div>
      </Show>
      <For each={shownPages()}>
        {(o) => (
          <div class="set-page" hidden={!hits[o.page]}>
            <button type="button" class="set-rpage" title={`Open ${o.name}`} onClick={() => props.open(o.page)}>
              <Icon name={o.icon} size={14} />{o.name}<Icon name="arrow-right" size={12} />
            </button>
            <FindContext.Provider
              value={{ words, page: o.name, count: (n) => setHits(o.page, (c) => (c ?? 0) + n), open: (section) => props.open(o.page, section) }}
            >
              <Dynamic component={o.body} />
            </FindContext.Provider>
          </div>
        )}
      </For>
    </div>
  );
}

/** Mount once (in App). Closes on a click outside it; Escape is handled in hotkeys.ts (escapeSettings). */
export function SettingsDialog() {
  let scroller!: HTMLElement;
  let search!: HTMLInputElement;
  const searching = () => !!settingsQuery().trim();
  /** Leave the search for `page`, scrolled to `section` and flashing it. */
  const open = (page: SettingsPage, section?: string) => {
    batch(() => {
      setSettingsQuery("");
      setSettingsPage(page);
    });
    requestAnimationFrame(() => {
      scroller.scrollTop = 0;
      const el = section && scroller.querySelector<HTMLElement>(`[data-section="${CSS.escape(section)}"]`);
      if (!el) return;
      el.scrollIntoView({ block: "start" });
      el.classList.remove("set-flash");
      void el.offsetWidth;
      el.classList.add("set-flash");
    });
  };
  const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
  const onKeyDown = (e: KeyboardEvent) => {
    const find = (e.key === "/" && !typing(e.target)) || (e.key.toLowerCase() === "f" && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey);
    if (!find) return;
    e.preventDefault();
    search.focus();
    search.select();
  };
  return (
    <Show when={settingsPage()}>
      {(p) => (
        <Modal label="Settings" onClose={closeSettings} onKeyDown={onKeyDown}>
          <div class="settings-dlg">
            <header>
              Settings <span>every project</span>
              <button type="button" class="x" title="Close (Esc)" aria-label="Close" onClick={closeSettings}><Icon name="x" size={14} /></button>
            </header>
            <nav aria-label="Settings pages">
              <label class="set-find">
                <Icon name="search" size={14} />
                <input
                  ref={search}
                  type="text"
                  role="searchbox"
                  placeholder="Search settings"
                  aria-label="Search settings"
                  spellcheck={false}
                  autocomplete="off"
                  autofocus
                  value={settingsQuery()}
                  onInput={(e) => {
                    setSettingsQuery(e.currentTarget.value);
                    scroller.scrollTop = 0;
                  }}
                />
                <Show when={settingsQuery()} fallback={<Key k="/" />}>
                  <button type="button" class="clr" title="Clear (Esc)" aria-label="Clear search" onClick={() => { setSettingsQuery(""); search.focus(); }}>
                    <Icon name="x" size={12} />
                  </button>
                </Show>
              </label>
              <div class="set-nav">
                <For each={shownPages()}>
                  {(o) => (
                    <button
                      type="button"
                      aria-current={!searching() && p() === o.page ? "page" : undefined}
                      classList={{ dim: searching() && !hits[o.page] }}
                      onClick={() => open(o.page)}
                    >
                      <Icon name={o.icon} size={14} />
                      <span class="nm">{o.name}</span>
                      <Show when={searching()} fallback={<Show when={o.page === "hotkeys"}><Caps id="help" /></Show>}>
                        <Show when={hits[o.page]}><span class="set-count">{hits[o.page]}</span></Show>
                      </Show>
                    </button>
                  )}
                </For>
              </div>
              <button type="button" class="rerun" title="The first-launch setup: theme, agents, signals, environments" onClick={() => { closeSettings(); openWelcome(); }}>
                <Icon name="rocket" size={14} />
                <span class="nm">Set up tri-code…</span>
              </button>
            </nav>
            <section class="settings-page" ref={scroller}>
              <Show
                when={!searching()}
                fallback={<Results open={open} />}
              >
                <Show when={PAGES.find((o) => o.page === p() && pageShown(o.page))} keyed>
                  {(o) => (
                    <div class="set-page">
                      <div class="set-phead">
                        <span class="set-ptile"><Icon name={o.icon} size={17} /></span>
                        <div><h2>{o.name}</h2><p>{o.blurb}</p></div>
                      </div>
                      <Dynamic component={o.body} />
                    </div>
                  )}
                </Show>
              </Show>
            </section>
          </div>
        </Modal>
      )}
    </Show>
  );
}
