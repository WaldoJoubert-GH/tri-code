// Commands: everything the Command Palette (Alt+X) can run, built fresh from the app's state
// each time it opens. The window actions that also have a hotkey live here, so the palette and
// hotkeys.ts run the same code and flash the same message.

import {
  ALL_SPACES, GAPS, Layout, Project, SPACES, Tab, activePage, activeProject, addTab, app, focusTab, focusedTab, goSpace, isPinned, spaceLabel, isRemote, live,
  lastMinimised, minimiseTab, promote, setApp, setGap, setLayout, setMedia, setSettings, setTabsAt, space, tabIcon, tabName, toggleMono, togglePin, visibleTabs, wsOf,
} from "../shared/state/state";
import { secondOpen } from "../shared/screens";
import { secondSupported, toggleSecond } from "./second/SecondWindow";
import { ICON_THEMES, type IconTheme, setPreviewTheme } from "../shared/ui/fileicons";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { requestClose } from "./Canvas";
import { sendWindow } from "./send";
import { isMac } from "../shared/keys/modkey";
import { openAppearance, toggleAppearance } from "../modules/appearance";
import { nextSignal, toggleDnd, toggleSignals } from "../modules/signals";
import { openSettings, toggleSettings } from "../shared/nav";
import { openThemeSwitch, setAppearanceTab } from "./settings/ThemeSettings";
import { chooseImport, exportConfig } from "./settings/Backup";
import { SECTIONS } from "./settings/config";
import { capsOf } from "../shared/keys/keymap";
import { setAboutOpen } from "./About";
import { toggleFeedback } from "./Feedback";
import { openProjectDialog } from "../modules/environments";
import { toggleSidebar } from "./Sidebar";
import { openIssuePanel } from "../modules/issues";
import { openEditor } from "../modules/editor";
import { openDockerPanel } from "../modules/docker";
import { openMonitorPanel } from "../modules/monitor";
import { openNewsPanel } from "../modules/news";
import { openWhatsAppPanel } from "../modules/whatsapp";
import { openCalcPanel } from "../modules/calc";
import { openWorkflowPanel } from "../modules/workflows";
import { openGitPanel } from "../modules/git";
import { connsOf, openDbWindow } from "../modules/db";
import { labelOf, openNewWorktree, removeWorktree } from "../modules/worktrees";
import { hotkeyKeys, hotkeyProblem, launchAgent, newShell, offeredIn, openAgentsPanel } from "../modules/agents";
import { appVersion, checkForUpdates, installUpdate, updateReady } from "./updater";
import { startTour } from "../modules/tour";
import { openWelcome } from "../modules/welcome";
import { flash } from "../shared/ui/ui";
import { currentMedia, mediaOn, mediaPlayPause, mediaSkip } from "../modules/media";
import { openLinkDialog } from "../modules/linked-folders";
import { linksOn } from "../shared/links";

export type Command = {
  /** Stable across openings, so the palette can remember recent picks. */
  id: string;
  title: string;
  group: "New" | "Window" | "Layout" | "Project" | "Signals" | "Media" | "Go to window" | "Switch project" | "App";
  /** The chord that also runs it, as <kbd> labels. */
  keys?: string[];
  /** Muted text after the title: a workspace, a process title, a host. */
  hint?: string;
  /** A lucide icon name, or a one-character glyph. */
  icon?: string;
  run: () => void;
  /** Instead of running, the palette lists these to pick from (a sub-picker, as VS Code's theme pickers). */
  choices?: () => Choice[];
  /** Called when the choices close, picked or not: undo what `preview` showed. */
  leave?: () => void;
};

/** One entry of a Command's choices. */
export type Choice = {
  id: string;
  title: string;
  hint?: string;
  /** The one in effect now: highlighted first and marked. */
  current?: boolean;
  /** Draws a sample of this File Icon Theme beside the title. */
  iconTheme?: IconTheme;
  /** Show it while highlighted, without keeping it. */
  preview?: () => void;
  run: () => void;
};

export const LAYOUT_NAMES: Record<Layout, string> = { master: "main + stack", grid: "grid", mono: "mono" };

export function cycleLayout(p: Project) {
  const order: Layout[] = ["master", "grid", "mono"];
  const next = order[(order.indexOf(space(p).layout) + 1) % order.length];
  setLayout(p.id, next);
  flash(LAYOUT_NAMES[next]);
}

export function stepGap(dir: 1 | -1) {
  // The next step past the current gap, which may be a typed value between steps.
  const gap = dir > 0 ? (GAPS.find((g) => g > app.gap) ?? Math.max(app.gap, GAPS[GAPS.length - 1]))
    : (GAPS.findLast((g) => g < app.gap) ?? 0);
  setGap(gap);
  flash(`gap ${app.gap}px`);
}

export function stepProject(p: Project, dir: 1 | -1) {
  const ids = app.projects.map((x) => x.id);
  const n = ids.length, i = ids.indexOf(p.id);
  setApp("activeProject", ids[(i + dir + n) % n]);
}

export function maximize(p: Project, f: Tab) {
  toggleMono(p.id, f.id);
  flash(space(p).mono ? "maximize" : "restore");
}

export function minimise(p: Project, f: Tab) {
  minimiseTab(p.id, f.id);
  flash(`${tabName(f)} minimised · its tab brings it back`);
}

export function restoreLast(p: Project) {
  const t = lastMinimised(p);
  if (!t) return flash("nothing minimised");
  focusTab(p.id, t.id);
  flash(`${tabName(t)} restored`);
}

export function makeMain(p: Project, f: Tab) {
  if (space(p).layout !== "master") return flash("promote works in Main + stack");
  promote(p.id, f.id);
  flash(`${tabName(f)} is main`);
}

export function workspace(p: Project, i: number) {
  goSpace(p.id, i);
  flash(`workspace ${spaceLabel(p, i)}`);
}

/** The workspace before or after this one, round from the last to the first. */
export function stepWorkspace(p: Project, dir: 1 | -1) {
  workspace(p, (wsOf(p) + dir + ALL_SPACES) % ALL_SPACES);
}

/** What a window is called in the palette: a file window by its file. */
export const windowTitle = (t: Tab) => (t.kind === "editor" ? (t.path ?? "").split("/").pop() || "editor" : tabName(t));

/** Every command that makes sense right now, in the order the empty palette lists them. An agent's
 *  run_command asks for its own project's, which needn't be the one on screen; `own` leaves out
 *  another project's window that has the focus on a Shared Workspace. */
export function commands(p: Project | undefined = activeProject(), own = false): Command[] {
  const out: Command[] = [];
  const add = (c: Command) => out.push(c);

  if (p) {
    const mine = (t: Tab | undefined) => (own && t && !p.tabs.includes(t) ? undefined : t);
    const f = mine(focusedTab(p));
    for (const a of offeredIn(p)) {
      const lines = a.command.trim().split("\n");
      add({
        id: `agent:${a.id}`, group: "New", title: `New ${a.name || "untitled"}`, icon: a.icon,
        hint: a.url ?? (lines.length > 1 ? `${lines[0]} +${lines.length - 1} lines` : lines[0] || "login shell"),
        keys: a.hotkey && !hotkeyProblem(a) ? hotkeyKeys(a.hotkey) : undefined,
        run: () => launchAgent(p, a),
      });
    }
    add({ id: "term-like", group: "New", title: "New shell", icon: "square-terminal", keys: capsOf("term-like"), run: () => newShell(p) });
    add({ id: "browser", group: "New", title: "New browser", icon: "globe", keys: capsOf("browser"), run: () => { addTab(p.id, "browser"); flash("new browser"); } });
    add({ id: "issues", group: "New", title: "Issues", icon: "list-todo", keys: capsOf("issues"), run: () => openIssuePanel(p) });
    add({ id: "files", group: "New", title: "Editor", icon: "file-code", keys: capsOf("files"), run: () => void openEditor(p) });
    add({ id: "git", group: "New", title: "Git", icon: "git-branch", keys: capsOf("git"), run: () => void openGitPanel(p) });
    add({ id: "db", group: "New", title: "Database", hint: "the latest database window, or a new one", icon: "database", keys: capsOf("db"), run: () => void openDbWindow(p) });
    for (const c of connsOf(p) ?? []) {
      add({ id: `db:${c.id}`, group: "New", title: `Database ${c.name}`, hint: c.kind + (c.tag === "prod" ? " · prod" : ""), icon: "database", run: () => void openDbWindow(p, c.id) });
    }
    add({ id: "docker", group: "New", title: "Docker", hint: "containers, ports and logs", icon: "container", keys: capsOf("docker"), run: () => void openDockerPanel(p) });
    add({ id: "monitor", group: "New", title: "Monitor", hint: "CPU, memory and processes", icon: "activity", keys: capsOf("monitor"), run: () => void openMonitorPanel(p) });
    add({ id: "news", group: "New", title: "News", hint: "RSS and Atom feeds", icon: "rss", keys: capsOf("news"), run: () => void openNewsPanel(p) });
    add({ id: "whatsapp", group: "New", title: "WhatsApp", hint: "your chats", icon: "message-circle", keys: capsOf("whatsapp"), run: () => void openWhatsAppPanel(p) });
    add({ id: "calc", group: "New", title: "Calculator", hint: "a tape of sums", icon: "calculator", keys: capsOf("calc"), run: () => void openCalcPanel(p) });
    add({ id: "workflows", group: "New", title: "Workflows", hint: "shell, agent and you nodes as a graph", icon: "workflow", keys: capsOf("workflows"), run: () => void openWorkflowPanel(p) });
    add({ id: "agents", group: "New", title: "Commands", hint: "edit the + menu", icon: "settings-2", keys: capsOf("agents"), run: () => void openAgentsPanel(p) });

    if (f) {
      add({ id: "close", group: "Window", title: `Close ${windowTitle(f)}`, icon: "x", keys: capsOf("close"), run: () => requestClose(f.id) });
      add({
        id: "maximize", group: "Window", title: space(p).mono === f.id ? `Restore ${windowTitle(f)}` : `Maximize ${windowTitle(f)}`,
        icon: space(p).mono === f.id ? "minimize-2" : "maximize-2", keys: capsOf("maximize"), run: () => maximize(p, f),
      });
      add({ id: "minimise", group: "Window", title: `Minimise ${windowTitle(f)}`, icon: "minus", keys: capsOf("minimise"), run: () => minimise(p, f) });
      if (f.kind === "browser") {
        const side = f.tabsAt === "side";
        add({ id: "tabs-at", group: "Window", title: side ? "Tabs across the top" : "Tabs down the side", hint: `of ${windowTitle(f)}`, icon: side ? "panel-top" : "panel-left", run: () => setTabsAt(p.id, f.id, !side) });
      }
      if (space(p).layout === "master") {
        add({ id: "main", group: "Window", title: `Make ${windowTitle(f)} main`, icon: "panel-left", keys: capsOf("main"), run: () => makeMain(p, f) });
      }
      for (let i = 0; i < ALL_SPACES; i++) {
        if (i === f.space) continue;
        add({ id: `move:${i}`, group: "Window", title: `Move to workspace ${spaceLabel(p, i)} with ${windowTitle(f)}`, icon: "arrow-right", keys: capsOf(`move-${i + 1}`), run: () => sendWindow(p, f, i, true) });
        add({ id: `send:${i}`, group: "Window", title: `Send ${windowTitle(f)} to workspace ${spaceLabel(p, i)}`, icon: "arrow-right-to-line", keys: capsOf(`send-${i + 1}`), run: () => sendWindow(p, f, i) });
      }
    }

    const lm = mine(lastMinimised(p));
    if (lm) add({ id: "restore-last", group: "Window", title: `Restore ${windowTitle(lm)}`, hint: "last minimised", icon: "undo-2", keys: capsOf("restore-last"), run: () => restoreLast(p) });

    for (const l of ["master", "grid", "mono"] as const) {
      add({
        id: `layout:${l}`, group: "Layout", title: `Layout: ${LAYOUT_NAMES[l]}`, icon: l === "master" ? "layout-panel-left" : l === "grid" ? "layout-grid" : "rectangle-vertical",
        hint: space(p).layout === l ? "current" : undefined, keys: capsOf("layout"), run: () => { setLayout(p.id, l); flash(LAYOUT_NAMES[l]); },
      });
    }
    add({ id: "gap-less", group: "Layout", title: "Less gap", hint: `${app.gap}px now`, icon: "fold-horizontal", keys: capsOf("gap-less"), run: () => stepGap(-1) });
    add({ id: "gap-more", group: "Layout", title: "More gap", hint: `${app.gap}px now`, icon: "unfold-horizontal", keys: capsOf("gap-more"), run: () => stepGap(1) });
    for (let i = 0; i < ALL_SPACES; i++) {
      if (i === wsOf(p)) continue;
      const n = visibleTabs(p, i).length;
      add({ id: `ws:${i}`, group: "Layout", title: `Workspace ${spaceLabel(p, i)}`, hint: n ? `${n} window${n > 1 ? "s" : ""}` : "empty", icon: "square-stack", keys: capsOf(`ws-${i + 1}`), run: () => workspace(p, i) });
    }
    add({ id: "workspace-prev", group: "Layout", title: "Previous workspace", icon: "chevron-left", keys: capsOf("workspace-prev"), run: () => stepWorkspace(p, -1) });
    add({ id: "workspace-next", group: "Layout", title: "Next workspace", icon: "chevron-right", keys: capsOf("workspace-next"), run: () => stepWorkspace(p, 1) });

    if (secondSupported) add({ id: "second-window", group: "Layout", title: secondOpen() ? "Close second window" : "Open second window", hint: "another workspace of the project, on another monitor", icon: "monitor", keys: capsOf("second-window"), run: toggleSecond });

    if (linksOn()) add({ id: "link-folder", group: "Project", title: "Link folder…", hint: "show another folder in the editor's tree and Go to File", icon: "folder-symlink", run: () => openLinkDialog(p) });
    add({ id: "new-worktree", group: "Project", title: "New worktree", hint: "another checkout of the repo, on its own branch", icon: "git-branch-plus", keys: capsOf("new-worktree"), run: () => openNewWorktree(p) });
    if (!p.sample) add({
      id: "pin-project", group: "Project", title: isPinned(p.id) ? `Unpin ${p.parent ? labelOf(p).text : p.name}` : `Pin ${p.parent ? labelOf(p).text : p.name} to top`,
      hint: "the Pinned list above the Environments", icon: isPinned(p.id) ? "pin-off" : "pin",
      run: () => (togglePin(p.id), flash(isPinned(p.id) ? "pinned to top" : "unpinned")),
    });
    if (!isRemote(p)) add({
      id: "reveal-folder", group: "Project", title: isMac ? "Reveal in Finder" : "Open folder location", hint: p.path, icon: "folder-open",
      run: () => void revealItemInDir(p.path).catch((err) => flash(`can't open ${p.path}: ${err}`)),
    });
    if (p.parent) add({
      id: "remove-worktree", group: "Project", title: `${p.copy ? "Finish" : "Remove worktree"} ${labelOf(p).text}`,
      hint: p.copy ? "copy the changes back, delete the copy" : p.path, icon: "trash-2", run: () => void removeWorktree(p),
    });
    add({ id: "appearance", group: "Project", title: "Appearance", hint: "name, icon, accent, background", icon: "palette", keys: capsOf("appearance"), run: () => toggleAppearance() });
  }

  add({ id: "settings", group: "App", title: "Settings", hint: "opening files, windows, hotkeys", icon: "settings", run: () => toggleSettings() });
  add({ id: "open-project", group: "Project", title: "Open project", hint: "or add an environment", icon: "folder-open", keys: capsOf("open-project"), run: () => openProjectDialog() });
  add({ id: "new-folder-project", group: "Project", title: "New folder as a project", hint: "make a folder and open it", icon: "folder-plus", run: () => openProjectDialog(undefined, "new") });
  add({ id: "clone-project", group: "Project", title: "Clone a repository", hint: "git clone and open it", icon: "git-branch", run: () => openProjectDialog(undefined, "clone") });
  if (p && app.projects.length > 1) {
    add({ id: "project-prev", group: "Project", title: "Previous project", icon: "chevron-up", keys: capsOf("project-prev"), run: () => stepProject(p, -1) });
    add({ id: "project-next", group: "Project", title: "Next project", icon: "chevron-down", keys: capsOf("project-next"), run: () => stepProject(p, 1) });
  }
  add({ id: "next-signal", group: "Signals", title: "Go to the next agent that needs you", icon: "bell-ring", keys: capsOf("next-signal"), run: nextSignal });
  if (p) add({ id: "signals", group: "Signals", title: `Signals and sounds for ${p.name}`, hint: "a sound per signal, when to alert", icon: "bell", run: () => openAppearance(null, p.id, "signals") });
  add({ id: "bell", group: "Signals", title: "Signals and sounds for every project", icon: "bell-dot", run: () => toggleSignals() });
  add({ id: "dnd", group: "Signals", title: app.notify.dnd ? "Turn off Do not disturb" : "Do not disturb", hint: "badges only", icon: app.notify.dnd ? "bell" : "bell-off", run: toggleDnd });
  const m = mediaOn() && currentMedia();
  if (m) {
    add({ id: "media-play", group: "Media", title: m.playing ? "Pause" : "Play", hint: `${m.title} · ${m.app}`, icon: m.playing ? "pause" : "play", keys: capsOf("media-play"), run: mediaPlayPause });
    if (m.canNext) add({ id: "media-next", group: "Media", title: "Next track", hint: m.app, icon: "skip-forward", keys: capsOf("media-next"), run: () => mediaSkip("next") });
    if (m.canPrev) add({ id: "media-prev", group: "Media", title: "Previous track", hint: m.app, icon: "skip-back", keys: capsOf("media-prev"), run: () => mediaSkip("prev") });
  }
  add({ id: "media-toggle", group: "Media", title: mediaOn() ? "Turn off media controls" : "Turn on media controls", hint: "the sidebar card and its hotkeys", icon: "music", run: () => setMedia(!mediaOn()) });
  add({ id: "sidebar", group: "App", title: app.sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar", icon: "panel-left-close", keys: capsOf("sidebar"), run: toggleSidebar });
  add({ id: "welcome", group: "App", title: "Set up tri-code", hint: "agents, signals, machines", icon: "rocket", run: () => openWelcome() });
  add({ id: "tour", group: "App", title: "Take the tour", hint: "a sample project and six stops", icon: "map", run: () => void startTour() });
  add({ id: "help", group: "App", title: "Hotkeys", icon: "keyboard", keys: capsOf("help"), run: () => openSettings("hotkeys") });
  add({ id: "config-export", group: "App", title: "Export configuration…", hint: "preferences, commands, environments, projects", icon: "archive", run: () => void exportConfig(SECTIONS.map((s) => s.id)) });
  add({ id: "config-import", group: "App", title: "Import configuration…", hint: "from an exported file, with a preview", icon: "archive-restore", run: () => { openSettings("backup"); void chooseImport(); } });
  add({ id: "theme-switch", group: "App", title: "Switch theme…", hint: "preview as you move, Enter keeps", icon: "palette", keys: capsOf("theme-switch"), run: openThemeSwitch });
  add({ id: "theme-fonts", group: "App", title: "Theme and fonts", hint: "themes, Day and Night", icon: "palette", run: () => (setAppearanceTab("themes"), openSettings("appearance")) });
  add({ id: "theme-custom", group: "App", title: "Customize theme", hint: "edit colours, duplicate, import, export", icon: "pipette", run: () => (setAppearanceTab("custom"), openSettings("appearance")) });
  add({ id: "theme-style", group: "App", title: "Layout and fonts", hint: "accent, density, corners, windows, text size, fonts", icon: "layout-panel-left", run: () => (setAppearanceTab("style"), openSettings("appearance")) });
  add({
    id: "file-icon-theme", group: "App", title: "File Icon Theme…", hint: "classic, atom, material or none", icon: "folder-tree",
    run: () => (setAppearanceTab("style"), openSettings("appearance")),
    choices: () => ICON_THEMES.map((t) => ({
      id: t.id, title: t.name, hint: t.blurb, iconTheme: t.id,
      current: (app.settings.fileIcons ?? "classic") === t.id,
      preview: () => setPreviewTheme(t.id),
      run: () => {
        setSettings({ fileIcons: t.id === "classic" ? undefined : t.id });
        flash(`file icons: ${t.name}`);
      },
    })),
    leave: () => setPreviewTheme(undefined),
  });
  add({ id: "git-colors", group: "App", title: "Git colours", hint: "added, deleted, modified, diff highlight", icon: "palette", run: () => openSettings("git") });
  const u = updateReady();
  if (u) add({ id: "update", group: "App", title: `Restart to update to ${u.version}`, icon: "refresh-cw", run: installUpdate });
  else add({ id: "check-updates", group: "App", title: "Check for updates", hint: `v${appVersion}`, icon: "refresh-cw", run: checkForUpdates });
  add({ id: "feedback", group: "App", title: "Report a bug or suggest a feature", hint: "files a GitHub issue on tri-code", icon: "message-square-plus", run: () => toggleFeedback() });
  add({ id: "about", group: "App", title: "About tri-code", hint: "version, changelog", icon: "info", run: () => setAboutOpen(true) });

  if (p) {
    const shared = own ? [] : [SPACES, SPACES + 1].flatMap((i) => visibleTabs(p, i)).filter((t) => !p.tabs.includes(t));
    for (const t of [...p.tabs, ...shared]) {
      if (t.id === space(p).focus && t.space === wsOf(p)) continue;
      const detail = t.kind === "editor" ? t.path : t.kind === "browser" ? activePage(t)?.url : live[t.id]?.title;
      add({
        id: `tab:${t.id}`, group: "Go to window", title: windowTitle(t), icon: tabIcon(t),
        hint: [t.space === wsOf(p) ? "" : `workspace ${spaceLabel(p, t.space)}`, t.min ? "minimised" : "", detail].filter(Boolean).join(" · ") || undefined,
        run: () => focusTab(p.id, t.id),
      });
    }
  }
  for (const q of app.projects) {
    if (q.id === p?.id) continue;
    add({ id: `project:${q.id}`, group: "Switch project", title: q.name, hint: `${isRemote(q) ? `${q.host}:` : ""}${q.path}`, icon: "folder", run: () => setApp("activeProject", q.id) });
  }
  return out;
}
