import { createEffect, createSignal, on } from "solid-js";
import { createStore, produce } from "solid-js/store";
import { invoke } from "@tauri-apps/api/core";
import type { DiffMode } from "../text/diff";
import type { Clear, Fx } from "../backdrop";
import { type Screen, screen, secondOpen, toScreen } from "../screens";
import { AGENT_NAMES, WINDOW_NAME_MAX, namesWindows, pickName } from "../agentnames";

export type TabKind = "term" | "browser" | "issues" | "editor" | "git" | "agents" | "db" | "docker" | "monitor" | "news" | "calc" | "workflow" | "whatsapp";

/** A Hotkey Modifier chord, matched on e.code like every window binding. The modifier is implied. */
export type Hotkey = { code: string; shift?: boolean; ctrl?: boolean };
/** A key of a Keymap action: a Hotkey, or with `bare` a plain Ctrl / Cmd (`meta`) chord, as the text keys are.
 *  An editor action's chord can take a second key after it (`then`), like VS Code's Ctrl+K Ctrl+[. */
export type Chord = Hotkey & { meta?: boolean; bare?: boolean; then?: Chord };

/** Which projects offer a Command: unset is every project, `env` the projects on that host, `project`
 *  one project (by id) and its worktrees. */
export type Scope = { env: string } | { project: string };

/** A Command, shown as such since the Commands Window replaced the Agents Window: what the New Window
 *  Menu offers, a terminal app (claude, pi, a shell, lazygit, a multi-line script, ...) or, with a
 *  `url`, a web app that opens a browser window there. One ordered list; `scope` narrows who offers it. */
export type Agent = {
  id: string;
  name: string;
  /** Run in the project folder on the project's host; "" is the login shell. Several lines are typed
   *  into a login shell one after another (see terms.ts). Unused by a web app. */
  command: string;
  /** Set for a web app: the address its browser window opens ("" until typed). */
  url?: string;
  /** Web apps only: "app" hides the address and favourites bars, like an installed web app. */
  bar?: "app";
  /** A lucide icon name, kebab-case. */
  icon: string;
  hotkey?: Hotkey;
  /** Web apps only: the Browser Profile its windows open in (unset: the project's). */
  profile?: string;
  /** Unset: offered in every project. */
  scope?: Scope;
  /** Signal sounds of its own (a sound id as in NotifySettings, never "custom"); a missing one plays the project's. */
  sounds?: Partial<Record<SoundEvent, string>>;
  /** Agents in its project's terminals may open it as a window (the Agent toggle; agentwin.ts). Terminal Commands only. */
  agentRun?: boolean;
};

/** A Browser Profile: a name, an avatar and a colour over its own cookies, logins, history,
 *  saved passwords and autofill. Global; a project picks the one its browser windows use, and a
 *  window can use another. Chosen from design/browser-profiles.html (variant B). */
export type Profile = {
  id: string;
  name: string;
  /** A lucide icon name, kebab-case. */
  icon: string;
  /** One of PROFILE_COLORS; drawn from the theme's --p-* tokens. */
  color: string;
  /** false stops filling in forms (names, addresses) and remembering what was typed. Unset is on. */
  autofill?: false;
  /** false stops offering to save passwords. Unset is on. */
  passwords?: false;
  /** Remote debugging: agents (Playwright, Chrome DevTools MCP) attach to this profile's pages over
   *  the DevTools protocol on 127.0.0.1 at this port. WebView2 only, never the default profile. Unset is off. */
  debugPort?: number;
};

export const PROFILE_COLORS = ["ocean", "marigold", "terracotta", "moss", "plum", "slate"];
/** The profile that keeps the browser data from before profiles existed. It can't be deleted. */
export const DEFAULT_PROFILE = "default";
const defaultProfiles = (): Profile[] => [{ id: DEFAULT_PROFILE, name: "Personal", icon: "house", color: "ocean" }];

/** The first two commands' hotkeys: Alt+A, then Alt+Shift+A (seedAgentKeys in agents.ts). */
export const FIRST_AGENT_KEYS: Hotkey[] = [{ code: "KeyA" }, { code: "KeyA", shift: true }];

/** What a new state.json starts with: the three terminals tri-code used to hard-code. */
const defaultAgents = (): Agent[] => [
  { id: "claude", name: "claude", command: "claude", icon: "asterisk", hotkey: { ...FIRST_AGENT_KEYS[0] } },
  { id: "pi", name: "pi", command: "pi", icon: "pi", hotkey: { ...FIRST_AGENT_KEYS[1] } },
  { id: "shell", name: "shell", command: "", icon: "square-terminal" },
];

/** A page of a browser window, shown as a tab in its title bar once there are two. Each page
 *  has its own native webview, so a page in the background keeps its state. */
export type Page = {
  id: string;
  /** The current address ("" for a blank page). */
  url: string;
  /** The page it was opened from, so links opened from one page line up after it in order. */
  opener?: string;
  /** In a remote project: `localhost` and `file:` mean this machine, not the remote (Alt+Enter). */
  here?: true;
  /** A Browser Profile of its own; read only while its window's `profileScope` is "page". Unset is the window's. */
  profile?: string;
  /** The Page Group it is in (an id in its window's `groups`). A group's pages sit together in order. */
  group?: string;
};

/** The colours a Page Group can have; the --tg-* tokens (styles.css) are tuned for light and dark. */
export const GROUP_COLORS = ["blue", "red", "yellow", "green", "purple", "cyan", "orange", "grey"] as const;
export type GroupColor = (typeof GROUP_COLORS)[number];

/** Pages of a browser window kept together under a name and a colour. It goes with its last page. */
export type PageGroup = {
  id: string;
  /** "" shows how many pages it has. */
  name: string;
  color: GroupColor;
  /** Its pages are put away, but for the one that is shown. */
  folded?: true;
};

/** A window on the canvas. Terminals run a PTY; browsers are native child webviews;
 *  issues panels render the project's `.dev/`; an editor is the project's file tree
 *  with a tab per open file; git takes the branch from changes to a merged PR,
 *  agents edits the agent list and db is one database Connection (see db.ts). */
export type Tab = {
  id: string;
  kind: TabKind;
  /** Workspace index: 0..SPACES-1 is one of its project's, SPACES..ALL_SPACES-1 a Shared Workspace. */
  space: number;
  /** Browser tabs only: its pages in tab order, at least one. */
  pages?: Page[];
  /** Browser tabs only: the id of the page that is shown. */
  page?: string;
  /** Browser tabs only: a Browser Profile other than the project's. */
  profile?: string;
  /** Browser tabs only: "page" lets each Page pick its own profile (Page Profiles). Unset: the pages share the window's. */
  profileScope?: "page";
  /** Browser tabs only: its Page Groups. Where a group stands is where its pages do. */
  groups?: PageGroup[];
  /** Browser tabs only: "side" lists its pages down the side (Side Tabs) instead of in the title bar. */
  tabsAt?: "side";
  /** Browser tabs only: the Side Tabs are folded to icons, and open over the page on hover. */
  tabsFolded?: true;
  /** Editor tabs only: the file shown, one of `files` (unset when none is open). */
  path?: string;
  /** Editor tabs only: the open files, in tab order. */
  files?: string[];
  /** Editor tabs only: the file in the preview tab, which the next file opened replaces until it is kept. */
  preview?: string;
  /** Editor and Git tabs: `false` hides the side list (the file tree, Git's changes). */
  tree?: false;
  /** Editor, Git and browser tabs: the side list's width in px, dragged (SideSplit.tsx). Unset is the default. */
  side?: number;
  /** Editor tabs only: a line a drill asked for, and whether to show its diff. `seq` makes a repeat a new drill. */
  at?: { line: number; mode?: "source" | "diff"; seq: number };
  /** `term` and browser tabs: the agent (or web app) it was opened from. The name and icon follow the agent. */
  agent?: string;
  /** `term` and browser tabs: the agent's name at launch, shown once the agent is deleted. */
  name?: string;
  /** `term` tabs only: the window's own name (Ada), from the name list at launch or typed in its
   *  title bar. Shown wherever the window is named; unset is its Command's name. A label only. */
  label?: string;
  /** `term` tabs an agent opened (agent windows, agentwin.ts): it can close them, and they are marked in the Tab Strip. */
  by?: "agent";
  /** `term` tabs only: the command it runs ("" = login shell). Kept from launch, so editing an agent only changes new windows. */
  cmd?: string;
  /** Local `term` tabs: the agent's conversation, so a new process can reopen it when the old one is gone. */
  resume?: AgentSession;
  /** `term` tabs moved to another project (moveTab): the session name they started with, so they still attach to it. */
  session?: string;
  /** `term` tabs with a multi-line `cmd`: its lines were typed into the shell, so a restart or reattach doesn't type them again. */
  typed?: true;
  /** `term` tabs only: a Worktree's setup (setup.ts). Its window closes when the command succeeds. */
  once?: true;
  /** `issues` tabs only: the list shows as the Timeline. */
  timeline?: true;
  /** `db` tabs only: the Connection it shows (an id in `.dev/databases.json`); unset shows the start page. */
  db?: string;
  /** `workflow` tabs only: the Workflow it shows, by name; unset shows the first. */
  workflow?: string;
  /** `workflow` tabs only: showing the app-wide templates rather than the project's own Workflows. */
  wfTemplates?: true;
  /** Minimised: when (ms), so Alt+Shift+N brings back the latest. Off the canvas but still in the Tab Strip. */
  min?: number;
  /** Minimised because another window of its workspace was maximized: it comes back when that ends (endMono). */
  maxHid?: true;
  /** `term` tabs of the tour's sample project only: a scripted session played in place of a PTY (see demo.ts). */
  demo?: DemoKind;
};

/** An agent's own session id, which its CLI can reopen (agents/resume.rs builds the command). */
export type AgentSession = { kind: string; id: string };

/** The tour's scripted terminals: claude at work, pi waiting to ask, a dev server. */
export type DemoKind = "claude" | "pi" | "server";

/** The page a browser window shows. */
export const activePage = (t: Tab): Page | undefined => t.pages?.find((p) => p.id === t.page) ?? t.pages?.[0];
export const pageGroup = (t: Tab, pg: Page): PageGroup | undefined => (pg.group ? t.groups?.find((g) => g.id === pg.group) : undefined);
export const groupPages = (t: Tab, groupId: string): Page[] => (t.pages ?? []).filter((p) => p.group === groupId);
export const groupName = (t: Tab, g: PageGroup): string => {
  const n = groupPages(t, g.id).length;
  return g.name.trim() || `${n} tab${n === 1 ? "" : "s"}`;
};
/** Whether a page has a tab to see: a folded group hides its pages, but never the one that is shown. */
export const pageSeen = (t: Tab, pg: Page): boolean => !pageGroup(t, pg)?.folded || activePage(t)?.id === pg.id;
/** The pages in order, with each group standing where its pages are. */
export function pageRows(t: Tab): (Page | PageGroup)[] {
  const out: (Page | PageGroup)[] = [], done = new Set<string>();
  for (const pg of t.pages ?? []) {
    const g = pageGroup(t, pg);
    if (!g) out.push(pg);
    else if (!done.has(g.id)) out.push((done.add(g.id), g));
  }
  return out;
}
export const isPageGroup = (x: Page | PageGroup): x is PageGroup => !("url" in x);

/** Terminals own a PTY; browsers and panels do not. */
export const isTerminal = (t: Tab) => t.kind === "term";

export const agentOf = (t: Tab) => (t.agent ? app.agents.find((a) => a.id === t.agent) : undefined);

const PANEL_ICON = { browser: "globe", issues: "list-todo", editor: "file-code", git: "git-branch", agents: "settings-2", db: "database", docker: "container", monitor: "activity", news: "rss", calc: "calculator", workflow: "workflow", whatsapp: "message-circle" };

/** A window's lucide icon: its agent's for a terminal or web app, else its kind's. */
export const tabIcon = (t: Tab) =>
  t.kind === "term" ? agentOf(t)?.icon ?? "square-terminal" : (t.agent && agentOf(t)?.icon) || PANEL_ICON[t.kind];

/** A web app: an agent that opens a browser window rather than a terminal. */
export const isWebApp = (a: Agent) => a.url !== undefined;

/** What a window is called in the tab strip, title bar and messages: its agent for terminals and
 *  web apps, else its kind. */
export const tabName = (t: Tab) =>
  t.label ? t.label
  : t.kind === "term" ? agentOf(t)?.name || t.name || "terminal"
  : t.agent ? agentOf(t)?.name || t.name || t.kind
  : t.kind === "agents" ? "commands"
  : t.kind === "db" ? "database"
  : t.kind === "calc" ? "calculator"
  : t.kind === "workflow" ? t.workflow ?? "workflow"
  : t.kind;

export type Layout = "master" | "grid" | "mono";

/** Per-workspace tiling state. */
export type Space = {
  layout: Layout;
  /** Width share of the main window in the master layout, 0.2..0.8. */
  ratio: number;
  focus?: string;
  /** Maximized tab, if any. */
  mono?: string;
  /** The name the user gave it, shown after its number until cleared. */
  name?: string;
};

/**
 * How a project is drawn in the sidebar. `auto` marks the one tri-code chose (the first logo
 * file found in the folder, else the letter); anything else is an override from the
 * Appearance panel. An `image` is stored by icon_save: a logo from the project (`file`,
 * relative to the project folder) or an upload (no `file`). Undefined = not scanned yet.
 */
export type ProjectIcon =
  | { kind: "image"; file?: string; auto?: boolean }
  | { kind: "lucide"; name: string }
  /** From before lucide icons: still drawn, no longer offered. */
  | { kind: "glyph"; glyph: string }
  | { kind: "letter"; auto?: boolean };

/** A folder opened before, offered as Recent in the Open project dialog. */
export type RecentFolder = { host: string; path: string };

/** A favourite page of a project's browser windows. Keyed by `url`. */
/** `icon`: the site's icon as last seen on the page, so the bar and tiles show it before the page is opened. */
export type Fav = { url: string; name: string; icon?: string };

export type Project = {
  id: string;
  name: string;
  /** "local" or an ssh destination (alias from ~/.ssh/config, user@host, ...) */
  host: string;
  path: string;
  /** All windows of the project, in tiling order; each lives on one workspace. */
  tabs: Tab[];
  /** Active workspace index: the main window's. */
  ws: number;
  /** The Second Window's workspace, kept per project; read it through `secondWs`. */
  ws2?: number;
  spaces: Space[];
  /** Accent colour as #rrggbb. */
  accent: string;
  /** Background: a preset key (see BACKGROUNDS in Appearance) or "image" for an uploaded file. */
  bg: string;
  /** The uploaded background's name, and its MIME type when it is a video (stored apart from images, bg.rs).
   *  Kept while a preset shows. Unset for an image uploaded before names were kept. */
  bgFile?: BgFile;
  /** When a moving background plays; unset is while tri-code is in front, or never with Motion reduced. */
  bgPlay?: BgPlay;
  /** Dim over the background, 0..85 (percent). */
  dim: number;
  /** The Backdrop Effect: the background dithered or printed in dots. Unset or strength 0 is off. */
  fx?: Fx;
  /** Transparency: how much of the backdrop shows through panels and terminals. Unset is solid. */
  clear?: Clear;
  /** Favourite pages, in bar order; shared by every browser window of the project. */
  favs: Fav[];
  /** The Browser Profile its browser windows open in (unset: the app's default). A Worktree uses its repo's. */
  profile?: string;
  /** The git window's and the editor diff's orientation; split unless chosen otherwise. */
  diffMode?: DiffMode;
  icon?: ProjectIcon;
  /** Sounds and alerts for agent signals; a missing field follows the app-wide `notify`. */
  notify?: ProjectNotify;
  /** A Worktree only: the project of the repo it was added to. Its icon, background and
   *  signal settings are the repo's (see repoOf); its own `accent` tells the branches apart. */
  parent?: string;
  /** A Worktree only: the branch it was made for (the checkout can move on; the sidebar shows what git says). */
  branch?: string;
  /** A Worktree only: the Slug-ID of the issue it was made for, if any. */
  issue?: string;
  /** A Worktree only: a name the user chose for it, which the sidebar shows instead of the branch
   *  (a label only: the folder and branches keep their names). Unset follows the branch (labelOf). */
  title?: string;
  /** A Worktree of a folder that is not a git repo: a copy of the folder. `repos` are the repos
   *  nested in it, each added back as a git worktree on `branch` (see worktrees.ts). */
  copy?: { repos: string[] };
  /** A Sandboxed Worktree only: its Docker Sandbox's name. Every terminal of the Worktree runs in it
   *  (sbx.rs), and removing the Worktree removes it (sandbox.ts). */
  sandbox?: string;
  /** A repo project only: the script New worktree runs once in each new checkout (install, copy
   *  `.env`), kept from the last time so the next one starts with it. */
  setup?: string;
  /** A repo project only: what New worktree starts each new branch with (`waldo/`), kept from the
   *  last time. Its Worktrees' folders and sidebar labels leave it out. */
  branchPrefix?: string;
  /** A repo project only: the ignored files New worktree copies into each new checkout (`ticked`),
   *  out of those it listed then (`known`), so a file added since can start as its default (worktrees.ts). */
  copyIgnored?: { ticked: string[]; known: string[] };
  /** The tour's sample project: its terminals are scripted, and it can be closed with nothing lost. */
  sample?: boolean;
  /** Linked Folders: other folders shown as extra roots of the Editor Window's tree and in Go to
   *  File (links.ts). A Worktree has none of its own; it shows its repo's. */
  links?: LinkedFolder[];
  /** Export PDF of a Markdown file: the page and the CSS laid over tri-code's print CSS (mdexport.ts).
   *  A Worktree uses its repo's. */
  mdExport?: MdExport;
  /** The Calculator Window's Tape (calcdata.ts). Unset until the window is first opened, which
   *  starts it with the sample; "" once cleared. Kept when the window closes. */
  calc?: string;
};

export type BgFile = { name: string; video?: string };
export type BgPlay = "front" | "always" | "still";

/** A project's PDF export settings; a missing field is the default (A4, 18 mm, no CSS). `preview`
 *  draws the Editor's Markdown preview with the same CSS, as the PDF will look. */
export type MdExport = { css?: string; page?: "A4" | "Letter"; margin?: number; preview?: boolean };

/** A folder linked to a project. `path` is on the project's host, or on this machine when `local`
 *  (only offered for a project on an ssh Environment). */
export type LinkedFolder = {
  id: string;
  /** Its root's label in the tree and Go to File; the folder keeps its own name. */
  name: string;
  path: string;
  local?: true;
  /** The editor opens its files read-only. */
  readOnly?: true;
  /** Left out of Go to File. */
  noIndex?: true;
};

/** The signals that alert. `working` only badges. */
export type SoundEvent = "blocked" | "done" | "error";
/** When a signal plays its sound and shows a desktop notification: only while you aren't looking at that window, always, or never (badges only). */
export type AlertMode = "away" | "always" | "badge";
/** An uploaded file in My sounds, stored as `my_<id>` (appearance/bg.rs); any signal anywhere can play it. */
export type MySound = { id: string; name: string };
/**
 * A sound per signal: a built-in name (see SOUNDS in signals.ts), `system:<name>` for one of the OS's
 * alert sounds, `mine:<id>` for one of My sounds, "off", or (a project's, from before My sounds)
 * "custom" for the file uploaded to that project.
 */
export type NotifySettings = Record<SoundEvent, string> & { alert: AlertMode; desktop: boolean; volume: number; dnd: boolean; mine: MySound[] };
export type ProjectNotify = Partial<Record<SoundEvent, string>> & {
  alert?: AlertMode;
  desktop?: boolean;
  /** The uploaded file's name per signal, shown in the picker while that signal's sound is "custom". */
  files?: Partial<Record<SoundEvent, string>>;
};

export const defaultNotify = (): NotifySettings => ({ blocked: "chime", done: "soft", error: "knock", alert: "away", desktop: true, volume: 70, dnd: false, mine: [] });

export type EnvStyle = { name?: string; icon?: string };
/** ssh options an ssh destination alone can't carry (`-i`, `-p`, `-o`); passed on every ssh call to that host. */
export type EnvSsh = { identityFile?: string; port?: string; options?: string[] };
/** A PIN lock: salt and hash from `env_pin_hash`, and how long an unlock lasts. */
export type EnvLock = { salt: string; hash: string; minutes: number };

export type Persisted = {
  /** Workspaces 5 and 6, the same ones in every project. */
  shared: Shared;
  /** Environments in sidebar order: "local" or an ssh destination. Each project's host is one of them. */
  environments: string[];
  /** Per environment, by host: a display name and a lucide icon. The host stays the key, so a rename never changes where projects run. */
  envStyles: Record<string, EnvStyle>;
  /** Per environment, by host: its key file, port and extra ssh options. */
  envSsh: Record<string, EnvSsh>;
  /** Per environment, by host: its PIN lock, if it has one. */
  envLocks: Record<string, EnvLock>;
  projects: Project[];
  /** Projects and Worktrees pinned to the top of the sidebar, in the order they were pinned. */
  pinned: string[];
  /** Most recent first, at most RECENT_MAX. */
  recent: RecentFolder[];
  activeProject?: string;
  /** In New Window Menu order. */
  agents: Agent[];
  /** Browser Profiles in Settings › Browser order; DEFAULT_PROFILE is always one of them. */
  profiles: Profile[];
  /** Gap between tiled windows and around the edge, px. */
  gap: number;
  sidebarCollapsed: boolean;
  /** The Second Window is open, so the next launch opens it again. */
  second?: true;
  /** App-wide sounds and alerts for agent signals (the bell in the status line). */
  notify: NotifySettings;
  /** The tour was finished or skipped, so a launch with no projects no longer starts it. */
  toured: boolean;
  /** The Welcome window (Welcome.tsx) was finished or skipped, so a launch no longer opens it. */
  welcomed: boolean;
  /** App-wide settings (the Settings button at the foot of the sidebar). */
  settings: Settings;
  /** The answer to "install agent windows for this agent?" (agentsetup.ts): `installed`, or `never`
   *  for Don't ask again. Unset: not asked yet, or removed since. */
  agentSetup?: Partial<Record<"claude" | "pi", "installed" | "never">>;
  /** The first two commands were given FIRST_AGENT_KEYS (once, so a key removed later stays removed). */
  agentKeys?: true;
  /** The News Window's feeds, app-wide, in its list order; unset is none. Their items and read
   *  marks are in news.json, not here. */
  feeds?: NewsFeed[];
  /** The News Window's topics, in order (Settings › News); unset is TOPICS (newsdata.ts). */
  newsTopics?: string[];
};

/** A feed the News Window reads. App-wide, in state.json (`app.feeds`). Here, not in newsdata.ts,
 *  because state owns what it persists. */
export type NewsFeed = {
  id: string;
  /** The feed's own address (RSS, Atom or JSON Feed). */
  url: string;
  name: string;
  /** The heading it lists under. */
  topic: string;
  /** The site's icon once found (feed <icon>, else the site's <link rel="icon">), remembered so it
   *  is found once. Unset until the first fetch looks. */
  icon?: string;
  /** The feed's logo (RSS <image>): often a wide banner, so only used when no icon works. */
  logo?: string;
  /** The site the feed is for. */
  site?: string;
  /** Turned off: kept, but not fetched or shown. */
  off?: true;
};

export type Settings = {
  /** Carousel (mono) layout: px each side of the centred window, where its neighbours peek.
   *  Unset is auto: the window takes 62% of the width, up to MONO_MAX. */
  monoGutter?: number;
  /** Folder names Go to File leaves out wherever they are. Unset is SKIP_FOLDERS. */
  skipFolders?: string[];
  /** The key window hotkeys start with (modkey.ts). */
  modKey: "alt" | "meta";
  /** Keymap actions whose keys were changed, by action id (keymap.ts); the rest keep their defaults. */
  hotkeys?: Record<string, Chord[]>;
  /** How diffs read unless a project's own toggle says otherwise. Unset is split. */
  diffMode?: DiffMode;
  /** Git status and diff colours that were changed; the rest follow the theme (--git-* in styles.css). */
  gitColors?: Partial<Record<GitColor, string>>;
  /** How strongly diff lines are tinted, %. Unset is GIT_TINT. */
  gitTint?: number;
  /** Agent signal colours that were changed (Settings › Signals); the rest follow the theme (--state-* in styles.css). */
  signalColors?: Partial<Record<AgentState, string>>;
  /** The names new terminal windows take, in order (Settings › Agents). Unset is AGENT_NAMES. */
  agentNames?: string[];
  /** Whether a Command's new windows take a name, by agent id. A missing one is namesWindows' default. */
  nameCommands?: Record<string, boolean>;
  /** Agent tools switched away from their default in Settings › Agent tools, by tool name (agenttools). */
  agentTools?: Record<string, boolean>;
  /** The agent New worktree opens in the new checkout, by id; "" opens nothing. Unset is worktreeAgent's default. */
  worktreeAgent?: string;
  /** The shell command each ✦ Draft runs, by kind (Settings › Git): it reads the prompt on stdin and
   *  prints the draft. Unset, or emptied, is DRAFT_COMMAND. */
  draftCommands?: Partial<Record<DraftKind, string>>;
  /** false hides Claude's session and weekly usage in the status line (and stops fetching it). Unset shows it. */
  claudeUsage?: boolean;
  /** false turns off Media Controls (media.ts): the sidebar card, its hotkeys, and watching what plays. Unset is on. */
  media?: boolean;
  /** false turns off Linked Folders (links.ts): no roots, button, command or Go to File results; saved links are kept. Unset is on. */
  linkedFolders?: boolean;
  /** The sidebar's Environment headers: "hide" never shows them, "auto" only once there are two
   *  Environments or more. Unset always shows them. Chosen from design/env-headers.html (variant D). */
  envHeaders?: "auto" | "hide";
  /** % of Claude's weekly limit to use per day; marks the week meter with a pace line (pace.ts). Unset is none. */
  claudeDailyTarget?: number;
  /** How that pace line moves: "smooth" by the minute. Unset jumps once a day. */
  claudePace?: "smooth";
  /** The sound the target warning plays (warn.ts), as a signal's sound is named (NotifySettings). Unset is "chime". */
  claudeTargetSound?: string;
  /** false hides Command Code's limits in the status line. Unset shows them, when there is a login. */
  commandCodeUsage?: boolean;
  /** Remote Control (phone.ts): the signals that push to a phone (unset: all of them). Whether
   *  it is on lives in phone.json. */
  remote?: { push?: Partial<Record<SoundEvent, boolean>> };
  /** The Browser Profile of projects that haven't picked one. Unset is DEFAULT_PROFILE. */
  profile?: string;
  /** Browser windows start with Page Profiles on (each page picks its own). Unset: one profile per window. */
  pageProfiles?: true;
  /** New browser windows list their pages down the side (Side Tabs). Unset: in the title bar. */
  sideTabs?: true;
  /** false stops browser windows adding pages to their profile's history. Unset keeps it. */
  history?: boolean;
  /** Shows the Debug Menu's bug button in browser windows' nav bars. Unset hides it; F12 opens DevTools anyway. */
  debugMenu?: true;
  /** The theme by id (themes.ts), whatever the OS says; "light" and "dark" are the tri-code ones.
   *  Unset follows the OS with themeDay and themeNight. */
  theme?: string;
  /** Following the OS: the theme while it is light, and while it is dark. Unset are tri-code Light and Dark. */
  themeDay?: string;
  themeNight?: string;
  /** Style on top of any theme (look.ts). Unset: Cozy, Soft, Flat, 13px. */
  density?: "compact" | "roomy";
  corners?: "sharp" | "round";
  chrome?: "lifted" | "glass";
  textSize?: number;
  /** Animations: "reduce" keeps only fades, "full" moves even when the system asks for less. Unset follows the system. */
  motion?: "reduce" | "full";
  /** false: one accent for the whole app (`accent`, else the theme's), project tiles included.
   *  Unset: each project's own accent colours the app while it is active, as it always has. */
  projectColors?: false;
  /** The one accent while projectColors is false, as #rrggbb. Unset is the theme's accent. */
  accent?: string;
  /** The font of menus, panels and labels, by family (look.ts). Unset is the default. */
  fontUi?: string;
  /** The font of terminals, the editor and diffs, by family (look.ts). Unset is the default. */
  fontMono?: string;
  /** Keycaps: `false` is the neutral keycap; unset (the default) and `true` are the project's accent colour (look.ts). */
  accentKeys?: boolean;
  /** File Icon Theme of the editor's tree, tabs and Go to File (fileicons.ts). Unset is Classic, the
   *  two-letter chips. Chosen from design/editor-icons.html. */
  fileIcons?: "atom" | "material" | "none";
  /** Atom and Material: every folder the same grey, not coloured and badged by name. */
  iconPlainFolders?: true;
  /** Atom: open folders filled like closed ones, not hollow. */
  iconFilledOpen?: true;
  /** Atom: icons in the text colour, not each kind's own. */
  iconMono?: true;
  /** Settings › Sandbox. `byDefault: false` starts New worktree's Sandbox toggle off; `folders` are
   *  mounted into every new sandbox besides its worktree and the repo's .git (`:ro` read only, `{repo}`
   *  the repo's folder). */
  sandbox?: { byDefault?: false; folders?: string[] };
  /** Settings › Preview: the preview features turned on, by id (preview.ts). Unset is all off. */
  preview?: Partial<Record<string, true>>;
  /** Settings › Languages (langs.ts): `suggest: false` stops the editor offering grammars; `never`
   *  lists the languages (Grammar Catalog ids) it no longer offers. */
  grammars?: { suggest?: false; never?: string[] };
};

export type GitColor = "add" | "del" | "mod" | "ren";
export const GIT_TINT = 18;

/** The kinds of ✦ Draft, each with its own Draft Command. */
export type DraftKind = "commit" | "pr" | "review";
/** The Draft Command a kind uses until Settings › Git sets one. */
export const DRAFT_COMMAND = "claude -p";

const defaultSettings = (): Settings => ({ modKey: "alt" });

export type TabStatus = "connecting" | "running" | "reconnecting" | "exited";

/** An agent's state as it reports it over OSC 7501 (the Program Status Protocol). */
export type AgentState = "working" | "blocked" | "done" | "error";
/** The last report; `seen` once its window was on screen after a done or error. */
export type AgentReport = { state: AgentState; msg: string; at: number; seen: boolean };

/** Runtime-only info about live tabs; never persisted. `attention` is the terminal bell; `pty` is
 *  the running PTY's id, which phones watch it by. */
/** `ready`: the program answered the signal probe, so it is an agent and reads what is typed. */
export type Live = { status: TabStatus; attention: boolean; title: string; agent?: AgentReport; pty?: number; ready?: true };

/** A project's own workspaces, 1 to 4. */
export const SPACES = 4;
/** With the Shared Workspaces, 5 and 6, which belong to no project. */
export const ALL_SPACES = 6;
export const isShared = (i: number) => i >= SPACES;

/** The Shared Workspaces: what is on them stays on screen whichever project is active. Each window on
 *  them still belongs to a project (it is in its `tabs`, with `space` 4 or 5), which gives it its folder,
 *  favourites and profile. */
export type Shared = {
  /** Their tiling state: 5, then 6. */
  spaces: Space[];
  /** Their windows' ids in tiling order, since they come from several projects' lists. */
  order: string[];
  /** The one the main window shows in place of the active project's workspace. */
  at?: number;
  /** The one the Second Window shows. */
  at2?: number;
};
/** Steps for Alt+, / Alt+. ; any whole px up to GAP_MAX can be typed in Settings or the status line. */
export const GAPS = [0, 4, 8, 12, 16, 24, 32];
export const GAP_MAX = 64;
export const ACCENTS = ["#7aa2f7", "#f7768e", "#9ece6a", "#bb9af7", "#7dcfff", "#ff9e64", "#f5a3d0", "#73daca"];

const RECENT_MAX = 12;

function newSpace(): Space {
  return { layout: "master", ratio: 0.55 };
}

export const [app, setApp] = createStore<Persisted>({ environments: ["local"], envStyles: {}, envSsh: {}, envLocks: {}, projects: [], pinned: [], recent: [], agents: defaultAgents(), agentKeys: true, profiles: defaultProfiles(), gap: 12, sidebarCollapsed: false, notify: defaultNotify(), toured: false, welcomed: false, settings: defaultSettings(), shared: { spaces: [newSpace(), newSpace()], order: [] } });
export const [live, setLive] = createStore<Record<string, Live>>({});

export const newId = () => Math.random().toString(36).slice(2, 10);

export const isRemote = (p: Project) => p.host !== "local" && p.host !== "";
export const isLocalHost = (host: string) => host === "local" || host === "";

/** Stable name of the persistent remote session behind a tab. */
export const sessionName = (p: Project, t: Tab) => t.session ?? `tri-${p.id}-${t.id}`;

/** The project that owns the repo: a Worktree's parent, else the project itself. Appearance,
 *  signal settings and the Dev Directory are the repo's. */
export const repoOf = (p: Project): Project => (p.parent && projectById(p.parent)) || p;
/** A repo project's Worktrees, in sidebar order. */
export const worktreesOf = (projectId: string) => app.projects.filter((p) => p.parent === projectId);

export const activeProject = () => app.projects.find((p) => p.id === app.activeProject);
export const projectById = (id: string) => app.projects.find((p) => p.id === id);

/** What the main window shows of a project. A Shared Workspace is shown over the active one only: any
 *  other project is still on its own. */
const mainWs = (p: Project) => (p.id === app.activeProject ? app.shared.at : undefined) ?? p.ws;

/** The workspace the Second Window shows. Never the main window's: a terminal has one size, so a
 *  workspace is on one Screen at a time. Unset, or taken by the main window, it is the next one with
 *  windows on it, else just the next. */
export function secondWs(p: Project): number {
  const main = mainWs(p), at2 = p.id === app.activeProject ? app.shared.at2 : undefined;
  if (at2 !== undefined && at2 !== main) return at2;
  if (p.ws2 !== undefined && p.ws2 !== main) return p.ws2;
  const next = Array.from({ length: SPACES - 1 }, (_, d) => (p.ws + d + 1) % SPACES);
  return next.find((i) => p.tabs.some((t) => t.space === i)) ?? next[0];
}
/** The workspace of the project a Screen shows, by default the Screen in use: a Shared one while that is up. */
export const wsOf = (p: Project, on: Screen = screen()) => (on === "second" ? secondWs(p) : mainWs(p));
/** The Screen that shows workspace `i`, if any does: the project's (when it is the active one) or a Shared one. */
export function screenOf(p: Project, i: number): Screen | undefined {
  if (isShared(i)) return app.shared.at === i ? "main" : secondOpen() && app.shared.at2 === i ? "second" : undefined;
  return mainWs(p) === i ? "main" : secondOpen() && secondWs(p) === i ? "second" : undefined;
}
/** The Screen a window's workspace is on now, whichever project is active. */
export const shownOn = (p: Project, t: Tab): Screen | undefined =>
  isShared(t.space) || app.activeProject === p.id ? screenOf(p, t.space) : undefined;
/** Whether the user is in a window's workspace: it is up on the Screen in use. */
export const userIsIn = (p: Project, t: Tab) => shownOn(p, t) === screen();

/** The project a window belongs to. On a Shared Workspace that needn't be the active one. */
export const ownerOf = (tabId: string) => app.projects.find((p) => p.tabs.some((t) => t.id === tabId));

/** Whether a host's windows are kept out of sight on the Shared Workspaces (a locked Environment's:
 *  its projects have the PIN pad, but these are seen from any project). */
let hostHidden: (host: string) => boolean = () => false;
export function hideHosts(fn: (host: string) => boolean) {
  hostHidden = fn;
}

const spaceIn = (s: Persisted, p: Project, i: number): Space | undefined => (isShared(i) ? s.shared.spaces[i - SPACES] : p.spaces[i]);
/** Every tab on a workspace, in tiling order. */
function tabsIn(s: Persisted, p: Project, i: number): Tab[] {
  if (!isShared(i)) return p.tabs.filter((t) => t.space === i);
  const at = (t: Tab) => { const k = s.shared.order.indexOf(t.id); return k < 0 ? Infinity : k; };
  return s.projects.flatMap((q) => q.tabs.filter((t) => t.space === i)).map((t) => ({ t, k: at(t) })).sort((a, b) => (a.k === b.k ? 0 : a.k - b.k)).map((x) => x.t);
}

export const space = (p: Project, ws = wsOf(p)) => spaceIn(app, p, ws)!;
/** Tabs on a workspace of the project (that of the Screen in use), in tiling order. On a Shared
 *  Workspace they are every project's. */
export const visibleTabs = (p: Project, ws = wsOf(p)) =>
  isShared(ws) ? tabsIn(app, p, ws).filter((t) => !hostHidden(ownerOf(t.id)?.host ?? "")) : tabsIn(app, p, ws);
/** Tabs on the active workspace that are tiled: the visible ones that are not minimised. */
export const canvasTabs = (p: Project, ws = wsOf(p)) => visibleTabs(p, ws).filter((t) => !t.min);
export const focusedTab = (p: Project, ws = wsOf(p)) => canvasTabs(p, ws).find((t) => t.id === space(p, ws).focus);

/** Run a mutation against one project inside a single store update. */
function edit(projectId: string, fn: (p: Project, s: Persisted) => void) {
  setApp(produce((s) => {
    const p = s.projects.find((p) => p.id === projectId);
    if (p) fn(p, s);
  }));
}

/** Run a mutation against a window and the project it belongs to. That is `projectId`, unless the caller
 *  only knew the active project and the window is another's, on a Shared Workspace. */
function editOwner(projectId: string, tabId: string, fn: (p: Project, s: Persisted, t: Tab) => void) {
  setApp(produce((s) => {
    const has = (p: Project) => p.tabs.some((t) => t.id === tabId);
    const p = s.projects.find((p) => p.id === projectId && has(p)) ?? s.projects.find(has);
    if (p) fn(p, s, p.tabs.find((t) => t.id === tabId)!);
  }));
}

/** Show workspace `i` on a Screen: a Shared one over the project's, or the project's own. */
function setWs(s: Persisted, p: Project, on: Screen, i: number) {
  const shared = on === "second" ? "at2" : "at", own = on === "second" ? "ws2" : "ws";
  if (isShared(i)) s.shared[shared] = i;
  else {
    delete s.shared[shared];
    p[own] = i;
  }
}

/** A project just made comes up on a workspace of its own, not under a Shared one. */
function leaveShared(s: Persisted) {
  delete s.shared[screen() === "second" ? "at2" : "at"];
}

/** Put a window last in the Shared Workspaces' order, or right after `after`; ids of closed windows go. */
function orderShared(s: Persisted, id: string, after?: string) {
  const there = new Set(s.projects.flatMap((p) => p.tabs.filter((t) => isShared(t.space)).map((t) => t.id)));
  const order = s.shared.order.filter((x) => x !== id && there.has(x));
  const i = after ? order.indexOf(after) : -1;
  order.splice(i < 0 ? order.length : i + 1, 0, id);
  s.shared.order = order;
}

/** After a window left workspace `i` (or was minimised): `was` is the order it was in there. The
 *  focus moves to the open window before it. */
function refocus(s: Persisted, p: Project, i: number, tabId: string, was: string[]) {
  const sp = spaceIn(s, p, i)!;
  if (sp.focus !== tabId) return;
  const open = tabsIn(s, p, i).filter((t) => !t.min && t.id !== tabId);
  const at = was.indexOf(tabId);
  sp.focus = (open.filter((t) => was.indexOf(t.id) < at).pop() ?? open[0])?.id;
}

// ---- Linked Folders (links.ts) ----

/** Link a folder to a project. Returns the link's id. */
export function addLink(projectId: string, link: Omit<LinkedFolder, "id">): string {
  const id = newId();
  edit(projectId, (p) => { (p.links ??= []).push({ id, ...link }); });
  return id;
}

/** Change a link's name, folder or options; an `undefined` field is cleared. */
export function updateLink(projectId: string, id: string, patch: Partial<Omit<LinkedFolder, "id">>) {
  edit(projectId, (p) => {
    const l = p.links?.find((l) => l.id === id);
    if (!l) return;
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) delete (l as any)[k];
      else (l as any)[k] = v;
    }
  });
}

/** Unlink a folder. The folder itself is left alone. */
export function removeLink(projectId: string, id: string) {
  edit(projectId, (p) => {
    p.links = p.links?.filter((l) => l.id !== id);
    if (!p.links?.length) delete p.links;
  });
}

/** Move a link one place up (-1) or down (1) in the tree. */
export function moveLink(projectId: string, id: string, by: -1 | 1) {
  edit(projectId, (p) => {
    const ls = p.links ?? [];
    const i = ls.findIndex((l) => l.id === id), j = i + by;
    if (i < 0 || j < 0 || j >= ls.length) return;
    [ls[i], ls[j]] = [ls[j], ls[i]];
  });
}

/** Add a project and make it active. Returns its id. */
export function addProject(name: string, host: string, path: string): string {
  const id = newId();
  host = host || "local";
  // A new project picks the next accent so neighbours in the sidebar differ.
  const accent = ACCENTS[app.projects.length % ACCENTS.length];
  setApp(produce((s) => {
    s.projects.push({
      id, name, host, path, tabs: [], ws: 0,
      spaces: Array.from({ length: SPACES }, newSpace), accent, bg: "none", dim: 0, favs: [],
    });
    s.activeProject = id;
    leaveShared(s);
    if (!s.environments.includes(host)) s.environments.push(host);
    s.recent = [{ host, path }, ...s.recent.filter((r) => r.host !== host || r.path !== path)].slice(0, RECENT_MAX);
  }));
  return id;
}

/**
 * Add the tour's sample project at `path` and make it active: claude at work, a dev server and
 * the editor on workspace 1, pi on workspace 2. Not added to Recent. Returns its id.
 */
export function addSampleProject(path: string): string {
  const id = newId();
  const agent = (a: string) => app.agents.find((x) => x.id === a);
  const term = (space: number, demo: DemoKind, a: string, name: string, cmd: string): Tab =>
    ({ id: newId(), kind: "term", space, demo, agent: agent(a)?.id, name, cmd });
  const tabs = [term(0, "claude", "claude", "claude", "claude"), term(0, "server", "shell", "shell", ""), { id: newId(), kind: "editor", space: 0 } as Tab, term(1, "pi", "pi", "pi", "pi")];
  const spaces = Array.from({ length: SPACES }, newSpace);
  spaces[0].focus = tabs[0].id;
  spaces[1].focus = tabs[3].id;
  setApp(produce((s) => {
    s.projects.push({ id, name: "tour", host: "local", path, tabs, ws: 0, spaces, accent: "#bb9af7", bg: "none", dim: 0, favs: [], sample: true });
    s.activeProject = id;
    leaveShared(s);
  }));
  return id;
}

/** Add a Worktree under `parentId` and, unless `activate` is false, make it active. Returns its id. */
export function addWorktree(parentId: string, w: { path: string; branch: string; issue?: string; copy?: { repos: string[] }; sandbox?: string }, activate = true): string {
  const id = newId();
  setApp(produce((s) => {
    const parent = s.projects.find((p) => p.id === parentId);
    if (!parent) return;
    // An accent no other checkout of the repo has, so each branch's windows look different.
    const family = s.projects.filter((p) => p.id === parentId || p.parent === parentId).map((p) => p.accent);
    const accent = ACCENTS.find((a) => !family.includes(a)) ?? ACCENTS[family.length % ACCENTS.length];
    let at = 0;
    s.projects.forEach((p, i) => { if (p.id === parentId || p.parent === parentId) at = i + 1; });
    s.projects.splice(at, 0, {
      id, name: w.branch, host: parent.host, path: w.path, tabs: [], ws: 0,
      spaces: Array.from({ length: SPACES }, newSpace), accent, bg: "none", dim: 0, favs: [...parent.favs],
      parent: parentId, branch: w.branch, ...(w.issue ? { issue: w.issue } : {}), ...(w.copy ? { copy: w.copy } : {}),
      ...(w.sandbox ? { sandbox: w.sandbox } : {}),
    });
    if (!activate) return;
    s.activeProject = id;
    leaveShared(s);
  }));
  return id;
}

export function renameProject(projectId: string, name: string) {
  edit(projectId, (p) => { p.name = name; });
}

/** The repo's branch prefix, already cleaned (worktrees.ts `cleanPrefix`); empty clears it. */
export function setBranchPrefix(projectId: string, prefix: string) {
  edit(projectId, (p) => {
    if (prefix) p.branchPrefix = prefix;
    else delete p.branchPrefix;
  });
}

/** The ignored files New worktree copied for this repo, out of those it listed. */
export function setCopyIgnored(projectId: string, ticked: string[], known: string[]) {
  edit(projectId, (p) => {
    if (known.length) p.copyIgnored = { ticked, known };
    else delete p.copyIgnored;
  });
}

/** The repo's New worktree setup script; empty clears it. */
export function setWorktreeSetup(projectId: string, script: string) {
  edit(projectId, (p) => {
    if (script.trim()) p.setup = script;
    else delete p.setup;
  });
}

export function setIcon(projectId: string, icon: ProjectIcon) {
  edit(projectId, (p) => { p.icon = icon; });
}

export function addEnvironment(host: string) {
  setApp(produce((s) => {
    if (!s.environments.includes(host)) s.environments.push(host);
  }));
}

/** Drop an environment from the sidebar. Its projects must be removed first. */
export function removeEnvironment(host: string) {
  setApp(produce((s) => {
    s.environments = s.environments.filter((h) => h !== host);
    delete s.envStyles[host];
    delete s.envSsh[host];
    delete s.envLocks[host];
  }));
}

/** Point an Environment at another destination. The host is its key, so everything kept by host
 *  follows: its place in the sidebar, projects, name, ssh options, PIN, recents and scoped Commands. */
export function moveEnvironment(from: string, to: string) {
  setApp(produce((s) => {
    s.environments = s.environments.map((h) => (h === from ? to : h));
    for (const byHost of [s.envStyles, s.envSsh, s.envLocks] as Record<string, unknown>[]) {
      if (from in byHost) byHost[to] = byHost[from];
      delete byHost[from];
    }
    for (const p of s.projects) if (p.host === from) p.host = to;
    for (const a of s.agents) if (a.scope && "env" in a.scope && a.scope.env === from) a.scope = { env: to };
    const seen = new Set<string>();
    s.recent = s.recent.map((r) => (r.host === from ? { ...r, host: to } : r)).filter((r) => {
      const key = `${r.host}\n${r.path}`;
      return !seen.has(key) && !!seen.add(key);
    });
  }));
}

export function setEnvSsh(host: string, ssh: EnvSsh | undefined) {
  setApp(produce((s) => {
    if (ssh) s.envSsh[host] = ssh;
    else delete s.envSsh[host];
  }));
}

export function setEnvLock(host: string, lock: EnvLock | undefined) {
  setApp(produce((s) => {
    if (lock) s.envLocks[host] = lock;
    else delete s.envLocks[host];
  }));
}

/** The environment's display name: the one given, else the host. */
export const envName = (host: string) => app.envStyles[host]?.name || host;
export const envIcon = (host: string) => app.envStyles[host]?.icon || (isLocalHost(host) ? "laptop" : "server");

/** An empty name (or the host itself) goes back to showing the host. */
export function setEnvStyle(host: string, patch: EnvStyle) {
  setApp(produce((s) => {
    const next = { ...s.envStyles[host], ...patch };
    if (next.name === host) next.name = "";
    s.envStyles[host] = next;
  }));
}

/** Move a repo project, with its Worktrees, to just before or after another repo project. */
export function moveProject(id: string, target: string, after: boolean) {
  setApp(produce((s) => {
    const family = (p: Project, root: string) => p.id === root || p.parent === root;
    const moving = s.projects.filter((p) => family(p, id));
    const rest = s.projects.filter((p) => !family(p, id));
    let at = -1;
    rest.forEach((p, i) => { if (family(p, target)) at = after ? i + 1 : at < 0 ? i : at; });
    if (id === target || !moving.length || at < 0) return;
    rest.splice(at, 0, ...moving);
    s.projects = rest;
  }));
}

export const isPinned = (id: string) => app.pinned.includes(id);

/** Pin a project or Worktree to the top of the sidebar, or unpin it. */
export function togglePin(id: string) {
  setApp("pinned", (ids) => ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
}

export function removeProject(id: string) {
  setApp(produce((s) => {
    s.projects = s.projects.filter((p) => p.id !== id);
    s.pinned = s.pinned.filter((x) => x !== id);
    if (s.activeProject === id) s.activeProject = s.projects[0]?.id;
  }));
}

const dropHooks: ((p: Project) => void)[] = [];

/** Run `fn` on each project as it is dropped, while it is still in the store. The modules that keep
 *  something per project or per window register their cleanup here at load (the browser closes its
 *  pages, the terminal its sessions, Appearance the backdrop, and so on), so this file needn't
 *  import them. App imports every one of them at startup, before a project can be dropped. */
export function onProjectDropped(fn: (p: Project) => void) {
  dropHooks.push(fn);
}

/** End a project's windows and drop everything stored for it. Its browser windows on the Shared
 *  Workspaces stay open: another project takes them over. */
export function dropProject(p: Project) {
  for (const t of p.tabs.filter((t) => isShared(t.space))) {
    const heir = [activeProject(), ...app.projects].find((q) => q && q.id !== p.id && !q.sample && canJoin(p, q, t));
    if (heir) setApp(produce((s) => join(s, p.id, heir.id, t.id)));
  }
  for (const fn of dropHooks) fn(p);
  removeProject(p.id);
}

/** An address only the project's own host answers: a dev server or a file. */
const LOCAL_URL = /^(file:|(https?:\/\/)?(localhost|127\.|0\.0\.0\.0|\[::1?\]))/i;

/** Whether a window can become another project's. A browser window can; the rest are about their
 *  project's folder, and a running program is known to agents and the sandbox by its project. */
const canJoin = (from: Project, to: Project, t: Tab) =>
  t.kind === "browser" && (from.host === to.host || !t.pages?.some((pg) => LOCAL_URL.test(pg.url)));

/** Hand a window to another project, on the workspace it is on. Its pages keep their profile, or they
 *  would load again signed out. */
function join(s: Persisted, fromId: string, toId: string, tabId: string) {
  const from = s.projects.find((p) => p.id === fromId), to = s.projects.find((p) => p.id === toId);
  const i = from?.tabs.findIndex((t) => t.id === tabId) ?? -1;
  if (!from || !to || i < 0) return;
  const profile = tabProfile(from, from.tabs[i]).id;
  const [tab] = from.tabs.splice(i, 1);
  if (projectProfile(to).id === profile) delete tab.profile;
  else tab.profile = profile;
  to.tabs.push(tab);
}

/** Add a window on the active workspace and focus it. `after` inserts it right after that tab. */
export function addTab(projectId: string, kind: TabKind, opts: { url?: string; path?: string; after?: string; agent?: Agent; by?: "agent"; db?: string; once?: true; space?: number } = {}) {
  const id = newId();
  edit(projectId, (p, s) => {
    const a = opts.agent;
    // Another workspace than the active one gets the window without being gone to.
    const at = opts.space ?? wsOf(p);
    const tab: Tab = {
      id, kind, space: at,
      ...(kind === "browser" ? { ...newPages(opts.url ?? ""), ...(a ? { agent: a.id, name: a.name } : {}), ...(a?.profile ? { profile: a.profile } : {}), ...(app.settings.pageProfiles ? { profileScope: "page" as const } : {}), ...(app.settings.sideTabs && a?.bar !== "app" ? { tabsAt: "side" as const } : {}) } : {}),
      ...(kind === "editor" && opts.path ? { path: opts.path, files: [opts.path] } : {}),
      ...(kind === "db" && opts.db ? { db: opts.db } : {}),
      ...(kind === "term" ? { agent: a?.id, name: a?.name ?? "shell", ...(a && namesWindows(a, app.settings.nameCommands) ? { label: nextLabel(p, a) } : {}), cmd: a?.command ?? "", ...(opts.by ? { by: opts.by } : {}), ...(opts.once ? { once: true as const } : {}) } : {}),
    };
    const i = opts.after ? p.tabs.findIndex((t) => t.id === opts.after) : -1;
    if (i >= 0) p.tabs.splice(i + 1, 0, tab);
    else p.tabs.push(tab);
    if (isShared(at)) orderShared(s, id, opts.after);
    spaceIn(s, p, at)!.focus = id;
    endMono(s, p, at);
  });
  return id;
}

/** The list's first name no terminal of `p` has, else `claude 4`. */
function nextLabel(p: Project, a: Agent): string {
  const terms = p.tabs.filter((t) => t.kind === "term");
  return pickName(agentNames(), terms.map(tabName), a.name, terms.filter((t) => t.agent === a.id).length);
}

/** The names new terminal windows take. */
export const agentNames = () => app.settings.agentNames ?? AGENT_NAMES;

/** Name a window; blank goes back to its Command's name. */
export function setTabLabel(projectId: string, tabId: string, name: string) {
  const v = name.trim().slice(0, WINDOW_NAME_MAX);
  editTab(projectId, tabId, (t) => { if (v) t.label = v; else delete t.label; });
}

/** The name list (undefined: the default) and which Commands take names (undefined: the defaults). */
export function setAgentNames(names: string[] | undefined) {
  setApp("settings", "agentNames", names);
}
export function setNameCommand(id: string, on: boolean | undefined) {
  setApp(produce((s) => {
    const m = { ...s.settings.nameCommands };
    if (on === undefined) delete m[id]; else m[id] = on;
    s.settings.nameCommands = Object.keys(m).length ? m : undefined;
  }));
}

export function removeTab(projectId: string, tabId: string) {
  editOwner(projectId, tabId, (p, s, tab) => takeTab(s, p, tab));
  setLive(produce((l) => delete l[tabId]));
}

function takeTab(s: Persisted, p: Project, tab: Tab) {
  const id = tab.id, i = tab.space, was = tabsIn(s, p, i).map((t) => t.id);
  p.tabs.splice(p.tabs.findIndex((t) => t.id === id), 1);
  if (spaceIn(s, p, i)!.mono === id) endMono(s, p, i);
  refocus(s, p, i, id, was);
}

/** Move a tab to another project's active workspace and focus it there; one on a Shared Workspace stays
 *  on it, and none is put on one. Its terminal keeps running:
 *  it keeps the session name it started with, so a later launch still attaches to it. */
export function moveTab(fromId: string, toId: string, tabId: string) {
  if (fromId === toId) return;
  setApp(produce((s) => {
    const from = s.projects.find((p) => p.id === fromId);
    const to = s.projects.find((p) => p.id === toId);
    const i = from?.tabs.findIndex((t) => t.id === tabId) ?? -1;
    if (!from || !to || i < 0) return;
    const name = sessionName(from, from.tabs[i]);
    const at = from.tabs[i].space, was = tabsIn(s, from, at).map((t) => t.id);
    const [tab] = from.tabs.splice(i, 1);
    tab.session = name;
    if (isShared(at)) return void to.tabs.push(tab);
    if (from.spaces[at].mono === tabId) endMono(s, from, at);
    refocus(s, from, at, tabId, was);
    const ws = wsOf(to);
    tab.space = isShared(ws) ? to.ws : ws;
    delete tab.min;
    delete tab.maxHid;
    to.tabs.push(tab);
    to.spaces[tab.space].focus = tabId;
    endMono(s, to, tab.space);
  }));
}

/** Re-insert a tab removed with removeTab (undo), at its old index. */
export function restoreTab(projectId: string, tab: Tab, index: number) {
  edit(projectId, (p, s) => {
    p.tabs.splice(Math.min(index, p.tabs.length), 0, tab);
    // Its place among the Shared Workspaces' windows is still in their order.
    if (isShared(tab.space) && !s.shared.order.includes(tab.id)) orderShared(s, tab.id);
    bringUp(s, p, tab.space);
    spaceIn(s, p, tab.space)!.focus = tab.id;
  });
}

/** Show workspace `i` if neither Screen does, on the one in use. */
function bringUp(s: Persisted, p: Project, i: number) {
  if (!screenOf(p, i)) setWs(s, p, screen(), i);
}

/** Focus a tab, switching to its project and workspace if needed. A minimised tab comes back.
 *  One on the other Screen is focused there. One on a Shared Workspace leaves the active project as it is. */
export function focusTab(projectId: string, tabId: string) {
  editOwner(projectId, tabId, (p, s, t) => {
    // A window the maximized one hid: bringing it back ends the maximize, and the others return too.
    if (t.maxHid) endMono(s, p, t.space);
    delete t.min;
    if (!isShared(t.space)) s.activeProject = p.id;
    bringUp(s, p, t.space);
    spaceIn(s, p, t.space)!.focus = tabId;
  });
  const p = ownerOf(tabId), t = p?.tabs.find((x) => x.id === tabId);
  const on = p && t && screenOf(p, t.space);
  if (on) toScreen(on, true);
  if (live[tabId]?.attention) setLive(tabId, "attention", false);
}

const NONE: ReadonlySet<string> = new Set();
const [liftedTabs, setLiftedTabs] = createSignal(NONE);
/** Tabs on their way from one Screen to the other: neither canvas draws them. */
export const lifted = liftedTabs;

/** Run `move`, which takes `ids` from one Screen to the other. They leave the one before they come up
 *  on the other: a window's terminal, editor and webview each exist once. */
function lift(ids: string[], move: () => void) {
  setLiftedTabs(new Set(ids));
  try {
    move();
  } finally {
    setLiftedTabs(NONE);
  }
}

/** Show workspace `i` on a Screen, by default the one in use. When the other Screen has it, they swap. */
export function goSpace(projectId: string, i: number, on: Screen = screen()) {
  const project = projectById(projectId);
  if (!project) return;
  const was = wsOf(project, on), swap = secondOpen() && was !== i && screenOf(project, i) !== undefined;
  const go = () => edit(projectId, (p, s) => {
    setWs(s, p, on, i);
    if (swap) setWs(s, p, on === "second" ? "main" : "second", was);
    const sp = spaceIn(s, p, i)!, open = tabsIn(s, p, i).filter((t) => !t.min);
    if (!open.some((t) => t.id === sp.focus)) sp.focus = open[0]?.id;
  });
  if (swap) lift([...tabsIn(app, project, i), ...tabsIn(app, project, was)].map((t) => t.id), go);
  else go();
}

/** Write down the workspace the Second Window shows, so it stays there while windows come and go. */
export function keepSecondWs(projectId: string) {
  edit(projectId, (p) => {
    const i = secondWs(p);
    if (!isShared(i)) p.ws2 = i;
  });
}

/** The Second Window is wanted: it opens again with the app. */
export function setSecondWanted(on: boolean) {
  setApp("second", on || undefined);
}

/** Move a tab to another workspace without following it. From a Shared Workspace to one of 1 to 4, a
 *  browser window joins the active project and any other goes back to its own (canJoin). Returns the
 *  project it is in then. */
export function sendTo(projectId: string, tabId: string, i: number): Project | undefined {
  lift([tabId], () => editOwner(projectId, tabId, (p, s, t) => {
    if (t.space === i) return;
    const from = t.space, was = tabsIn(s, p, from).map((x) => x.id);
    if (spaceIn(s, p, from)!.mono === tabId) endMono(s, p, from);
    t.space = i;
    if (t.maxHid) { delete t.min; delete t.maxHid; }
    refocus(s, p, from, tabId, was);
    if (isShared(i)) orderShared(s, tabId);
    const active = s.projects.find((q) => q.id === s.activeProject);
    const to = isShared(from) && !isShared(i) && active && active.id !== p.id && canJoin(p, active, t) ? active : p;
    if (to !== p) join(s, p.id, to.id, tabId);
    if (!t.min) spaceIn(s, to, i)!.focus = tabId;
  }));
  return ownerOf(tabId);
}

/** Move a tab to another workspace as sendTo does, and go there with it: it comes up focused, in the
 *  other OS window when that one shows the workspace. */
export function takeTo(projectId: string, tabId: string, i: number): Project | undefined {
  const to = sendTo(projectId, tabId, i);
  if (!to) return;
  // A maximized window there would cover the one that came.
  edit(to.id, (p, s) => endMono(s, p, i));
  focusTab(to.id, tabId);
  return to;
}

/** Swap two windows of one workspace in its tiling order. */
export function swapTabs(projectId: string, a: string, b: string) {
  editOwner(projectId, a, (p, s, t) => {
    const swap = (list: string[] | Tab[], i: number, j: number) => {
      if (i >= 0 && j >= 0) [list[i], list[j]] = [list[j], list[i]];
    };
    if (isShared(t.space)) swap(s.shared.order, s.shared.order.indexOf(a), s.shared.order.indexOf(b));
    else swap(p.tabs, p.tabs.findIndex((x) => x.id === a), p.tabs.findIndex((x) => x.id === b));
    endMono(s, p, t.space);
  });
}

/** Make a tab the main window of its workspace (first in tiling order). */
export function promote(projectId: string, tabId: string) {
  editOwner(projectId, tabId, (p, s, t) => {
    if (isShared(t.space)) s.shared.order = [tabId, ...s.shared.order.filter((x) => x !== tabId)];
    else p.tabs.unshift(...p.tabs.splice(p.tabs.findIndex((x) => x.id === tabId), 1));
    endMono(s, p, t.space);
  });
}

/** Take a tab off the canvas, keeping its place in tiling order; focus moves to the open tab before it. */
export function minimiseTab(projectId: string, tabId: string) {
  editOwner(projectId, tabId, (p, s, t) => {
    if (t.min) return;
    if (spaceIn(s, p, t.space)!.mono === tabId) endMono(s, p, t.space);
    t.min = Date.now();
    refocus(s, p, t.space, tabId, tabsIn(s, p, t.space).map((x) => x.id));
  });
}

/** The workspace's most recently minimised tab, if any. */
export const lastMinimised = (p: Project, ws = wsOf(p)) =>
  visibleTabs(p, ws).filter((t) => t.min).sort((a, b) => b.min! - a.min!)[0];

export function setLayout(projectId: string, layout: Layout, on: Screen = screen()) {
  edit(projectId, (p, s) => { const ws = wsOf(p, on); spaceIn(s, p, ws)!.layout = layout; endMono(s, p, ws); });
}

/** Longest workspace name kept. */
export const SPACE_NAME_MAX = 24;

/** Name workspace `i`; blank (or only spaces) clears the name. */
export function setSpaceName(projectId: string, i: number, name: string) {
  const v = name.trim().slice(0, SPACE_NAME_MAX);
  edit(projectId, (p, s) => { const sp = spaceIn(s, p, i)!; if (v) sp.name = v; else delete sp.name; });
}

/** How a workspace is written in messages: `2`, or `2 · web` once named. */
export const spaceLabel = (p: Project, i: number) => {
  const name = spaceIn(app, p, i)?.name;
  return name ? `${i + 1} · ${name}` : `${i + 1}`;
};

export function setRatio(projectId: string, ratio: number, on: Screen = screen()) {
  edit(projectId, (p, s) => { spaceIn(s, p, wsOf(p, on))!.ratio = Math.min(0.8, Math.max(0.2, ratio)); });
}

/** Maximize a window, or restore it. Maximized, it is the only window on its workspace: the others
 *  are minimised (kept in the Tab Strip) and come back when it is restored. */
export function toggleMono(projectId: string, tabId: string) {
  editOwner(projectId, tabId, (p, s, tab) => {
    const ws = tab.space;
    const sp = spaceIn(s, p, ws)!;
    const was = sp.mono;
    endMono(s, p, ws);
    if (was !== tabId) {
      sp.mono = tabId;
      const now = Date.now();
      for (const t of tabsIn(s, p, ws)) {
        if (t.id === tabId || t.min) continue;
        t.min = now;
        t.maxHid = true;
      }
    }
    sp.focus = tabId;
  });
}

/** End workspace `i`'s maximized window, if it has one: the windows it minimised come back where they were. */
function endMono(s: Persisted, p: Project, i: number) {
  const sp = spaceIn(s, p, i);
  if (!sp?.mono) return;
  sp.mono = undefined;
  for (const t of tabsIn(s, p, i)) {
    if (!t.maxHid) continue;
    delete t.min;
    delete t.maxHid;
  }
}

export function setGap(gap: number) {
  setApp("gap", Math.round(Math.min(GAP_MAX, Math.max(0, gap))));
}

/** Carousel gutter in px each side, or undefined for auto. */
export function setMonoGutter(px: number | undefined) {
  setApp("settings", "monoGutter", px === undefined ? undefined : Math.round(Math.max(0, px)));
}

/** One git colour, or undefined to follow the theme again. */
export function setGitColor(key: GitColor, color: string | undefined) {
  setApp(produce((s) => {
    const c = (s.settings.gitColors ??= {});
    if (color) c[key] = color;
    else delete c[key];
    if (!Object.keys(c).length) delete s.settings.gitColors;
  }));
}

/** One signal colour, or undefined to follow the theme again. */
export function setSignalColor(key: AgentState, color: string | undefined) {
  setApp(produce((s) => {
    const c = (s.settings.signalColors ??= {});
    if (color) c[key] = color;
    else delete c[key];
    if (!Object.keys(c).length) delete s.settings.signalColors;
  }));
}

/** The app's theme by id: "system" follows the OS, with the Day and Night themes. */
export function setTheme(theme: string) {
  setApp("settings", "theme", theme === "system" ? undefined : theme);
}

/** The theme used while the OS is light ("day") or dark ("night"), when following it. */
export function setThemeSlot(slot: "day" | "night", id: string) {
  setApp("settings", slot === "day" ? "themeDay" : "themeNight", id);
}

/** The interface or code font by family, or undefined for the default. */
export function setFont(kind: "ui" | "mono", name: string | undefined) {
  setApp("settings", kind === "ui" ? "fontUi" : "fontMono", name || undefined);
}

/** Diff line tint in %, or undefined for GIT_TINT. */
export function setGitTint(pct: number | undefined) {
  setApp("settings", "gitTint", pct === undefined ? undefined : Math.round(Math.min(60, Math.max(0, pct))));
}

/** The agent New worktree opens by default: the one picked in Settings › Git if it is still there,
 *  else the first with a command (claude, usually). "" opens nothing. */
export function worktreeAgent(): string {
  const id = app.settings.worktreeAgent;
  if (id === "" || app.agents.some((a) => a.id === id)) return id!;
  return app.agents.find((a) => a.command.trim())?.id ?? "";
}

/** The agent New worktree opens by default, "" for nothing, or undefined for the first with a command. */
export function setWorktreeAgent(id: string | undefined) {
  setApp("settings", "worktreeAgent", id);
}

/** The Draft Command a ✦ Draft of this kind runs. */
export function draftCommand(kind: DraftKind): string {
  return app.settings.draftCommands?.[kind]?.trim() || DRAFT_COMMAND;
}

/** A kind's Draft Command, or undefined for DRAFT_COMMAND. Kept as typed (a space mid-typing
 *  must survive); blank means unset. */
export function setDraftCommand(kind: DraftKind, cmd: string | undefined) {
  setApp(produce((s) => {
    const c = (s.settings.draftCommands ??= {});
    if (cmd?.trim()) c[kind] = cmd;
    else delete c[kind];
    if (!Object.keys(c).length) delete s.settings.draftCommands;
  }));
}

/** Show, hide or auto-hide the sidebar's Environment headers. */
export function setEnvHeaders(v: "show" | "auto" | "hide") {
  setApp("settings", "envHeaders", v === "show" ? undefined : v);
}

/** Whether the sidebar leaves out its Environment headers just now. */
export const envHeadersHidden = () =>
  app.settings.envHeaders === "hide" || (app.settings.envHeaders === "auto" && app.environments.length < 2);

/** Turn Media Controls on or off; on is kept as unset. */
export function setMedia(on: boolean) {
  setApp("settings", "media", on ? undefined : false);
}

/** Turn Linked Folders on or off (Settings › Files, Welcome › Where do you work?). */
export function setLinkedFolders(on: boolean) {
  setApp("settings", "linkedFolders", on ? undefined : false);
}

/** Show or hide Claude's usage in the status line. */
export function setClaudeUsage(on: boolean) {
  setApp("settings", "claudeUsage", on ? undefined : false);
}

/** Claude's daily target, % of the weekly limit; 0 or undefined turns the pace line off. */
export function setClaudeDailyTarget(pct: number | undefined) {
  const v = pct === undefined || !Number.isFinite(pct) ? 0 : Math.min(100, Math.max(0, Math.round(pct * 10) / 10));
  setApp("settings", "claudeDailyTarget", v || undefined);
}

/** Whether the pace line jumps once a day or moves smoothly. */
export function setClaudePace(pace: "day" | "smooth") {
  setApp("settings", "claudePace", pace === "smooth" ? "smooth" : undefined);
}

/** The target warning's sound: a sound id, "off", or the default ("chime"). */
export function setClaudeTargetSound(id: string) {
  setApp("settings", "claudeTargetSound", id === "chime" ? undefined : id);
}

/** Show or hide Command Code's usage in the status line. */
export function setCommandCodeUsage(on: boolean) {
  setApp("settings", "commandCodeUsage", on ? undefined : false);
}

/** Go to File's default skip list; the same as `fs::SKIP` in shared/fs.rs. `.git` is always skipped. */
export const SKIP_FOLDERS = ["node_modules", "target", "dist", "build", ".venv", "venv", "__pycache__", ".next", ".cache"];

export const skipFolders = () => app.settings.skipFolders ?? SKIP_FOLDERS;

/** Folder names Go to File leaves out, or undefined for the default list. */
export function setSkipFolders(names: string[] | undefined) {
  const clean = names && [...new Set(names.map((n) => n.trim().replace(/^\/+|\/+$/g, "")).filter(Boolean))];
  setApp("settings", "skipFolders", clean);
}

export function setSidebarCollapsed(collapsed: boolean) {
  setApp("sidebarCollapsed", collapsed);
}

export function setNotify(patch: Partial<NotifySettings>) {
  setApp(produce((s) => Object.assign(s.notify, patch)));
}

/** Change a project's signal settings; an undefined value goes back to the app-wide default. */
export function setProjectNotify(projectId: string, patch: ProjectNotify) {
  edit(projectId, (p) => {
    const n = (p.notify ??= {}) as Record<string, unknown>;
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) delete n[k];
      else n[k] = v;
    }
  });
}

export function setAppearance(projectId: string, patch: Partial<Pick<Project, "accent" | "bg" | "bgFile" | "bgPlay" | "dim" | "fx" | "clear">>) {
  edit(projectId, (p) => Object.assign(p, patch));
}

/** Change a project's PDF export settings; an unset field goes back to its default. */
export function setMdExport(projectId: string, patch: Partial<MdExport>) {
  edit(projectId, (p) => {
    const next: MdExport = { ...p.mdExport, ...patch };
    for (const k of Object.keys(next) as (keyof MdExport)[]) if (next[k] === undefined || next[k] === "") delete next[k];
    if (Object.keys(next).length) p.mdExport = next;
    else delete p.mdExport;
  });
}

function newPages(url: string): Pick<Tab, "pages" | "page"> {
  const id = newId();
  return { pages: [{ id, url }], page: id };
}

function editTab(projectId: string, tabId: string, fn: (t: Tab) => void) {
  editOwner(projectId, tabId, (_, __, t) => fn(t));
}
/** The window editTab would change. */
const projectOfTab = (projectId: string, tabId: string): Tab | undefined =>
  (projectById(projectId)?.tabs.find((t) => t.id === tabId)) ?? app.projects.flatMap((p) => p.tabs).find((t) => t.id === tabId);

/** A terminal whose agent quit carries on as a plain login shell. */
export function becomeShell(projectId: string, tabId: string) {
  editTab(projectId, tabId, (t) => Object.assign(t, { agent: undefined, name: "shell", cmd: "", resume: undefined }));
}

/** The conversation this tab reopens after a restart; unset starts a new one. */
export function setTabResume(projectId: string, tabId: string, resume: AgentSession | undefined) {
  editTab(projectId, tabId, (t) => { t.resume = resume; });
}

/** Whether tri-code can start this tab's pi over in another folder with its conversation: a plain
 *  `pi` it launched itself, which agents/resume.rs can add flags to (`agent_of`), with a session id. */
export function piCanFollow(t: Pick<Tab, "cmd" | "resume" | "once">): boolean {
  const cmd = t.cmd?.trim() ?? "";
  if (t.once || t.resume?.kind !== "pi" || /[&|;<>`$%^()\n"']/.test(cmd)) return false;
  const [program, ...flags] = cmd.split(/\s+/);
  const choosing = ["-r", "--resume", "-c", "--continue", "--session", "--session-id", "--settings", "--fork", "--no-session", "-p", "--print", "--export", "--session-dir", "--fork-session"];
  return ["pi", "pi.cmd", "pi.exe"].includes(program) && !flags.some((f) => choosing.includes(f.split("=")[0]));
}

/** Two tabs can't reopen one conversation: the first keeps it, a later one starts new. Pure, for bun test. */
export function dropDuplicateResumes(tabs: Tab[], seen = new Set<string>()) {
  for (const t of tabs) {
    if (!t.resume) continue;
    const key = `${t.resume.kind}:${t.resume.id}`;
    if (seen.has(key)) delete t.resume;
    else seen.add(key);
  }
}

/** The Connection a database window shows; unset goes back to its start page. */
export function setTabDb(projectId: string, tabId: string, db: string | undefined) {
  editTab(projectId, tabId, (t) => { t.db = db; });
}

/** A Workflow window shows one Workflow, by name, of the project's own or of the templates. */
export function setTabWorkflow(projectId: string, tabId: string, name: string | undefined, templates: boolean) {
  editTab(projectId, tabId, (t) => {
    if (name) t.workflow = name;
    else delete t.workflow;
    if (templates) t.wfTemplates = true;
    else delete t.wfTemplates;
  });
}

/** An Issues Panel shows its issues as the list or the Timeline. */
export function setTabTimeline(projectId: string, tabId: string, on: boolean) {
  editTab(projectId, tabId, (t) => { if (on) t.timeline = true; else delete t.timeline; });
}

/** A multi-line command's lines have been typed into its shell. */
export function markTyped(projectId: string, tabId: string) {
  editTab(projectId, tabId, (t) => { t.typed = true; });
}

/** Set a page's address; `here` (when given) says whether it is on this machine rather than a remote project's host. */
export function setPageUrl(projectId: string, tabId: string, pageId: string, url: string, here?: boolean) {
  editTab(projectId, tabId, (t) => {
    const pg = t.pages?.find((x) => x.id === pageId);
    if (!pg) return;
    pg.url = url;
    if (here) pg.here = true;
    else if (here === false) delete pg.here;
  });
}

/** Put a window's groups right after a change to its pages: each group's pages together where its first
 *  one is, no page in a group that is gone, no group without pages. */
function tidyGroups(t: Tab) {
  const pages = t.pages;
  if (!pages) return;
  const known = new Set((t.groups ?? []).map((g) => g.id)), done = new Set<string>(), out: Page[] = [];
  for (const pg of pages) if (pg.group && !known.has(pg.group)) delete pg.group;
  for (const pg of pages) {
    if (!pg.group) out.push(pg);
    else if (!done.has(pg.group)) {
      done.add(pg.group);
      out.push(...pages.filter((x) => x.group === pg.group));
    }
  }
  if (out.some((pg, i) => pg.id !== pages[i].id)) t.pages = out;
  if (!done.size) delete t.groups;
  else if (done.size < known.size) t.groups = t.groups!.filter((g) => done.has(g.id));
}

/** Where a page or a group is dropped: beside a page, or at the end without one. */
export type PageSpot = { page?: string; after?: boolean };

/** Take the pages `moves` picks and put them, in order, at `to`. */
function placePages(t: Tab, moves: (pg: Page) => boolean, to: PageSpot) {
  const pages = t.pages ?? [], taken = pages.filter(moves), rest = pages.filter((pg) => !moves(pg));
  const i = rest.findIndex((pg) => pg.id === to.page);
  rest.splice(i < 0 ? rest.length : i + (to.after ? 1 : 0), 0, ...taken);
  t.pages = rest;
}

/** Move a page beside another, into `group` or out of any. Beside itself only its group changes. */
export function movePage(projectId: string, tabId: string, pageId: string, to: PageSpot & { group?: string }) {
  editTab(projectId, tabId, (t) => {
    const pg = t.pages?.find((x) => x.id === pageId);
    if (!pg) return;
    if (to.group) pg.group = to.group;
    else delete pg.group;
    if (to.page !== pageId) placePages(t, (x) => x.id === pageId, to);
    tidyGroups(t);
  });
}

/** Move a whole group beside a page that isn't its own. */
export function movePageGroup(projectId: string, tabId: string, groupId: string, to: PageSpot) {
  editTab(projectId, tabId, (t) => {
    if (t.pages?.find((x) => x.id === to.page)?.group === groupId) return;
    placePages(t, (x) => x.group === groupId, to);
    tidyGroups(t);
  });
}

/** Put a page last in a group; without one, just after the group it leaves. */
export function setPageInGroup(projectId: string, tabId: string, pageId: string, group: string | undefined) {
  const t = projectOfTab(projectId, tabId), pg = t?.pages?.find((x) => x.id === pageId);
  if (!t || !pg || pg.group === group) return;
  const last = groupPages(t, (group ?? pg.group)!).filter((x) => x.id !== pageId).at(-1);
  movePage(projectId, tabId, pageId, { page: last?.id ?? pageId, after: true, group });
}

/** The colour the window's next group gets: the first its groups don't have. */
export function nextGroupColor(t: Tab): GroupColor {
  const used = (t.groups ?? []).map((g) => g.color);
  return GROUP_COLORS.find((c) => !used.includes(c)) ?? GROUP_COLORS[used.length % GROUP_COLORS.length];
}

/** Start a group with one page; returns its id. */
export function newPageGroup(projectId: string, tabId: string, pageId: string): string {
  const id = newId();
  setPageInGroup(projectId, tabId, pageId, undefined);
  editTab(projectId, tabId, (t) => {
    const pg = t.pages?.find((x) => x.id === pageId);
    if (!pg) return;
    t.groups = [...(t.groups ?? []), { id, name: "", color: nextGroupColor(t) }];
    pg.group = id;
  });
  return id;
}

/** Start a group of a loose page and another put after it, where the loose one is; returns its id. */
export function groupPagesTogether(projectId: string, tabId: string, ontoId: string, pageId: string): string | undefined {
  const pages = projectOfTab(projectId, tabId)?.pages ?? [], onto = pages.find((x) => x.id === ontoId);
  if (!onto || onto.group || ontoId === pageId || !pages.some((x) => x.id === pageId)) return;
  const id = newPageGroup(projectId, tabId, ontoId);
  setPageInGroup(projectId, tabId, pageId, id);
  return id;
}

/** Rename, recolour or fold a group. */
export function editPageGroup(projectId: string, tabId: string, groupId: string, patch: { name?: string; color?: GroupColor; folded?: boolean }) {
  editTab(projectId, tabId, (t) => {
    const g = t.groups?.find((x) => x.id === groupId);
    if (!g) return;
    if (patch.name !== undefined) g.name = patch.name;
    if (patch.color) g.color = patch.color;
    if (patch.folded) g.folded = true;
    else if (patch.folded === false) delete g.folded;
  });
}

/** Undo a group: its pages stay where they are. */
export function ungroupPages(projectId: string, tabId: string, groupId: string) {
  editTab(projectId, tabId, (t) => {
    for (const pg of t.pages ?? []) if (pg.group === groupId) delete pg.group;
    tidyGroups(t);
  });
}

/** A browser window's tabs down the side, or in its title bar. */
export function setTabsAt(projectId: string, tabId: string, side: boolean) {
  editTab(projectId, tabId, (t) => { if (side) t.tabsAt = "side"; else delete t.tabsAt; });
}

/** Side Tabs folded to icons, or pinned open. */
export function setTabsFolded(projectId: string, tabId: string, folded: boolean) {
  editTab(projectId, tabId, (t) => { if (folded) t.tabsFolded = true; else delete t.tabsFolded; });
}

/**
 * Add a page to a browser window, after `opener` and the pages it already opened (so several
 * Ctrl+clicks line up in click order) and in its group, last in `group`, or at the end. `show`
 * makes it the shown page.
 */
export function addPage(projectId: string, tabId: string, url: string, opts: { opener?: string; show?: boolean; group?: string } = {}) {
  const id = newId();
  editTab(projectId, tabId, (t) => {
    const pages = (t.pages ??= []);
    let at = opts.opener ? pages.findIndex((x) => x.id === opts.opener) : -1;
    const group = at < 0 ? t.groups?.find((g) => g.id === opts.group)?.id : pages[at].group;
    if (at < 0) at = group ? pages.findLastIndex((x) => x.group === group) : pages.length - 1;
    else while (pages[at + 1]?.opener === opts.opener && pages[at + 1].group === group) at++;
    // Page Profiles: a page opened from another keeps its profile, so a sign-in it starts goes on working.
    const from = t.profileScope === "page" ? pages.find((x) => x.id === (opts.opener ?? t.page))?.profile : undefined;
    pages.splice(at + 1, 0, { id, url, ...(opts.opener ? { opener: opts.opener } : {}), ...(from ? { profile: from } : {}), ...(group ? { group } : {}) });
    if (opts.show || !t.page) t.page = id;
    tidyGroups(t);
  });
  return id;
}

export function showPage(projectId: string, tabId: string, pageId: string) {
  editTab(projectId, tabId, (t) => { t.page = pageId; });
}

/** Remove a page; the next one to the right is shown, else the one to the left. The caller closes the window instead of removing its last page. */
export function removePage(projectId: string, tabId: string, pageId: string) {
  editTab(projectId, tabId, (t) => {
    const pages = t.pages ?? [];
    const i = pages.findIndex((x) => x.id === pageId);
    if (i < 0 || pages.length < 2) return;
    pages.splice(i, 1);
    if (t.page === pageId) t.page = (pages[i] ?? pages[i - 1]).id;
    tidyGroups(t);
  });
}

// ---- pages between windows ----

/** What is dragged out of a browser window's tabs: one page, or a whole group. */
export type DraggedPages = { page: string } | { group: string };

export const draggedPages = (t: Tab, what: DraggedPages): Page[] =>
  (t.pages ?? []).filter((pg) => ("page" in what ? pg.id === what.page : pg.group === what.group));

/** Whether pages can go to another project's window (on a Shared Workspace): not when only their own host answers them. */
export function pagesCanJoin(from: Project, to: Project, t: Tab, what: DraggedPages): boolean {
  return from.id === to.id || canJoin(from, to, { ...t, pages: draggedPages(t, what) });
}

type Taken = { pages: Page[]; profiles: string[]; group?: PageGroup; shown: string };

/** Take pages out of a window, which closes when they were its last. */
function takePages(s: Persisted, p: Project, t: Tab, what: DraggedPages): Taken {
  const all = t.pages ?? [], pages = draggedPages(t, what), first = all.indexOf(pages[0]);
  const group = "group" in what ? t.groups?.find((g) => g.id === what.group) : undefined;
  const taken: Taken = {
    pages, profiles: pages.map((pg) => pageProfile(p, t, pg).id), group: group && { ...group },
    shown: pages.find((pg) => pg.id === t.page)?.id ?? pages[0].id,
  };
  const ids = new Set(pages.map((pg) => pg.id)), rest = all.filter((pg) => !ids.has(pg.id));
  t.pages = rest;
  if (!rest.length) takeTab(s, p, t);
  else {
    if (ids.has(t.page ?? "")) t.page = (rest[first] ?? rest[rest.length - 1]).id;
    tidyGroups(t);
  }
  return taken;
}

/** Put taken pages in a window, one of them shown. Each stays in the profile it was in, or it would load again
 *  signed out: a window in another profile gets Page Profiles for that. */
function putPages(p: Project, t: Tab, { pages, profiles, group, shown }: Taken, to: PageSpot & { group?: string }) {
  const own = tabProfile(p, t).id;
  pages.forEach((pg, i) => {
    delete pg.opener;
    const g = group?.id ?? to.group;
    if (g) pg.group = g;
    else delete pg.group;
    if (profiles[i] === own) delete pg.profile;
    else {
      pg.profile = profiles[i];
      t.profileScope = "page";
    }
  });
  if (group) t.groups = [...(t.groups ?? []), group];
  const list = [...(t.pages ?? [])], i = list.findIndex((pg) => pg.id === to.page);
  list.splice(i < 0 ? list.length : i + (to.after ? 1 : 0), 0, ...pages);
  t.pages = list;
  t.page = shown;
  tidyGroups(t);
}

/** Move pages out to a new browser window on the same workspace, after the window `after`, and focus it. Returns
 *  its id; undefined when they are all the window has. */
export function detachPages(projectId: string, tabId: string, what: DraggedPages, after = tabId): string | undefined {
  let made: string | undefined;
  editOwner(projectId, tabId, (p, s, t) => {
    const n = draggedPages(t, what).length;
    if (!n || n === t.pages!.length) return;
    const taken = takePages(s, p, t, what), id = (made = newId()), profile = taken.profiles[0];
    const tab: Tab = {
      id, kind: "browser", space: t.space, pages: [],
      ...(profile !== projectProfile(p).id ? { profile } : {}),
      ...(t.profileScope ? { profileScope: t.profileScope } : {}),
      ...(t.tabsAt ? { tabsAt: t.tabsAt } : {}), ...(t.tabsFolded ? { tabsFolded: t.tabsFolded } : {}), ...(t.side ? { side: t.side } : {}),
    };
    putPages(p, tab, taken, {});
    const i = p.tabs.findIndex((x) => x.id === after);
    p.tabs.splice((i < 0 ? p.tabs.findIndex((x) => x.id === tabId) : i) + 1, 0, tab);
    if (isShared(tab.space)) orderShared(s, id, after);
    spaceIn(s, p, tab.space)!.focus = id;
    endMono(s, p, tab.space);
  });
  return made;
}

/** Move pages into another browser window, and focus it. The window they leave closes with its last page. */
export function mergePages(tabId: string, what: DraggedPages, toId: string, to: PageSpot & { group?: string } = { after: true }): boolean {
  const from = ownerOf(tabId), target = ownerOf(toId);
  const t = from?.tabs.find((x) => x.id === tabId);
  if (!from || !target || !t || tabId === toId || !draggedPages(t, what).length || !pagesCanJoin(from, target, t, what)) return false;
  let closed = false;
  setApp(produce((s) => {
    const p = s.projects.find((x) => x.id === from.id)!, q = s.projects.find((x) => x.id === target.id)!;
    const src = p.tabs.find((x) => x.id === tabId)!, dst = q.tabs.find((x) => x.id === toId)!;
    putPages(q, dst, takePages(s, p, src, what), to);
    closed = !p.tabs.some((x) => x.id === tabId);
  }));
  if (closed) setLive(produce((l) => delete l[tabId]));
  focusTab(target.id, toId);
  return true;
}

/** Add a favourite at the end of the bar; a URL that is already one is left as it is. */
export function addFav(projectId: string, fav: Fav) {
  edit(projectId, (p) => {
    if (!p.favs.some((f) => f.url === fav.url)) p.favs.push(fav);
  });
}

export function renameFav(projectId: string, url: string, name: string) {
  edit(projectId, (p) => {
    const f = p.favs.find((f) => f.url === url);
    if (f) f.name = name;
  });
}

/** Remember the icon a favourited page reported; a page that is no favourite changes nothing. */
export function setFavIcon(projectId: string, url: string, icon: string) {
  const f = projectById(projectId)?.favs.find((f) => f.url === url);
  if (!f || f.icon === icon) return;
  edit(projectId, (p) => {
    const f = p.favs.find((f) => f.url === url);
    if (f) f.icon = icon;
  });
}

export function removeFav(projectId: string, url: string) {
  edit(projectId, (p) => { p.favs = p.favs.filter((f) => f.url !== url); });
}

/** Move the favourite `url` to just before `before` on the bar. */
export function moveFav(projectId: string, url: string, before: string) {
  edit(projectId, (p) => {
    const from = p.favs.findIndex((f) => f.url === url);
    if (from < 0 || url === before) return;
    const [f] = p.favs.splice(from, 1);
    const to = p.favs.findIndex((x) => x.url === before);
    p.favs.splice(to < 0 ? p.favs.length : to, 0, f);
  });
}

/** Change what an editor tab shows: its file, its open files, its preview tab, its tree. An `undefined` drops the field. */
export function setEditorTab(projectId: string, tabId: string, patch: Partial<Pick<Tab, "path" | "files" | "preview" | "tree" | "side" | "at">>) {
  editTab(projectId, tabId, (t) => {
    for (const [k, v] of Object.entries(patch) as [keyof typeof patch, never][]) {
      if (v === undefined) delete t[k];
      else t[k] = v;
    }
  });
}

/** An Editor or Git tab's side list: shown or hidden, and its width. */
export const setSidePane = (projectId: string, tabId: string, patch: Partial<Pick<Tab, "tree" | "side">>) => setEditorTab(projectId, tabId, patch);

/** The Calculator Window's Tape text, kept per project. */
export function setCalcTape(projectId: string, text: string) {
  edit(projectId, (p) => { p.calc = text; });
}

/** The git window's and the editor's diff orientation, kept per project. */
export function setProjectDiffMode(projectId: string, mode: DiffMode) {
  edit(projectId, (p) => { p.diffMode = mode; });
}

/** A project's diff orientation: its own toggle, else the Settings default. */
export const diffModeOf = (p: Project): DiffMode => p.diffMode ?? app.settings.diffMode ?? "split";

/** Settings › Files: the default for every project. Choosing it clears the projects' own toggles,
 *  so it shows everywhere at once. */
export function setDiffDefault(mode: DiffMode) {
  setApp(produce((s) => {
    s.settings.diffMode = mode;
    for (const p of s.projects) delete p.diffMode;
  }));
}

/** Remembers an agent's answer to the setup question (undefined forgets it, so it is asked again). */
export function setAgentSetup(agent: "claude" | "pi", answer: "installed" | "never" | undefined) {
  setApp(produce((s) => {
    s.agentSetup = { ...s.agentSetup, [agent]: answer };
  }));
}

/** Turn a preview feature on or off (Settings › Preview); off is kept as unset. */
export function setPreview(id: string, on: boolean) {
  setApp(produce((s) => {
    const cur = { ...(s.settings.preview ?? {}) };
    if (on) cur[id] = true;
    else delete cur[id];
    s.settings.preview = Object.keys(cur).length ? cur : undefined;
  }));
}

/** Change Settings › Sandbox; an emptied list of folders is dropped. */
export function setSandboxSettings(patch: { byDefault?: boolean; folders?: string[] }) {
  setApp(produce((s) => {
    const cur = { ...(s.settings.sandbox ?? {}) };
    if (patch.byDefault !== undefined) {
      if (patch.byDefault) delete cur.byDefault;
      else cur.byDefault = false;
    }
    if (patch.folders !== undefined) {
      const clean = [...new Set(patch.folders.map((f) => f.trim()).filter(Boolean))];
      if (clean.length) cur.folders = clean;
      else delete cur.folders;
    }
    s.settings.sandbox = Object.keys(cur).length ? cur : undefined;
  }));
}

export function setSettings(patch: Partial<Settings>) {
  setApp(produce((s) => Object.assign(s.settings, patch)));
}

/** Change an action's keys; undefined goes back to its defaults. */
export function setHotkeys(id: string, keys: Chord[] | undefined) {
  setApp(produce((s) => {
    const h = (s.settings.hotkeys ??= {});
    if (keys) h[id] = keys;
    else delete h[id];
    if (!Object.keys(h).length) delete s.settings.hotkeys;
  }));
}

/** Add an agent at the end, or right after agent `after`. */
export function addAgent(agent: Agent, after?: string) {
  setApp(produce((s) => {
    const i = after ? s.agents.findIndex((a) => a.id === after) : -1;
    s.agents.splice(i < 0 ? s.agents.length : i + 1, 0, agent);
  }));
}

export function updateAgent(id: string, patch: Partial<Omit<Agent, "id">>) {
  setApp(produce((s) => {
    const a = s.agents.find((a) => a.id === id);
    if (a) Object.assign(a, patch);
  }));
}

/** Delete an agent. Its open windows keep running under their last name. */
export function removeAgent(id: string) {
  setApp(produce((s) => { s.agents = s.agents.filter((a) => a.id !== id); }));
}

/** Put back an agent removed with removeAgent (undo), at its old index. */
export function restoreAgent(agent: Agent, index: number) {
  setApp(produce((s) => { s.agents.splice(Math.min(index, s.agents.length), 0, agent); }));
}

/** Move agent `id` to just before `before` (the end when `before` is missing). */
export function moveAgent(id: string, before: string | null) {
  setApp(produce((s) => {
    const from = s.agents.findIndex((a) => a.id === id);
    if (from < 0 || id === before) return;
    const [a] = s.agents.splice(from, 1);
    const to = before ? s.agents.findIndex((x) => x.id === before) : -1;
    s.agents.splice(to < 0 ? s.agents.length : to, 0, a);
  }));
}

export const profileById = (id: string | undefined) => (id ? app.profiles.find((p) => p.id === id) : undefined);

/** The Browser Profile a project's browser windows open in: its own, its repo's, else the app's default. */
export const projectProfile = (p: Project): Profile =>
  profileById(p.profile) ?? profileById(repoOf(p).profile) ?? profileById(app.settings.profile) ?? profileById(DEFAULT_PROFILE) ?? app.profiles[0];

/** The Browser Profile a browser window uses: its own pick, else its project's. */
export const tabProfile = (p: Project, t: Tab): Profile => profileById(t.profile) ?? projectProfile(p);

/** The Browser Profile a page's webview uses: its own pick when its window has Page Profiles on, else the window's. */
export const pageProfile = (p: Project, t: Tab, pg: Page | undefined): Profile =>
  (t.profileScope === "page" && pg ? profileById(pg.profile) : undefined) ?? tabProfile(p, t);

/** Add a profile with the next unused colour; returns its id. */
export function addProfile(): string {
  const id = newId();
  setApp(produce((s) => {
    const used = s.profiles.map((p) => p.color);
    const color = PROFILE_COLORS.find((c) => !used.includes(c)) ?? PROFILE_COLORS[s.profiles.length % PROFILE_COLORS.length];
    s.profiles.push({ id, name: `Profile ${s.profiles.length + 1}`, icon: "user", color });
  }));
  return id;
}

export function updateProfile(id: string, patch: Partial<Omit<Profile, "id">>) {
  setApp(produce((s) => {
    const p = s.profiles.find((p) => p.id === id);
    if (!p) return;
    for (const [k, v] of Object.entries(patch) as [keyof typeof patch, never][]) {
      if (v === undefined) delete p[k];
      else p[k] = v;
    }
  }));
}

/** Delete a profile; projects, windows and web apps that used it go back to their default. */
export function removeProfile(id: string) {
  if (id === DEFAULT_PROFILE) return;
  setApp(produce((s) => {
    s.profiles = s.profiles.filter((p) => p.id !== id);
    if (s.settings.profile === id) delete s.settings.profile;
    for (const a of s.agents) if (a.profile === id) delete a.profile;
    for (const p of s.projects) {
      if (p.profile === id) delete p.profile;
      for (const t of p.tabs) {
        if (t.profile === id) delete t.profile;
        for (const pg of t.pages ?? []) if (pg.profile === id) delete pg.profile;
      }
    }
  }));
}

/** The app-wide default for projects that haven't picked a profile. */
export function setDefaultProfile(id: string) {
  setApp("settings", "profile", id === DEFAULT_PROFILE ? undefined : id);
}

/** A project's profile; a Worktree's is its repo's. Windows that picked the new one drop their pick. */
export function setProjectProfile(projectId: string, id: string) {
  const repo = projectById(projectId);
  if (!repo) return;
  edit(repoOf(repo).id, (p, s) => {
    p.profile = id;
    for (const q of s.projects) {
      if (q.id !== p.id && q.parent !== p.id) continue;
      if (q !== p) delete q.profile;
      for (const t of q.tabs) {
        if (t.profile === id) delete t.profile;
        // A page that picked the profile its window now uses anyway follows the window again.
        if (!t.profile) for (const pg of t.pages ?? []) if (pg.profile === id) delete pg.profile;
      }
    }
  });
}

/** A window's profile; undefined goes back to the project's. Its pages that picked it drop their pick. */
export function setTabProfile(projectId: string, tabId: string, id: string | undefined) {
  editTab(projectId, tabId, (t) => {
    if (id) t.profile = id;
    else delete t.profile;
    for (const pg of t.pages ?? []) if (pg.profile === id) delete pg.profile;
  });
}

/** One page's profile (Page Profiles); undefined goes back to the window's. */
export function setPageProfile(projectId: string, tabId: string, pageId: string, id: string | undefined) {
  editTab(projectId, tabId, (t) => {
    const pg = t.pages?.find((x) => x.id === pageId);
    if (!pg) return;
    if (id) pg.profile = id;
    else delete pg.profile;
  });
}

/** Page Profiles on or off for a window. Off, every page goes back to the window's profile. */
export function setProfileScope(projectId: string, tabId: string, perPage: boolean) {
  editTab(projectId, tabId, (t) => {
    if (perPage) return void (t.profileScope = "page");
    delete t.profileScope;
    for (const pg of t.pages ?? []) delete pg.profile;
  });
}

/** Tabs from before agents: kind was "claude", "pi" or "shell", and the command came from that. */
function migrateTab(t: any): Tab {
  const tab = { ...t, space: t.space ?? 0 };
  if (t.kind === "claude" || t.kind === "pi" || t.kind === "shell") {
    Object.assign(tab, { kind: "term", agent: t.kind, name: t.kind, cmd: t.kind === "shell" ? "" : t.kind });
  }
  // The files window (a tree) and file windows (one file, or a strip of them) became editors.
  if (t.kind === "files") tab.kind = "editor";
  if (t.kind === "file") {
    const files: string[] = t.files ?? (t.path ? [t.path] : []);
    Object.assign(tab, { kind: "editor", files, path: t.path || undefined, preview: t.preview ? t.path : undefined, tree: false });
    if (!files.length) delete tab.files;
  }
  // Browser windows had one address before they had pages.
  if (t.kind === "browser" && !t.pages) {
    Object.assign(tab, { pages: [{ id: t.id, url: t.url ?? "" }], page: t.id });
    delete tab.url;
  }
  if (tab.kind === "browser") tidyGroups(tab);
  return tab;
}

/** The Shared Workspaces, whole whatever the file has: their order lists every window on them. */
function migrateShared(raw: any, projects: Project[]): Shared {
  const tabs = projects.flatMap((p) => p.tabs.filter((t) => isShared(t.space)));
  const known: string[] = (Array.isArray(raw?.order) ? raw.order : []).filter((id: string) => tabs.some((t) => t.id === id));
  const spaces = Array.from({ length: ALL_SPACES - SPACES }, (_, k): Space => {
    const sp: Space = { ...newSpace(), ...(raw?.spaces?.[k] ?? {}) };
    const on = tabs.filter((t) => t.space === SPACES + k);
    if (!on.some((t) => t.id === sp.focus)) sp.focus = on[0]?.id;
    return sp;
  });
  const valid = (i: unknown) => Number.isInteger(i) && (i as number) >= SPACES && (i as number) < ALL_SPACES;
  return {
    spaces, order: [...known, ...tabs.map((t) => t.id).filter((id) => !known.includes(id))],
    ...(valid(raw?.at) ? { at: raw.at } : {}), ...(valid(raw?.at2) ? { at2: raw.at2 } : {}),
  };
}

/** Fill in fields added after the first release so older state.json files keep working. */
export function migrate(raw: any): Persisted {
  const projects: Project[] = (raw.projects ?? []).map((p: any, i: number) => {
    const spaces: Space[] = Array.from({ length: SPACES }, (_, k) => ({ ...newSpace(), ...(p.spaces?.[k] ?? {}) }));
    const tabs: Tab[] = (p.tabs ?? []).map(migrateTab);
    if (!p.spaces && p.activeTab) spaces[0].focus = p.activeTab;
    spaces.forEach((sp, k) => {
      if (!tabs.some((t) => t.space === k && t.id === sp.focus)) sp.focus = tabs.find((t) => t.space === k)?.id;
    });
    return {
      id: p.id, name: p.name, host: p.host || "local", path: p.path, tabs,
      ws: p.ws ?? 0, ...(Number.isInteger(p.ws2) && p.ws2 >= 0 && p.ws2 < SPACES ? { ws2: p.ws2 } : {}), spaces,
      accent: p.accent ?? ACCENTS[i % ACCENTS.length], bg: p.bg ?? "none", dim: p.dim ?? 0,
      ...(p.bgFile ? { bgFile: p.bgFile } : {}),
      ...(p.bgPlay ? { bgPlay: p.bgPlay } : {}),
      ...(p.fx ? { fx: p.fx } : {}),
      ...(p.clear ? { clear: p.clear } : {}),
      favs: p.favs ?? [], diffMode: p.diffMode, icon: p.icon, notify: p.notify, profile: p.profile,
      ...(p.parent ? { parent: p.parent, branch: p.branch, issue: p.issue, ...(p.title ? { title: p.title } : {}), ...(p.copy ? { copy: p.copy } : {}), ...(p.sandbox ? { sandbox: p.sandbox } : {}) } : {}),
      ...(p.setup ? { setup: p.setup } : {}),
      ...(p.branchPrefix ? { branchPrefix: p.branchPrefix } : {}),
      ...(p.copyIgnored ? { copyIgnored: p.copyIgnored } : {}),
      ...(p.sample ? { sample: true } : {}),
      ...(p.links?.length ? { links: p.links } : {}),
      ...(p.mdExport ? { mdExport: p.mdExport } : {}),
      ...(typeof p.calc === "string" ? { calc: p.calc } : {}),
    };
  });
  // One saved by a tri-code with more workspaces than this one: to the first, rather than out of sight.
  for (const p of projects) for (const t of p.tabs) if (!(t.space >= 0 && t.space < ALL_SPACES)) t.space = 0;
  const resumes = new Set<string>();
  for (const p of projects) dropDuplicateResumes(p.tabs, resumes);
  // A Worktree whose repo project is gone stands on its own.
  for (const p of projects) if (p.parent && !projects.some((q) => q.id === p.parent)) delete p.parent;
  // Before environments existed, hosts only came from projects.
  const environments: string[] = raw.environments ?? ["local"];
  for (const p of projects) if (!environments.includes(p.host)) environments.push(p.host);
  return {
    environments, envStyles: raw.envStyles ?? {}, envSsh: raw.envSsh ?? {}, envLocks: raw.envLocks ?? {}, projects, recent: raw.recent ?? [],
    shared: migrateShared(raw.shared, projects),
    pinned: (raw.pinned ?? []).filter((id: string) => projects.some((p) => p.id === id)),
    activeProject: raw.activeProject, ...(raw.second ? { second: true as const } : {}), agents: raw.agents ?? defaultAgents(),
    // A state.json without commands starts with the defaults, which have their keys.
    ...(raw.agentKeys || !raw.agents ? { agentKeys: true as const } : {}),
    // Browser data from before profiles stays in the default profile.
    profiles: raw.profiles?.some((p: Profile) => p.id === DEFAULT_PROFILE) ? raw.profiles : [...defaultProfiles(), ...(raw.profiles ?? [])],
    gap: raw.gap ?? 12, sidebarCollapsed: raw.sidebarCollapsed ?? false,
    notify: { ...defaultNotify(), ...raw.notify },
    // Anyone with a state file from before the tour already knows their way around.
    toured: raw.toured ?? true,
    // Nor does anyone who set tri-code up before the Welcome window existed.
    welcomed: raw.welcomed ?? true,
    // `fileOpen` chose how a file window opened the next file; the editor's preview tab replaced it.
    settings: (({ fileOpen: _, ...rest }) => ({ ...defaultSettings(), ...rest }))(raw.settings ?? {}),
    ...(Array.isArray(raw.feeds) ? { feeds: raw.feeds } : {}),
    ...(Array.isArray(raw.newsTopics) ? { newsTopics: raw.newsTopics.filter((t: unknown) => typeof t === "string" && t.trim()) } : {}),
  };
}

export async function loadState() {
  const json = await invoke<string | null>("state_load");
  if (json) setApp(migrate(JSON.parse(json)));
}

export function setAgentKeys() {
  setApp("agentKeys", true);
}

export function setToured() {
  setApp("toured", true);
}

export function setWelcomed() {
  setApp("welcomed", true);
}

/** Debounced save on any change. Call inside a component, after loadState. */
export function persistChanges(ready: () => boolean) {
  let timer: number | undefined;
  createEffect(on(() => ready() && JSON.stringify(app), (json) => {
    if (!json) return;
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      invoke("state_save", { json }).catch((e) => console.error("state_save failed:", e));
    }, 300);
  }, { defer: true }));
}
