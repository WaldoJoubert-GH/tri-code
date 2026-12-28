# Agent windows: the tri-code MCP server

tri-code's own MCP server lets an agent in a tri-code terminal open, read, type into, wait on and close
the terminal windows of its own project or worktree. It is part of the app (`src-tauri/src/agents/mcp.rs`)
and needs nothing else installed.

## Set up

**Claude** needs none: a `claude` that tri-code starts is connected as it starts (`--mcp-config`), unless
Settings › Agents › Connect Claude automatically is off.

**pi**, and a `claude` typed in a shell, need the server in their own config. tri-code offers it for pi
when a project opens; Settings › Agents installs, updates or removes it for either. By hand, with the
path from Settings' install (on Windows `%LOCALAPPDATA%\dev.tricode.app\agent\tri-code-agent.exe`,
elsewhere tri-code's own executable):

```sh
claude mcp add --scope user tri-code -- "<path>" --mcp
pi mcp add tri-code --exposure direct -- "<path>" --mcp
```

`--mcp` passes messages between the agent and the running app, whose port can change. Outside a tri-code
terminal it is a server with no tools. An old set-up that ran the Node script is moved over when the
installed app starts.

The agent gets the terminal-window tools as `mcp__tri-code__open_window`, `list_windows`, `status`,
`read`, `send`, `wait_for`, `close_window`, `create_worktree` (in a git repo) and `workflow_return`, and
the app tools listed under [Tools that work the app](#tools-that-work-the-app). `--exposure direct`
shows them to pi directly, not behind its code mode. They only work from a terminal that tri-code
started: it carries its own token, which names its project. As it connects, the agent is told its
project and the Commands it may open; it reads that once, so later changes show in `open_window`'s errors.
## What an agent can do

- **Open** only the project's Commands with **Agent** switched on in the Commands window (the
  `agent` / `off` toggle on each row). Web apps and raw shell commands are never opened for an agent.
- **See and drive** only the windows of its own project or worktree. Other projects, and other
  worktrees of the same repo, are invisible to it.
- **Close** only windows an agent opened. Your own windows stay yours.
- **Make a Worktree and follow it** with `create_worktree`, in a git repo. tri-code makes the
  checkout, runs the repo's saved setup script in its own window and moves the agent's window to the
  new Worktree with its program still running. If the branch already has a Worktree, the window moves
  to that one. Claude then switches its working directory with `EnterWorktree` and the returned path.
  pi can't change folder while it runs, so when its turn ends tri-code restarts it in the Worktree on
  a fork of its conversation (`pi --fork`). That needs a plain `pi` Command from tri-code: a `pi`
  typed in a shell stays in its folder and is told to use full paths. A folder that isn't a repo is
  refused: make its copy with New worktree.
- **Hand back a Workflow result** with `workflow_return`, when a Workflow's Agent Node gave it a task:
  `{"status": "done", ...}` with the fields the task asked for, or `"blocked"` with `notes`. The run
  waiting on that window takes it; an agent without the tool can end its turn with the same JSON in a
  ```json block instead.

## Tools that work the app

The rest of the tools do what a person does in tri-code, in the agent's own project. The app's webview
runs them (`src/app/agenttools/agenttools.ts`) and pushes their specs to the server, which hands each
call back to it.

| Tool | What it does |
| --- | --- |
| `list_commands`, `run_command` | List and run anything the Command Palette (`Alt+X`) offers now: new windows and panels, layout, workspaces, themes, signals, settings. A Command with choices takes `choice`. |
| `list_all_windows` | Every window of the project (editors, browsers, panels, terminals) with its id. |
| `notify` | A line in the status line. |
| `open_file` | Show a file, at a line, in the project's Editor Window. |
| `open_url`, `browser_reload` | Open a page in a browser window (one is opened if there is none), or reload one. The window takes focus only if you are in its workspace. |
| `browser_screenshot` | A picture of a browser page, as an image. The window is brought forward if you are in its workspace; if that workspace isn't showing, the call is refused. |
| `browser_console` | A page's console errors since it loaded (Windows). |
| `list_issues`, `read_issue` | The project's Issues as the Issues window shows them, and one with its comments. |
| `create_issue`, `edit_issue`, `set_issue_state`, `comment_issue`, `toggle_timer` | Change Issues through the Sources' own accounts, as the panel does. |

## Switching tools off

Settings › Agent tools has a switch per tool, the terminal-window ones included; only `workflow_return`
is always on. A tool that is off leaves the list and its calls are refused, also on the `/v1` routes.
An agent reads the list once, as it connects, so one already running keeps the tool in its list until
it restarts. The switches changed from their default are kept in `settings.agentTools`.

**Risky commands**, off by default, is the switch for the palette Commands `run_command` otherwise
refuses: removing a worktree, restarting to update, importing a configuration, and closing the focused
window (an agent closes its own windows with `close_window`).

The endpoint listens on `127.0.0.1` only, on port 7521, or the first free one of 7531 to 7539 when another tri-code has it. Remote (ssh) projects are not covered yet: their
agents can't reach a loopback endpoint on this machine.
