<img src="assets/icon.svg" width="64" height="64" alt="">

# tri-code

tri-code is a minimal agent development environment. The left sidebar lists projects grouped by host (`local` or an ssh destination). Each project has terminal tabs that run an agent: `claude` (Claude Code), `pi`, a plain shell, or any terminal app you add. Local tabs run in a local PTY. Remote tabs run the system `ssh` client and attach to a persistent session on the remote host, so agents survive network drops and app restarts. The app is built with Tauri v2 (Rust), SolidJS, and xterm.js. Projects and tabs are saved to `state.json` in the Tauri app config directory.

> [!WARNING]
> **tri-code is in alpha.** Expect bugs and rough edges, and expect things to change between releases. Day-to-day development and testing happen on Windows; macOS and Linux are not actively tested yet, so feedback from those platforms is especially valuable. If something breaks or feels wrong, please [open an issue](https://github.com/WaldoJoubert-GH/tri-code/issues).

![claude at work in a pinned worktree, beside the git window with a split diff and a shell running bun test](docs/screenshots/hero.png)

▶ [Watch the 40-second demo](docs/screenshots/demo.mp4)

## Screenshots

**Agents side by side.** claude, pi, the issues panel and a shell tiled in the grid layout. Terminals run in their own host process, so closing or updating tri-code doesn't stop your agents. The sidebar groups projects by environment, local or ssh, with each repo's worktrees beneath it and pinned ones on top; badges show which agents are working, waiting for you or done.

![Grid layout with claude, pi waiting for an answer, GitHub and local issues, and a shell running tests](docs/screenshots/grid.png)

**Git window.** Stage files, read the diff unified or split, browse recent commits, and draft the commit message with ✦ from the diff, the In Progress issue and the commit style. Pull with rebase, merge or fast-forward only, and push to any remote and branch.

![Git window with staged and unstaged changes, a split diff and a drafted commit message for issue #97](docs/screenshots/git.png)

**Editor.** The project's file tree (with any Linked Folders as extra roots), a tab per file and a CodeMirror editor: syntax colours for the common languages, search, multi-cursor, folding. Markdown, HTML and SVG also show rendered. One click opens a preview tab that the next click replaces; double-click or edit to keep it, `Ctrl`+click for a second editor beside. Saving won't overwrite a file an agent changed since you opened it without asking. A changed file gets a **Diff** view beside Source (`Alt+D` switches): `HEAD → buffer` (unsaved edits included, a staged rename against its old name), unified or side by side, and a double-click there goes back to source at that line. In Source, thin bars beside the line numbers mark added, changed and deleted lines. Markdown exports to PDF, and CSV, TSV and workbooks open as tables.

![Editor with the file tree, git marks and change bars beside a TypeScript file](docs/screenshots/files.png)

**Database window.** Browse and edit a project's Postgres, MySQL / MariaDB, SQLite and MongoDB databases: filter with a WHERE, sort, page, edit rows in place, run queries and read the structure. Pending edits apply in one transaction, each checking the row it expects. Saved Queries are kept per Connection above the tables: a click runs one.

![Database window running the saved query "Revenue by customer" on a SQLite billing database](docs/screenshots/database.png)

**Workflows window.** `Alt+R` runs a project's Workflows: graphs of Shell, Agent, You and Worktree Nodes joined by next and on-fail arrows. A Run starts by hand or from an issue, a Node's results fill in the text of later ones, and a You Node waits for you.

![Workflows window with the issue-to-merge graph and the build node's inspector open](docs/screenshots/workflows.png)

**Calculator.** `Alt+=` opens the project's Tape: each line is worked out against the lines above it, with the answer beside it. Variables, `ans`, `sum`, units like `in hex`, and a click on an answer copies it. The Tape is kept with the project.

![Calculator window with a Tape of variables, sums and a hex conversion, beside a finished claude](docs/screenshots/calc.png)

**News window.** RSS, Atom and JSON feeds grouped by topic, kept for reading offline, with articles opening in the project's browser.

![News window listing developer blog headlines beside pi asking to run a test](docs/screenshots/news.png)

**WhatsApp window.** `Alt+Shift+C` opens your own chats beside your work, linked to your phone like WhatsApp Web. Reply, react, mention people, edit, delete, star and pin messages, send files, voice notes, polls and events, see who is typing, type a message into an agent's prompt or turn it into an issue. Link more than one account, each with its own icon and colour, in one list. An account can hide its messages: you see who wrote, and the text shows after your PIN. It uses an unofficial client, and WhatsApp may suspend a number that uses one, so try it with a spare number first.

**Monitor window.** `Alt+M` shows what the project's host is doing: CPU, memory, network and disks over a live process list, sortable, as a tree or narrowed to the project's own processes. Over ssh it reads the remote host.

**Docker window.** See what's running on the project's host, locally or over ssh: containers, their health and their ports, with compose logs for a stack and logs for each container. Start and stop a container or a whole stack; running ones list first. A port opens in a browser window, through an ssh tunnel on a remote host (`Alt+Y`).

**Also in the box.** A Welcome window sets up the theme, hotkeys, Commands and Environments on first launch. tri-code finds what closed windows left behind (sessions, dev servers, stale worktrees) so you can end them. The sidebar shows what's playing with media controls. Remote Control mirrors the desktop on your phone. Preview: Sandboxed Worktrees run a worktree's agents in a Docker Sandbox.

**Commands window.** Everything the `+` menu offers: agents, scripts, terminal apps and web apps, each with an icon, a hotkey, its own sounds and a scope. The Agent toggle lets claude and pi open it as a window themselves.

![The Commands window listing agents, scripts and a web app](docs/screenshots/commands.png)

**Command Palette.** `Alt+X` finds commands and files together, commands first, with their hotkeys beside them.

![Command Palette matching commands and files for "work"](docs/screenshots/palette.png)

**Settings and themes.** One search across every page (`/` or `Ctrl+F`), with what it finds changeable right there. Pick a named theme, light or dark, or have tri-code follow the system.

![Settings open on Appearance, with theme cards for tri-code Dark, tri-code Light, Paper and more](docs/screenshots/settings.png)

![The same worktree in the light Paper theme](docs/screenshots/themes.png)

**Open project.** Pick an environment, then type to filter folders. Git repositories and `.code-workspace` files are marked. New folder and Clone tabs make or clone a repo, locally or over ssh. In a terminal, `tri .` opens the current folder as a project and `tri file:line` opens a file.

![The Open project dialog](docs/screenshots/open.png)

## Windows development setup

1. Install Microsoft C++ Build Tools with the "Desktop development with C++" workload.
2. Install Rust via rustup, using the default MSVC toolchain (https://rustup.rs).
3. Install bun:

   ```
   powershell -c "irm bun.sh/install.ps1 | iex"
   ```

4. WebView2 is preinstalled on Windows 10/11, so nothing is needed there.

Then, from the repo root:

```
bun install
bun run tauri dev      # run the app
bun run tauri build    # build an installer
```

`.cargo/config.toml` caps build jobs at 2 so builds fit on low-RAM machines. To raise the cap, set `CARGO_BUILD_JOBS`, for example in PowerShell: `$env:CARGO_BUILD_JOBS=8; bun run tauri build`.

## Remote hosts

A remote project needs the following on the remote machine:

- Key-based ssh that works non-interactively from the Windows OpenSSH client. `ssh <host>` must not prompt for a password or passphrase. An alias from `~/.ssh/config` works as the host.
- shpool, the preferred session backend: `cargo install shpool`.
- tmux as a fallback if shpool is not installed. If neither is installed, the tab runs the command directly and does not survive disconnects.
- `claude` and/or `pi` on the PATH of the login shell (`$SHELL -l`). Commands run through the login shell, so PATH must be set in its startup files.

When ssh exits with code 255 (connection failure), the tab reconnects automatically. The retry delay starts at 1s and doubles up to 10s. Closing a remote tab also ends its remote session.

## Usage

- The first launch opens **Set up tri-code**, a five-step window over the empty app: the theme and the key every hotkey starts with; the agents the `+` menu offers (claude, pi, Codex, Gemini, a shell, lazygit or your own command), each looked up on PATH with its install line when it's missing, and the agent-windows server for claude and pi; when signals alert and with which sounds; your ssh hosts; and a first project, a clone or the tour. Each choice is the same setting Settings and the commands window change, saved as it's made, so `Esc` or Skip setup keeps what was chosen. Every choice can be changed later in Settings: Appearance, Hotkeys, Agents (the same `+` menu switches), Signals and Environments. Run the whole thing again from Settings › Set up tri-code… or `Alt+X` › Set up tri-code.
- The tour: a sample project with claude at work, a dev server, the editor and pi waiting on workspace 2, and a spotlight that walks through six stops (projects and the hold-for-keys hints, windows and workspaces, the Command Palette, agent signals, the + menu's windows, and worktrees). Each stop has one thing to try, whose keys can also be clicked; it ticks once you have and moves on by itself. The closing card offers Open, New folder and Clone. Its agents are recordings played into the terminal, so nothing runs; the folder is `tour/` in the app config directory. Close the `tour` project with its ×, and replay the tour from `Alt+X` › Take the tour.
- The sidebar groups projects by environment: `local`, or an ssh destination. Add one with "⇄ Add environment": pick an alias from `~/.ssh/config` or type `user@host`. The connection is tested before the environment is added (remote hosts are listed over ssh, so key auth must work). Right-click an environment's header to rename it, lock it, or edit its name, connection and PIN.
- Open a project with "+ Open project" or `Alt+O` (or the `+` on an environment's header). Pick the environment on the left and the folder on the right. Type to filter the folder list; `Enter` goes into the highlighted folder, or opens the folder you are in when the filter is empty; `Backspace` on an empty filter goes up; `Ctrl+Enter` opens the highlighted folder; a path starting with `~` or `/` jumps there. Git repositories are marked. A VS Code `.code-workspace` file is listed above the folders; opening it opens the folder it is in. Recent folders for the environment are listed above the picker.
- A new project is named after its folder and gets its icon from a logo file in it (`logo.svg`, `favicon.*`, `public/…`, `assets/…`, `src-tauri/icons/icon.png` and similar, with any SVG or favicon named logo/icon/brand/mark found up to four folders deep), or its first letter. Rename it by double-clicking its name, or in the Appearance panel (◐ or `Alt+P`), which also overrides the icon: another logo from the project, an uploaded image, a lucide icon or the letter.
- Open a tab with the `+` menu at the left of the toolbar; `Issues` and `Files` open their one-per-project window instead of adding a second. `Alt+Enter` opens a shell, `Alt+B` a browser, `Alt+I` issues, `Alt+E` files. On Windows, local agent tabs run through `cmd.exe /d /c`, and shell tabs (an empty command) run `powershell.exe`.
- A browser window holds pages, like browser tabs. Ctrl+click or middle-click a link to open it in a background page; a `target=_blank` link opens a page and shows it. With two or more pages the title bar shows them as tabs: click one to show it, middle-click or × to close it, `+` for a blank page. Ctrl+click a link in a terminal to open it as a new page of the project's last-used browser window. Sign-in and payment popups open in their own OS window so they can report back to the page.
- Select element (the crosshair in a browser window's address row) points an agent at part of the page. Click an element, Shift+click to add more, or drag an area; describe the change and press Enter to type it into the project's agent window (Ctrl+Enter also sends it, Esc stops). The agent gets the page address and, for each element, its selector, a short HTML snippet, its main styles and text, and the component and source file when the dev build exposes them (React before 19, Vue, Svelte). Its Screenshot switch adds a cropped image of each selection (the element and 16px around it), shown as thumbnails; Draw on it opens one in Screenshot. The switch is remembered per project.
- Screenshot (the camera beside it) freezes the visible page as an image to draw on: pen, arrow, box, numbered pins and text (P, A, R, N, T; colours 1–4; Ctrl+Z undoes). Each pin adds a line to the composer for its note. Send saves the marked-up image where pasted images go (the temp folder, or `/tmp` on an ssh Environment) and types its path and the notes into the agent, unsent; Copy copies the same text.
- Neither is available with `TRICODE_FRAMED_BROWSERS=1` on Linux, where browser windows are iframes.
- The commands window (`Alt+;`, or `+` → commands) edits what the `+` menu offers: a name, a shell command (one line, or several typed into a login shell in turn), a [lucide](https://lucide.dev/icons) icon, an optional `Alt` hotkey, a scope (everywhere, one environment, or one project) and optional signal sounds each. It starts with claude, pi and shell. Rows save as you type; drag the grip to reorder the menu, and the copy button duplicates a row. A project's own command replaces a global one of the same name there. A hotkey tri-code already uses, or another command in the same menu has, is flagged and ignored. Editing a command changes new windows only, and deleting one leaves its open windows running.
- Settings › Appearance sets the theme and the fonts. Pick one of a dozen themes (tri-code Light and Dark, Paper, Midnight OLED, Tokyo Night, Catppuccin Mocha, Nord, Solarized Light and more) or Follow system with a Day and a Night theme; clicking a card applies it. `Alt+X` › Switch theme… (or `Alt+Shift+T`) previews each theme as you arrow through the list, Enter keeps it and Esc goes back. **Style** sits on top of any theme: one accent for the whole app or each project's own, Density (Compact, Cozy, Roomy), Corners (Sharp, Soft, Round), Windows (Flat, Lifted, Glass), Motion (System, Reduced, Full), the window gap and the text size. **Customize** edits a theme's colours with a contrast check on each (editing a built-in makes your own copy), and duplicates, exports, imports and deletes themes. Your themes are JSON files in `~/.tri-code/themes/`: drop one in and it shows up, and VS Code colour themes and iTerm `.itermcolors` schemes import too. The fonts apply to every project: Interface for menus, panels and labels, and Code for terminals, the editor and diffs, chosen from the fonts installed on your machine. A project's name, icon, accent and background stay in the project's Appearance panel.
- Every hotkey can be changed in Settings › Hotkeys (the `?` button in the toolbar, or `Alt+/`). The page picks the key every window hotkey starts with (`Alt`, or `Cmd` / `Win` / `Super`) and lists every action with its keys: click a key and press a new one, or `+` to give an action another key. A key another action or agent has offers Swap; ↺ and Reset all go back to the defaults. Agents' hotkeys are listed there too.
- Hold that key for a moment and each icon turns into its key: on the focused window `N`, `F` and `W` replace its – ▢ ×, the windows it can jump to carry a large key, and the toolbar and sidebar do the same on their own controls. The New window menu opens with your Commands and their hotkeys, and the status line lists the rest: shell, workspace steps, gap, swap, move, send and split. They stay as long as you hold, and pressing a key closes the menu so you can see the result. Let go to hide them; pressing a chord quickly (`Alt+W`) runs it as always and never draws them, and the keys follow whatever the action's key is now. Settings › Appearance makes keys neutral or your project's accent colour.
- `Alt+Shift+O` (or the monitor button in the toolbar) opens a second window for another monitor. It follows the project you are in and shows a different workspace of it, remembered per project. Hotkeys act on the window you are in, picking the workspace the other window shows swaps the two, and dragging a window by its title bar onto the other one moves it there (not on Wayland, where `Alt+Shift+1`–`4` moves it).
- Workspaces 5 and 6 (`Alt+5`, `Alt+6`) are shared by every project: put a browser there with `Alt+Shift+5` and it stays, page and all, while you switch between projects.
- `Alt+Shift+1`–`6` takes you to a workspace with the focused window. Add `Ctrl` (`Alt+Ctrl+Shift+1`–`6`) to send the window there and stay where you are.
- Run any command or open any file by name with `Alt+X` (or the prompt button next to `?`, or a click on the project path in the toolbar). The Command Palette lists everything a hotkey or menu does: new windows and agents, the focused window's actions, layouts and workspaces, appearance and open project, plus every window of the project (on any workspace) and every other project to jump to. Typing fuzzy-searches commands and the project's files together, commands first; `Enter` runs the highlighted command. Each row shows its hotkey, and the commands and files you picked recently come first in the empty box.
- The same box finds files: they rank under the commands as you type, searching the project's files (`git ls-files`, so new files count and ignored ones do not; a folder that is not a repo is walked, skipping `node_modules`, `target` and the like). Type `/` to browse the top folder, or a folder and `/` to browse it, `Tab` completes the highlighted row and `Backspace` after a `/` goes up. `Enter` opens the file in the project's editor, `Ctrl+Enter` in a new editor beside it, and `Shift+Enter` types `@path` into the project's agent window without sending it. Remote projects are indexed over ssh.
- Switch tabs by clicking a window or its tab in the toolbar. Close the focused tab with its × or `Alt+W`: it disappears right away behind a 5-second Undo, and a running tab's session ends only when the undo window closes.
- Minimise the focused window with the – in its title bar or `Alt+N`. It leaves the canvas, the others tile into its space, and its tab stays in the toolbar, dimmed, keeping its place. Click the tab (or pick it in `Alt+X`, or `Alt+Shift+N` for the last one) to bring it back where it was. The session keeps running, and an agent signal still shows on the dimmed tab.
- Worktrees let several agents work on different branches of one repo at once. `Alt+Shift+W` (or the branch-plus icon on a project's row, or "New worktree" in `Alt+X`) asks for a branch name, or names it after an In Progress issue (`tri-14-…`, so the git window links the two), runs `git worktree add` into a folder next to the repo (`<repo>.worktrees/<branch>`) on the project's host, and opens an agent in it. Each worktree is listed under its repo in the sidebar, the repo's own folder first, with its own windows, workspaces, accent and signal badge; collapsed, the rail stacks a small tile per checkout under the project's tile. A worktree uses its repo's appearance, signal settings and `.dev/` issues. Merging its PR in the git window deletes the remote branch, and "Remove worktree" (in the git window, or the × on its row) closes its windows, deletes the folder and the local branch. Each worktree needs its own dependencies installed, and its own dev server port.
- A folder that isn't a git repo (several repos side by side, or no git at all) gets worktrees too, as a copy: New worktree copies the folder to the same `<folder>.worktrees/<branch>`, adds each repo inside it back as a `git worktree` on the branch, and skips `node_modules`, `target`, `.venv` and other build folders. It is listed like any worktree, with the folder's own row as `base`. Finish (the × on its row) copies the files that changed outside git back to the folder, asks which side wins for a file changed in both, removes the nested worktrees (a branch that isn't merged stays) and deletes the copy.
- Remove a project with the × next to it in the sidebar. This closes all of its tabs. The × on an environment's header removes it with all its projects.
- Open the project's issues panel with Alt+I (or `+` → issues). It renders the project's `.dev/` folder from any mix of Issue Sources, ticked in its ⚙ form: Plane work items, the repo's GitHub Issues (through `gh` on the project's host, with its login; shown as `#231`) and Local issues kept only in `.dev/local-issues.json` (with an optional prefix, `TODO-3`, or plain numbers). Sentry items pi-todos has pulled show beside them. It is the same data pi-todos and dev-hub use, and it writes the same `issues.json`, `plane-states.json` and `plane-labels.json`, so they always agree. A remote project's `.dev/` is read and written over ssh. Plain keys drive the panel while it is focused (`j`/`k`, `Enter`, `Esc`, `d` state, `l` labels, `s` timer, `n` new and Tab to pick its Source, `f` source filter, `r` sync, `/` filter). `v` switches the list to the Timeline, a Gantt chart of the same issues: drag a Plane bar or its ends to set its Start and Target Dates, `t` scrolls to today and `-`/`=` zoom.
- Open the project's git window with `Alt+C` (or `+` → git). The left side is the commit box and the staged and unstaged files (tick a file to stage it, double-click to open it), then the recent commits: click one to read it in the right pane, its message on top and its changes below. The right side otherwise shows the selected file's diff, in **Unified** or **Split** (the default is in Settings › Files › Diffs; the toggle in a diff changes one project; split falls back to unified in a narrow pane), with `+n −n` (also on each file row) and hunk arrows. In a diff, `J`/`K` move a line, `N`/`P` a hunk, `U`/`S` switch Unified/Split and `Enter` opens the line. Double-click a diff line to open the file in the editor at that line, or use `↗ Editor` / `Diff` (`Alt+D`) for the first change; the editor's own Diff view follows the same orientation. `Ctrl+Enter` in the message commits and `Ctrl+Shift+Enter` commits and pushes; the ▾ next to Commit also has "Commit, push & open PR". The branch name in the header opens a menu to switch branch or make one: changes come along, and when git refuses it asks whether to stash them, take them along or use a new worktree. Push, PR and Merge in the header open a drawer over the diff; the open PR's checks refresh every 15s while they run. It needs `git` on the project's host, and `gh` (logged in) for PRs and merging. A folder that is not itself a repo but holds several gets one git window with a repo picker and an accordion: the active repo owns the commit box, commits, PR and push, and the status line shows `3 repos · n changed` with a hover list.
- The git window's **Actions** tab shows the repo's GitHub Actions runs, for every branch or the current one, and its icon says how the branch's last commit is doing. Pick a run for its job graph, each job's steps and the log. A failed job opens on the lines around its first error: click a `file:line` in it to open the file, or "Send to agent" to type the failure into the project's agent window, not sent. You can re-run a run or its failed jobs, cancel one, and start a workflow that has `workflow_dispatch` (one with inputs opens on GitHub). A running run is checked every 15s (30s over ssh) and a toast says when it ends. GitHub has a job's log only once that job ends. It needs `gh`, logged in, on the project's host.
- The ✦ buttons in the git window write a draft for you to edit: the commit message, the PR title and body, and a review of the whole branch before merging. Each runs the Draft Command set for its kind in Settings › Git (commit message, pull request, review; `claude -p` by default, with examples there for pi too) in the project folder on the project's host, so it uses your own login for that CLI. The chips under "✦ reads" are what the draft is given: the diff, the In Progress issue (the one named in the branch, else the first), the last commit subjects (for the style) and `CONTEXT.md`. Click one to leave it out. "Send to claude" on a review note types it into the project's agent window (any terminal with a command, not a plain shell) without sending it.
- The icon in a window's title bar is coloured by its status: grey connecting, green running, amber reconnecting, red exited. Press Enter in an exited tab to restart it.
- Ctrl+C copies the terminal selection and still sends SIGINT when nothing is selected; Ctrl+V pastes. Full-screen apps such as claude and pi capture the mouse, so hold Shift while dragging to select their text. To make a plain drag select in Claude Code's fullscreen mode, set `CLAUDE_CODE_DISABLE_MOUSE=1` (it then scrolls with PgUp/PgDn instead of the wheel).
- Agent signals: claude and pi report whether they are working, waiting for you, done or failed (the Program Status Protocol, OSC 7501), and tri-code shows it as a dot on the project's icon, its workspace number, the window's tab and a chip in its title bar. The status line counts them across every project; click the counts, or press `Alt+U`, to go to the next agent that needs you. When an agent you aren't looking at needs input, finishes or fails, tri-code plays a sound and shows a desktop notification. The bell in the status line sets the sound for each signal, when to alert (when away, always, or badge only), desktop notifications, volume and Do not disturb; Appearance › Signals overrides them per project, including a sound file of your own. No setup is needed in claude or pi. It works locally and over ssh or shpool, but not through tmux, which drops the sequences. On Windows, terminals run through the ConPTY from Windows Terminal that tri-code installs next to itself (`src-tauri/windows`), since the one built into Windows drops them too. A terminal bell from any other app still flags its tab.
- Branch status: the left end of the status line shows the active project's branch, `*` when it has uncommitted changes, ↑/↓ against its upstream, and counts like `git status --short` (`+` added, `~` modified, `−` deleted, `?` untracked). Hover for the files, click to open the git window. Nothing shows when the project is not a git repo. It refreshes when you switch project, when the window regains focus, and every 10s (30s over ssh). Chosen from design/branch-status.html (variant C).
- Agent plan usage: the right end of the status line shows each agent under its own icon (Claude's asterisk, Command Code's command key), with the 5-hour session and weekly limits read from that app's own login every 5 minutes (Claude Code's in `~/.claude`, Command Code's key in `~/.commandcode`). The meters turn amber, then red, as a window fills, with the time until it resets. For Command Code the credit pool comes too, as dollars left of the plan's monthly grant (`$52.6/$70`), its bar filling as it is spent. Command Code's block stays hidden until you are signed in there; Settings › Windows turns either one off, and a hidden one is not fetched. Click a meter to refresh it.

## Releases and updates

Pushing a `v*` tag runs `.github/workflows/release.yml`, which builds the Windows installers (NSIS and MSI) and the macOS apps (Apple Silicon and Intel), signs the update bundles, and publishes them as a GitHub Release. The version lives only in `package.json`; `tauri.conf.json` reads it from there.

`.github/workflows/warm-cache.yml` compiles the Rust dependencies on `main` when they change, and twice a week, so a release only has to compile tri-code itself. After a dependency change, let it finish before tagging; a release tagged sooner still works, only slower.

First add a `## <version>` section to `CHANGELOG.md`: it becomes the release notes, and the build fails without it.

```
bun pm version patch          # or minor, major, or 1.2.3; commits and tags v<version>
git push --follow-tags
```

Installed copies check the latest release's `latest.json` at startup and every 6 hours, download a newer version in the background, and show "↻ Restart to update" in the status bar. Restarting ends local terminal sessions; remote tabs reattach. If an agent is still working, needs you, or has failed, a "Restart to update?" prompt asks first. Dev builds never update. The window title and the status bar show the running version; click the version (or run "About tri-code" / "Check for updates" from `Alt+X`) to check now and read the changelog.

The updater checks downloads against the public key in `tauri.conf.json`. The matching private key is the `TAURI_SIGNING_PRIVATE_KEY` repository secret (kept outside the repo at `~/.tauri/tri-code.key` on the machine that made it). If the key is lost, installed copies cannot verify new releases and must be reinstalled by hand. The macOS builds are ad-hoc signed but not notarized, so Gatekeeper blocks the first launch. Open System Settings → Privacy & Security and click Open Anyway, or run `xattr -cr /Applications/tri-code.app`. Builds from before 0.1.28 were unsigned, and macOS reports them as "damaged". The `xattr` command fixes those too.

## Product page

`site/` is the product page: `index.html` (features) and `download.html`, which links each platform's installer from the latest GitHub Release. `.github/workflows/pages.yml` publishes it to GitHub Pages on pushes to `main`, copying in `docs/screenshots/` and `assets/icon.svg`. To preview it, copy those into `site/` the same way (`screenshots/`, `icon.svg`) and open `site/index.html`.

## Development

Rust tests:

```
cd src-tauri && cargo test
```

The SSH end-to-end test is ignored by default. It needs passwordless ssh and shpool on the target host, and it only runs on Unix:

```
TRI_SSH_HOST=<host> cargo test -- --ignored
```

Frontend checks: `bun run typecheck` for TypeScript and `bun run build` for a Vite build.

Layout:

`src/` (see `docs/blueprint.md` for the folder rules)

- `app/`: the composition root, which may import everything and nothing imports. `index.tsx` (the entry point `index.html` loads), `App.tsx`, `Canvas.tsx`, `Sidebar.tsx`, `tabs.tsx`: the app shell, the window frames and the tab strip. With `hotkeys.ts` (the keydown listener that runs Keymap actions), `commands.ts` and `Palette.tsx` (the Command Palette), `updater.ts`, `About.tsx`, `Feedback.tsx` and `RestartDialog.tsx`. `app/settings/` holds the Settings shell, Backup (`config.ts`), Settings › Hotkeys and the theme cards, Customize and Switch theme (`ThemeSettings.tsx`); `app/cli/` the `tri` Command (`cli.ts`, `clipaths.ts`, its Settings page). `styles.css`, `canvas.css` and `files.css` sit in `app/` too, as the shared stylesheets until they are split by module, and `vite-env.d.ts` holds the Vite type declarations.
- `shared/`: what two or more modules use. `state/state.ts` (the Solid stores, loading and saving the state file, and `dropProject`), `ui/` (dialogs, menus, toasts, project and file icons), `keys/` (the Keymap, the Hotkey Modifier, Hold Hints and the Keycap), `text/` (diff, Markdown, CSV), `codemirror/` (the editor kit and Grammar Catalog), `links.ts` (Linked Folders), `nav.ts` (the open Settings page and New window menu), and the Look (`look.ts`, with the themes in `themes.ts` and theme files in `themefile.ts`).
- `modules/<name>/`: one folder per module, entered only through its `index.ts`. Each holds its logic, windows, dialogs, CSS, tests and Settings page:
  - `terminal/`: one xterm and one PTY per tab (`terms.ts`): output, resize, reconnect backoff, bell detection, OSC 7501 agent status, the WebGL renderer for the visible tab only; the tour's scripted terminals (`demo.ts`).
  - `agents/` (Commands), `signals/` (Agent Signals, the sounds, notifications and `Alt+U`), `browser/`, `editor/`, `git/`, `issues/` (the `.dev/` store, the Plane and GitHub syncs, Local issues, the issues window and its Timeline), `linked-folders/`, `environments/` (the Environment and Open Project dialogs, Environment Lock), `worktrees/` (`git worktree list` per repo, create and remove, the New Worktree dialog), `leftovers/`, `phone/` (Remote Control), `appearance/` (the Appearance panel and Backdrop).
  - `db/`, `docker/`, `monitor/`, `news/`, `whatsapp/`, `calc/`, `media/`, `sandbox/`, `usage/`, `welcome/`, `tour/` (its six stops, the spotlight and the try-it checks).

`src-tauri/src/`

A module with two or more files is a folder (`name/mod.rs` and its parts); a single-file module stays `name.rs`.

- `main.rs`: binary entry point. Hides the console window in Windows release builds, and runs the terminal host (`terminal/ptyd.rs`) when started with `--pty-daemon`.
- `lib.rs`: Tauri setup. The `mod` lines, the tray, and the `invoke_handler` that registers every command.
- `shared/`: what several modules use.
  - `spawn.rs`: builds the program and arguments for local and ssh tabs, including the shpool and tmux fallback. Contains the unit tests and the ignored SSH end-to-end test.
  - `remote.rs`: the shared non-interactive ssh command builder.
  - `envssh.rs`: each Environment's ssh options and the PIN lock, applied to every ssh call.
  - `fs.rs`: the Editor's file commands (list, read, write, rename, delete), local or over ssh.
  - `devfs.rs`: `dev_read` / `dev_write` for a project's `.dev/` folder, local or over ssh, with an atomic write. The first write into a `.dev/` adds a `.gitignore` of `*` there, as pi-todos does, so the folder never ends up in git.
  - `store.rs`: loads and atomically saves `state.json`.
  - `tunnel.rs`: ssh tunnels, for the Database Window, Docker and Remote Tunnels.
- `terminal/`: `pty.rs`, PTY sessions (spawn, output channel, write, resize, kill) and remote session cleanup; `ptyd.rs`, the terminal host that owns the PTYs.
- `agents/`: `agent_setup.rs` (installing Commands), `agent_windows.rs` (the endpoint agents call), `mcp.rs` (the MCP server), `bridge.rs` (what agents run), `resume.rs` (reopening a conversation).
- `browser/`: the browser panes (`mod.rs`), with DevTools and the console (`debug.rs`), the Browser keys (`keys.rs`), screenshots (`shot.rs`), Linux's GtkOverlay (`gtk.rs`), downloads, macOS passwords, Select element (`pick.js`) and Remote Tunnels (`forward.rs`).
- `git/`: the git window's commands (`mod.rs`); `switch.rs`, switching branch with uncommitted changes; `actions.rs`, the Actions tab's reads and actions through `gh api`; `folders.rs`, worktrees for a folder that isn't a repo (the repos nested in it, copying it, what changed in the copy, and copying that back, local or over ssh); `ignored.rs`, the ignored files New worktree can copy.
- `issues/`: `plane.rs`, the Plane.so REST calls the issues panel needs (sync, set state, set labels, set dates, create, comments, asset upload; the token is read from `~/.pi/agent/secrets/plane.json` on the project's host); `github.rs`, the GitHub Issues calls, through `gh` on the project's host (no token: gh uses the host's login).
- `environments/`: `envs.rs`, `ssh_hosts` (the `Host` aliases in `~/.ssh/config`) and `scan_logos` (logo files in a project folder, as data URLs); `dirs.rs`, folder listing for the project picker (marking git repositories, listing `.code-workspace` files); `newfolder.rs`, the Open project dialog's New folder and Clone. All local or over ssh.
- `phone/`: Remote Control's server (`mod.rs`; the page itself is in `src-tauri/phone/`) and Web Push (`push.rs`).
- `appearance/`: `bg.rs` (background and icon images and uploaded sounds, stored as data URL files next to `state.json`, and background videos), `fonts.rs`, `syssounds.rs`, `themes.rs` (your themes, JSON files in `~/.tri-code/themes/`).
- `db/`: the Database Window's drivers.
- Single files: `docker.rs`, `sbx.rs`, `monitor.rs`, `news.rs`, `media.rs`, `leftovers.rs`, `grammars.rs`, `usage.rs`, `cli.rs`, `mdpdf.rs` (Export PDF of a Markdown file), `altspace.rs` (Windows only), and `tour.rs`: `tour_folder` writes the tour's sample files (from `src-tauri/tour/`) into the app config directory and makes it a git repo with one commit.
