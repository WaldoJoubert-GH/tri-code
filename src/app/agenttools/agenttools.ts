// Agent tools: what an agent in a tri-code terminal can do in the app itself, as the user would, through
// tri-code's MCP server (agents/mcp.rs). The server serves the terminal-window tools on its own; these
// it gets from here, as MCP tool specs, and hands each call back as an `agent-ui` event that runs in the
// caller's project. Every tool can be switched off in Settings › Agent tools (ToolSettings.tsx): the
// switches go to Rust, which leaves an off tool out of the list and refuses its calls, and are checked
// again here before a tool runs.

import { createEffect } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { type Project, type Tab, activePage, app, focusTab, projectById, screenOf, shownOn, space, spaceLabel, tabName, userIsIn, wsOf } from "../../shared/state/state";
import { flash } from "../../shared/ui/ui";
import { commands, windowTitle } from "../commands";
import { openFile } from "../../modules/editor";
import { addressToUrl, browserReload, consoleErrors, navigateBrowser, openUrlInProject, openUrlOnSpace, pagePicture } from "../../modules/browser";
import {
  SOURCE_NAMES, type Source, type TrackedIssue, type UnifiedIssue, commentsOf, createIssue, devOf, draftOf, ensureComments, issueKey, issueLabels,
  labelsFor, loadDev, postComment, runningEntry, setIssueState, shownIssues, slugOf, sourcesOf, stateOf, statesFor, syncNow, toggleTimer, updateIssue,
} from "../../modules/issues";
import { RISKY, RISKY_COMMANDS, absolutePath, byName, findBySlug, isAmbiguous, offOf, toolOn } from "./pure";

/** What a tool hands back: text, and a PNG in base64 for a picture. */
export type ToolResult = { text: string; image?: string };

/** Where a call comes from: the caller's project and its own window. */
type Call = { p: Project; tab: string; args: Record<string, unknown> };

export type ToolGroup = "Terminal windows" | "Worktrees" | "Commands" | "Windows" | "Editor" | "Browser" | "Issues";

export type AgentTool = {
  name: string;
  group: ToolGroup;
  /** What Settings calls it. */
  title: string;
  /** What the agent reads. */
  description: string;
  inputSchema: Record<string, unknown>;
  run: (c: Call) => Promise<ToolResult | string>;
};

/** The server's own tools, by group, for Settings to list beside these (their descriptions come from Rust). */
export const BUILTIN_GROUPS: Record<string, ToolGroup> = {
  open_window: "Terminal windows", list_windows: "Terminal windows", status: "Terminal windows", read: "Terminal windows",
  send: "Terminal windows", wait_for: "Terminal windows", close_window: "Terminal windows", create_worktree: "Worktrees",
};

export const BUILTIN_TITLES: Record<string, string> = {
  open_window: "Open a Command's window", list_windows: "List terminal windows", status: "A window's status", read: "Read a window's output",
  send: "Type into a window", wait_for: "Wait for output", close_window: "Close its own windows", create_worktree: "Make a worktree and move to it",
};

class Refused extends Error {}
const refuse = (msg: string): never => { throw new Refused(msg); };

const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.floor(v) : undefined);

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required });
const text = (description: string) => ({ type: "string", description });
const WINDOW = text("A window id, from list_all_windows. Leave it out for the browser window used last.");
const ISSUE = text("The issue as list_issues shows it: TRI-12, #7, lo-3, or a bare number when only one issue has it.");

// ── windows ─────────────────────────────────────────────────────────

function where(p: Project, t: Tab): string {
  const bits = [screenOf(p, t.space) ? "" : `workspace ${spaceLabel(p, t.space)}`, t.min ? "minimised" : "", space(p, t.space).focus === t.id && screenOf(p, t.space) ? "focused" : ""];
  const detail = t.kind === "editor" ? t.path : t.kind === "browser" ? activePage(t)?.url : undefined;
  return [...bits, detail].filter(Boolean).join(" · ");
}

/** The browser window a call means: the one it names, else the focused one, else the last on this workspace, else any. */
function browserOf(p: Project, id: string): Tab {
  const browsers = p.tabs.filter((t) => t.kind === "browser");
  if (id) return browsers.find((t) => t.id === id) ?? refuse(`no browser window ${id} in this project: list_all_windows lists them`);
  const focused = browsers.find((t) => t.id === space(p).focus && t.space === wsOf(p));
  return focused ?? browsers.filter((t) => t.space === wsOf(p) && !t.min).pop() ?? browsers.pop() ?? refuse("this project has no browser window: open_url opens one");
}

/** What open_url adds when it left the user where they are: a page first loads when its window is seen. */
const IN_BACKGROUND = "in the background, as the user is in another workspace: a page that hasn't been shown yet loads when they go there";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── issues ──────────────────────────────────────────────────────────

async function issuesOf(p: Project) {
  if (!devOf(p.id)) await loadDev(p);
  const d = devOf(p.id);
  if (!d || !sourcesOf(d.config).length) refuse("this project has no Issues set up: the user picks its Sources in the Issues window's ⚙");
  return d!;
}

function issueOf(p: Project, want: string): UnifiedIssue {
  const d = devOf(p.id);
  const all = (d?.issues ?? []).filter((i) => i.source === "sentry" || sourcesOf(d?.config).includes(i.source));
  const r = findBySlug(all, (i) => slugOf(d, i), want);
  if (isAmbiguous(r)) refuse(`"${want}" could be ${r.ambiguous.join(" or ")}: name one`);
  return (r as UnifiedIssue | undefined) ?? refuse(`no issue ${want} in this project: list_issues lists them`);
}

const tracked = (i: UnifiedIssue): TrackedIssue => (i.source === "sentry" ? refuse("a Sentry issue can't be changed from tri-code") : i);

function stateName(p: Project, i: UnifiedIssue): string {
  if (i.source === "sentry") return `sentry ${i.level ?? ""}`.trim();
  return stateOf(devOf(p.id), i)?.name ?? "?";
}

/** The same issue as it is now, after an action changed the store. */
const now = (p: Project, i: UnifiedIssue) => devOf(p.id)?.issues.find((x) => issueKey(x) === issueKey(i));

// ── the tools ───────────────────────────────────────────────────────

export const TOOLS: AgentTool[] = [
  {
    name: "list_commands", group: "Commands", title: "List Command Palette commands",
    description: "List what tri-code's Command Palette (Alt+X) can run in this project right now: new windows (shells, agents, editor, git, issues, browser, database, docker and other panels), window layout and workspaces, themes, signals, settings and more. Each line starts with the id run_command takes.",
    inputSchema: obj({ query: text("Only commands whose title or group contains this, any case.") }),
    run: async ({ p, args }) => {
      const q = str(args.query).trim().toLowerCase();
      const risky = toolOn(app.settings.agentTools, RISKY);
      const lines = commands(p, true)
        .filter((c) => !q || `${c.title} ${c.group} ${c.hint ?? ""}`.toLowerCase().includes(q))
        .map((c) => {
          const extra = [c.hint, c.choices ? `choices: ${c.choices().map((x) => x.id).join(", ")}` : "", RISKY_COMMANDS.has(c.id) && !risky ? "off for agents" : ""];
          return `${c.id} · ${c.title} (${c.group})${extra.filter(Boolean).map((x) => ` · ${x}`).join("")}`;
        });
      return lines.length ? lines.join("\n") : "no commands match";
    },
  },
  {
    name: "run_command", group: "Commands", title: "Run a Command Palette command",
    description: "Run one of the Command Palette's commands in this project, as the user picking it would. Takes its id from list_commands (or its exact title). A command with choices, such as a theme picker, needs choice too.",
    inputSchema: obj({ id: text("The command's id from list_commands, or its exact title."), choice: text("For a command with choices: the choice's id or title.") }, ["id"]),
    run: async ({ p, args }) => {
      const want = str(args.id).trim();
      const all = commands(p, true);
      const c = all.find((x) => x.id === want) ?? all.find((x) => x.title.toLowerCase() === want.toLowerCase())
        ?? refuse(`no command "${want}" here now: list_commands lists what applies`);
      if (RISKY_COMMANDS.has(c.id) && !toolOn(app.settings.agentTools, RISKY)) {
        refuse(`"${c.title}" is a risky command, which the user hasn't allowed for agents (Settings › Agent tools › Risky commands)`);
      }
      if (c.choices) {
        const list = c.choices();
        const pick = str(args.choice).trim().toLowerCase();
        if (!pick) refuse(`"${c.title}" needs a choice: ${list.map((x) => x.id).join(", ")}`);
        const ch = list.find((x) => x.id.toLowerCase() === pick || x.title.toLowerCase() === pick)
          ?? refuse(`"${c.title}" has no choice "${args.choice}": ${list.map((x) => x.id).join(", ")}`);
        ch.run();
        c.leave?.();
        return `ran ${c.title}: ${ch.title}`;
      }
      flash(`an agent ran ${c.title}`);
      c.run();
      return `ran ${c.title}`;
    },
  },
  {
    name: "list_all_windows", group: "Windows", title: "List every window",
    description: "List every window of this project, not only terminals: editors, browsers, issues, git and the other panels, with their kind, workspace and what they show. Their ids work with the browser tools, and with run_command's tab:<id> to bring one forward.",
    inputSchema: obj({}),
    run: async ({ p, tab }) => {
      const lines = p.tabs.map((t) => [t.id, t.kind, windowTitle(t), t.id === tab ? "this window" : "", where(p, t)].filter(Boolean).join(" · "));
      return lines.join("\n") || "no windows";
    },
  },
  {
    name: "notify", group: "Windows", title: "Show the user a message",
    description: "Show the user a short message in tri-code's status line, such as that a long job has finished. For a question that needs an answer, ask in your own window instead.",
    inputSchema: obj({ message: text("One short line.") }, ["message"]),
    run: async ({ p, tab, args }) => {
      const msg = str(args.message).trim() || refuse("message is empty");
      const t = p.tabs.find((x) => x.id === tab);
      flash(`${t ? tabName(t) : "an agent"}: ${msg.slice(0, 200)}`);
      return "shown";
    },
  },
  {
    name: "open_file", group: "Editor", title: "Open a file in the editor",
    description: "Show a file to the user in this project's Editor window, at a line if given. Relative paths are from the project folder. It doesn't change the file: edit files as you normally do.",
    inputSchema: obj({ path: text("The file, relative to the project folder or absolute."), line: { type: "number", description: "A line to show, from 1." } }, ["path"]),
    run: async ({ p, args }) => {
      const path = str(args.path).trim() || refuse("path is empty");
      const file = absolutePath(p.path, path);
      const line = num(args.line);
      openFile(p, file, line ? { at: { line } } : {});
      return `opened ${file}${line ? ` at line ${line}` : ""}`;
    },
  },
  {
    name: "open_url", group: "Browser", title: "Open a page in a browser window",
    description: "Open a URL in one of this project's browser windows, such as the dev server's page; with window, in that browser window. A browser window is opened if the project has none. Words that aren't an address are searched for. The window takes focus only if the user is in its workspace.",
    inputSchema: obj({ url: text("The address, such as http://localhost:5173."), window: text("A browser window id from list_all_windows.") }, ["url"]),
    run: async ({ p, args }) => {
      const url = addressToUrl(str(args.url)) || refuse("url is empty");
      const id = str(args.window);
      if (id) {
        const t = browserOf(p, id);
        const page = activePage(t) ?? refuse("that browser window has no page");
        navigateBrowser(page.id, url);
        if (!userIsIn(p, t)) return `opened ${url} in window ${t.id} ${IN_BACKGROUND}`;
        focusTab(p.id, t.id);
      } else if (app.activeProject === p.id) {
        // It opens on the workspace the user is in.
        openUrlInProject(p.id, url);
      } else {
        const made = openUrlOnSpace(p.id, url, wsOf(p)) ?? refuse("this project is closed");
        return `opened ${url} in window ${made.tab} ${IN_BACKGROUND}`;
      }
      return `opened ${url}`;
    },
  },
  {
    name: "browser_screenshot", group: "Browser", title: "Picture a browser page",
    description: "Take a picture of a browser window's page, as the user sees it, to check a change. The page has to be on screen: its window is brought forward if the user is in its workspace, and the call is refused if that workspace isn't showing.",
    inputSchema: obj({ window: WINDOW }),
    run: async ({ p, args }) => {
      const t = browserOf(p, str(args.window));
      const page = activePage(t) ?? refuse("that browser window has no page");
      let shot = await pagePicture(page.id);
      if (!shot) {
        // Only a page on screen can be pictured, and the user isn't taken to another workspace for it.
        if (userIsIn(p, t)) focusTab(p.id, t.id);
        else if (!shownOn(p, t)) refuse(`window ${t.id} is in workspace ${spaceLabel(p, t.space)} of ${p.name}, which the user isn't in, and only a page on screen can be pictured: ask them to go there, or try again later`);
        await sleep(600);
        shot = await pagePicture(page.id);
      }
      if (!shot) refuse("tri-code couldn't picture that page: it needs a native browser window on screen (not on Linux yet)");
      return { text: `${page.url || "a blank page"} in window ${t.id}`, image: shot!.replace(/^data:image\/png;base64,/, "") };
    },
  },
  {
    name: "browser_console", group: "Browser", title: "Read a page's console errors",
    description: "Read the console errors a browser window's page has logged since it last loaded, oldest first (Windows only).",
    inputSchema: obj({ window: WINDOW }),
    run: async ({ p, args }) => {
      const t = browserOf(p, str(args.window));
      const page = activePage(t) ?? refuse("that browser window has no page");
      const errors = consoleErrors[page.id] ?? [];
      return errors.length ? errors.join("\n") : `no console errors on ${page.url || "the page"} since it loaded`;
    },
  },
  {
    name: "browser_reload", group: "Browser", title: "Reload a browser page",
    description: "Reload a browser window's page.",
    inputSchema: obj({ window: WINDOW }),
    run: async ({ p, args }) => {
      const t = browserOf(p, str(args.window));
      const page = activePage(t) ?? refuse("that browser window has no page");
      browserReload(page.id);
      return `reloaded ${page.url}`;
    },
  },
  {
    name: "list_issues", group: "Issues", title: "List issues",
    description: "List this project's issues from its Sources (Plane, GitHub, Local) and Sentry, as the Issues window does: slug, state and title.",
    inputSchema: obj({
      query: text("Only issues whose title or slug matches this."),
      status: { type: "string", enum: ["open", "all"], description: "open (default) or all." },
      limit: { type: "number", description: "At most this many (default 50)." },
      sync: { type: "boolean", description: "Fetch from Plane and GitHub first, as the panel's sync does." },
    }),
    run: async ({ p, args }) => {
      let d = await issuesOf(p);
      if (args.sync === true) { await syncNow(p); d = devOf(p.id)!; }
      const shown = shownIssues(d, { src: "all", status: str(args.status) === "all" ? "all" : "open", sort: "newest", q: str(args.query) });
      const several = sourcesOf(d.config).length > 1;
      const lines = shown.slice(0, num(args.limit) ?? 50).map((i) => `${slugOf(d, i)} · [${stateName(p, i)}] · ${i.title}${several ? ` (${SOURCE_NAMES[i.source]})` : ""}`);
      return lines.length ? `${lines.join("\n")}${shown.length > lines.length ? `\n…and ${shown.length - lines.length} more` : ""}` : "no issues match";
    },
  },
  {
    name: "read_issue", group: "Issues", title: "Read an issue",
    description: "Read one issue: its state, labels, link, description and comments.",
    inputSchema: obj({ issue: ISSUE }, ["issue"]),
    run: async ({ p, args }) => {
      const d = await issuesOf(p);
      const i = issueOf(p, str(args.issue));
      const out = [`${slugOf(d, i)} · ${i.title}`, `${SOURCE_NAMES[i.source]} · ${stateName(p, i)}${i.link ? ` · ${i.link}` : ""}`];
      if (i.source !== "sentry" && i.source !== "local") {
        const names = issueLabels(d, i).map((l) => labelsFor(d, i.source as Source).find((x) => x.id === l)?.name ?? l);
        if (names.length) out.push(`labels: ${names.join(", ")}`);
      }
      if ("description" in i && i.description) out.push("", i.description);
      if (i.source === "plane" || i.source === "github") {
        await ensureComments(p, i);
        for (const c of commentsOf(p.id, issueKey(i)) ?? []) out.push("", `${c.author}, ${c.created_at}:`, c.text);
      }
      return out.join("\n");
    },
  },
  {
    name: "create_issue", group: "Issues", title: "Create an issue",
    description: "Create an issue in one of this project's Sources, as the Issues window's New Issue does. Returns its slug.",
    inputSchema: obj({
      title: text("The title."),
      description: text("The description, as plain text."),
      source: { type: "string", enum: ["plane", "github", "local"], description: "Which Source; the project's first one if left out." },
      labels: { type: "array", items: { type: "string" }, description: "Label names (not for Local issues)." },
    }, ["title"]),
    run: async ({ p, args }) => {
      const d = await issuesOf(p);
      const on = sourcesOf(d.config);
      const source = (str(args.source) || on[0]) as Source;
      if (!on.includes(source)) refuse(`${source} isn't one of this project's Sources: ${on.join(", ")}`);
      const title = str(args.title).trim() || refuse("title is empty");
      const all = labelsFor(d, source);
      const labels = (Array.isArray(args.labels) ? args.labels : []).map((l) => byName(all, str(l))?.id ?? refuse(`no label "${l}" in ${SOURCE_NAMES[source]}: ${all.map((x) => x.name).join(", ") || "it has none"}`));
      const made = await createIssue(p, { title, description: str(args.description), labels, assignees: [] }, source);
      if (!made) refuse("creating it failed: tri-code's status line says why");
      return `created ${slugOf(devOf(p.id), made!)}`;
    },
  },
  {
    name: "edit_issue", group: "Issues", title: "Edit an issue's title or description",
    description: "Change an issue's title or description.",
    inputSchema: obj({ issue: ISSUE, title: text("The new title."), description: text("The new description, as plain text.") }, ["issue"]),
    run: async ({ p, args }) => {
      const d = await issuesOf(p);
      const i = tracked(issueOf(p, str(args.issue)));
      const draft = draftOf(d, i);
      if (typeof args.title === "string") draft.title = args.title.trim() || refuse("title is empty");
      if (typeof args.description === "string") draft.description = args.description;
      if (!(await updateIssue(p, i, draft))) refuse("the edit failed: tri-code's status line says why");
      return `updated ${slugOf(d, i)}`;
    },
  },
  {
    name: "set_issue_state", group: "Issues", title: "Change an issue's state",
    description: "Move an issue to another State, such as In Progress or Done, as the Issues window's State Dropdown does.",
    inputSchema: obj({ issue: ISSUE, state: text("The State's name.") }, ["issue", "state"]),
    run: async ({ p, args }) => {
      const d = await issuesOf(p);
      const i = tracked(issueOf(p, str(args.issue)));
      const states = statesFor(d, i.source);
      const to = byName(states, str(args.state)) ?? refuse(`no State "${args.state}": ${states.map((s) => s.name).join(", ")}`);
      await setIssueState(p, i, to.id);
      const after = now(p, i);
      if (after?.source !== "sentry" && stateOf(devOf(p.id), after as TrackedIssue)?.id !== to.id) refuse("the change failed: tri-code's status line says why");
      return `${slugOf(d, i)} → ${to.name}`;
    },
  },
  {
    name: "comment_issue", group: "Issues", title: "Comment on an issue",
    description: "Post a comment on a Plane or GitHub issue, as the user.",
    inputSchema: obj({ issue: ISSUE, text: text("The comment, as plain text.") }, ["issue", "text"]),
    run: async ({ p, args }) => {
      const d = await issuesOf(p);
      const i = issueOf(p, str(args.issue));
      if (i.source !== "plane" && i.source !== "github") refuse(`${SOURCE_NAMES[i.source]} issues have no comments`);
      const body = str(args.text).trim() || refuse("text is empty");
      await ensureComments(p, i);
      const before = commentsOf(p.id, issueKey(i))?.length ?? 0;
      await postComment(p, i as Extract<TrackedIssue, { source: "plane" | "github" }>, body, []);
      if ((commentsOf(p.id, issueKey(i))?.length ?? 0) <= before) refuse("the comment failed: tri-code's status line says why");
      return `commented on ${slugOf(d, i)}`;
    },
  },
  {
    name: "toggle_timer", group: "Issues", title: "Start or stop an issue's timer",
    description: "Start the time tracker on an issue, or stop it if it is the one running. Only one runs at a time.",
    inputSchema: obj({ issue: ISSUE }, ["issue"]),
    run: async ({ p, args }) => {
      const d = await issuesOf(p);
      const i = tracked(issueOf(p, str(args.issue)));
      await toggleTimer(p, i);
      return runningEntry(p.id)?.issue_id === issueKey(i) ? `timer running on ${slugOf(d, i)}` : `timer stopped on ${slugOf(d, i)}`;
    },
  },
];

/** Every switch Settings shows: the server's tools, these, and Risky Commands. */
export const allSwitches = () => [...Object.keys(BUILTIN_GROUPS), ...TOOLS.map((t) => t.name), RISKY];

async function runTool(project: string, tab: string, tool: string, args: Record<string, unknown>): Promise<ToolResult> {
  const p = projectById(project) ?? refuse("this window's project has closed");
  const t = TOOLS.find((x) => x.name === tool) ?? refuse(`tri-code has no tool ${tool}`);
  if (!toolOn(app.settings.agentTools, tool)) refuse(`the user has switched off ${tool} for agents (Settings › Agent tools)`);
  const r = await t.run({ p, tab, args: args ?? {} });
  return typeof r === "string" ? { text: r } : r;
}

/** Mount once, after the state has loaded (App): keeps Rust's tool list and switches current, and runs its calls. */
export function startAgentTools() {
  const specs = TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
  createEffect(() => {
    const off = offOf(app.settings.agentTools, allSwitches());
    void invoke("agent_tools", { tools: specs, off }).catch((e) => console.warn("agent_tools failed:", e));
  });
  void listen<{ req: string; project: string; tab: string; tool: string; args: Record<string, unknown> }>("agent-ui", ({ payload: { req, project, tab, tool, args } }) => {
    runTool(project, tab, tool, args).then(
      (result) => invoke("agent_ui_done", { req, result }),
      (e) => {
        if (!(e instanceof Refused)) console.warn(`agent tool ${tool} failed:`, e);
        return invoke("agent_open_failed", { req, error: e instanceof Error ? e.message : String(e) });
      },
    ).catch((e) => console.warn("agent tool answer failed:", e));
  });
}
