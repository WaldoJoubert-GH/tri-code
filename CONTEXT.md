# tri-code

A minimal agent development environment. The left sidebar lists projects grouped by host (`local` or an ssh destination); the rest of the window is a tiled canvas of Windows. See the README for the layout.

## Shared `.dev/` contract

tri-code is the third client of a project's **Dev Directory** (`.dev/`). The other two are pi-todos (a pi extension) and dev-hub (a Claude Code mod). pi-todos' `CONTEXT.md` is the source of the domain language; these terms are the ones tri-code uses for the same files.

**Dev Directory** (`.dev/`):
The per-project, gitignored folder shared by the three clients: `config.json`, `issues.json`, `plane-states.json`, `plane-labels.json`, `time-entries.json`, `sentry/<id>.json`, and `plane/comments/<issue>.json`; tri-code adds `local-issues.json`, `github-labels.json`, `github-members.json`, `plane-members.json` and `github/comments/<n>.json`. Read and written on the project's host.
_Avoid_: Data dir, cache dir.

**Dev Client**:
A tool that reads and writes a project's Dev Directory. tri-code is one, alongside pi-todos and dev-hub. Clients must not keep their own copy of the shared data.

**Issues File** (`issues.json`):
The unified list of Plane, GitHub and pulled Sentry Issues, with a `source` discriminator. A sync of one Source rewrites only that Source's entries and keeps every other one. Local Issues are not in it.

**Issue Source**:
Where a project's issues come from: Plane, GitHub or Local, any mix of them, ticked in the Issues Panel's ⚙ form and kept as `sources` in `config.json`. Sentry is pulled beside them and is not a Source. A config with a `plane` section and no `sources` means Plane alone. Chosen from design/issue-providers.html (variant B); see ADR 0002.
_Avoid_: Provider, tracker, integration.

**GitHub Issue**:
An issue of the project's GitHub repo, read and changed through `gh` on the project's host with its login. Open or closed only, so the panel maps it to four States: Open, In Progress (open with the In Progress label, `in progress` unless `github.progress_label` says otherwise), Closed and Not planned. Comments are text only.

**Local Issue**:
An issue that exists only in `.dev/local-issues.json`: a number, a title and one of four States (Todo, In Progress, Done, Cancelled). No account and no sync. Its own file because pi-todos and dev-hub rewrite `issues.json`.

**Issues Panel**:
A canvas Window, one per project, that renders the project's Dev Directory as a list and a full-width drill-down. New `TabKind` `"issues"`. Plain HTML, not a terminal, so plain keys drive it while it is focused. Addressed with `Alt+I`.

**Timeline**:
The Issues Panel's list drawn as a Gantt chart (`v` toggles it; kept per window as `timeline` on the Tab): the same filtered rows on the left, a bar per issue on the right, a line at today, Day / Week / Month zoom. A Plane Issue's Start Date and Target Date place its bar; a missing one is derived (the created date; the closed date or today) and that end fades out. Dragging a Plane bar, or either end, PATCHes both dates. GitHub and Local Issues have no dates, so their bars run created → closed or today and do not move. Chosen from design/issues-gantt.html (variant A).
_Avoid_: Gantt view, roadmap, schedule.

**Slug-ID**:
`<Project Identifier>-<sequence_id>` for a Plane Issue (e.g. `TRI-12`); `#<number>` for a GitHub Issue; `<prefix>-<number>` for a Local Issue, or the bare number when the project's Local prefix is empty; `S-<sentry_id>` for a Sentry Issue. What the user copies and sends to an agent; selection and Time Entries use the issue key (`gh231`, `lo3`, the Plane UUID).

**State Pill**:
A State rendered with its State Hex as the fill (a GitHub or Local Issue's States have fixed colours) and black or white text by relative luminance. The fill does not follow the theme. In the panel it is also the control that opens the State Dropdown.

**State Dropdown**:
The popup anchored under a State Pill that lists every State of the issue's Source grouped by State Group. `d` opens it; arrows move, Enter confirms and PATCHes Plane, runs `gh`, or rewrites `local-issues.json`.
_Avoid_: State picker, status menu.

**Assignee**:
A person an issue is assigned to: a Plane member (the user id on the issue, named from `plane-members.json`) or a GitHub login, which is its own name (the repo's assignable logins, from `github-members.json`). A Local Issue has none. Shown as avatars on the row; the New Issue modal picks them from the Source's members.

**Label**:
A workspace-scoped Plane label: an id, a name and a colour. Cached in `plane-labels.json`, carried on an Issue as label ids. `l` opens a multi-select dropdown with a search; each toggle PATCHes Plane and keeps the dropdown open. The New Issue modal picks Labels (its Tags) through the same search. Chosen from design/issue-tag-picker.html (variant B).

**Comment**:
A Plane work item comment: an author, a timestamp, `comment_html` and its images. Cached in `plane/comments/<issue>.json`. Images are uploaded as Plane assets and referenced from the `comment_html`; reading them needs the token, so they are inlined as `data:` URLs for the panel.

**Running Entry**:
The single un-stopped Time Entry across the workspace. Shown on the row, in the In Progress chips and in the status line; persisted in `time-entries.json`.

**In Progress Chip**:
A toolbar chip for each issue, from any ticked Source, whose State is named exactly `"In Progress"`, the running one first then by priority. Two chips show, then `+N`. A click drills into that issue in the Issues Panel.

**Environment**:
Where projects run: `local`, or an ssh destination (an alias from `~/.ssh/config` or `user@host`). Kept as an ordered list in `state.json`, so one can exist with no projects; the sidebar shows one section per Environment. A project's `host` is its Environment. Each can have a display name (double-click its header) and a lucide icon (click the icon); both are labels only, kept in `envStyles` by host, so a rename never changes where projects run.
An ssh Environment can also carry a key file, port and `-o` options (`envSsh`, applied to every ssh call to that host; the destination field takes a pasted `ssh -i key user@host` command) and a **PIN Lock** (`envLocks`).
**The Environment dialog** is one form for New environment (the sidebar's Add environment, or Open project's "+ New environment") and Edit environment (right-click a header). A changed connection is tested first, and a failed test can still be saved. While an Environment is locked only its name and icon can change; changing or removing a PIN asks for the current one. Giving an Environment a new destination **moves** it: the host is its key, so its projects, Worktrees, name, ssh options, PIN, recents and scoped Commands follow, its sessions on the old host end, and its terminals restart on the new one. Folders keep their paths. Chosen from design/environment-dialog.html.

**PIN Lock**:
A 4–8 digit PIN on an Environment. Locked, its projects show the PIN pad instead of the canvas, its terminals don't start, and Rust refuses ssh to it. An unlock lasts the chosen minutes; a restart locks again. A gate in tri-code, not encryption of the key.
_Avoid_: Password, vault.
_Avoid_: Host group, machine, server.

**Open Project Dialog**:
The `Alt+O` dialog: Environments on the left (with "New environment", which opens the Environment dialog over it and comes back to what it added), and three tabs on the right (`Ctrl+1–3`): **Open**, a Folder Picker; **New folder**, a name and the picker for where it goes, optionally `git init`; **Clone**, a repository URL (the folder name follows it until typed over) and the picker for where it goes, with git's progress shown as it runs. Each makes the folder on the selected Environment and opens it as a project. A clone carries on if the dialog is closed and opens when done; cancelling one removes its half-made folder. Opening a folder that is already a project focuses it. Chosen from design/open-project.html (variant A).
_Avoid_: Add project form, folder browser.

**Tour**:
The first-launch walkthrough (`Tour.tsx`): a spotlight over the real app and a card with eight stops, most with something to try that ticks once done. Runs in the Sample Project. `toured` in `state.json` records that it was finished or skipped; a state file from before the tour counts as toured. Chosen from design/onboarding.html (variant D).
_Avoid_: Onboarding wizard, coach marks.

**Sample Project**:
The `tour` project (`sample: true`), in `tour/` under the app config dir. Its terminals are Demo Tabs: scripted sessions (`demo.ts`) that write OSC 7501 reports into xterm, so signals, badges and notifications behave as for a real agent. Not added to Recent; closing it loses nothing.

**Go to File**:
The file half of the Command Palette (a click on the toolbar path opens it too). Searches the project's File Index by fuzzy match and, when the query is `/` or a folder and `/`, lists that folder. Opens the pick in a Preview Tab of the project's Editor Window (`Ctrl+Enter`: a new Editor Window beside).
_Avoid_: Quick open, file palette, Ctrl+P.

**Linked Folder**:
Another folder a project shows beside its own: an extra root in the Editor Window's tree and, under its name (`shared-ui/…`), in Go to File. Kept as `links` on the project in `state.json` (not `.dev/`: the paths are this machine's), each with a name, a path and optionally read-only or left out of Go to File. On the project's host, or, for a project on an ssh Environment, **on this machine**: then tri-code reads and saves it here and the remote's terminals and agents can't see it. A file carries only its path, so the deepest root holding it says which host reads it (`links.ts`). Once a project has one, the tree draws a root row per folder, the project's first; a root's right-click renames the label, changes the folder (also a click on one that is *not found*), makes it read-only, reorders or unlinks it, and never deletes the folder. A file in one is diffed against its own repo; its git marks are not drawn yet. A Worktree shows its repo's. Linked from the tree's header, its right-click, or the palette's "Link folder…". On unless turned off in Settings › Files or the Welcome window's Machines step (`settings.linkedFolders`); off hides them all and keeps every project's links. Chosen from design/linked-folders.html (variant A).
_Avoid_: Shared location, mount, workspace folder, symlink.

**Editor Window**:
A canvas Window (`TabKind` `"editor"`, `Alt+E`) with the project's file tree, a tab per open file, a CodeMirror 6 editor and a status bar; Markdown, HTML and SVG also show rendered, media files play, and a Spreadsheet File shows as a table. Replaced the Files and File Windows; chosen from design/editor.html (variant B). A file opens in the Editor Window it was picked from, else the one used last; `Ctrl`+click opens a second one beside. A changed file also has a **Diff** mode beside Source, comparing `HEAD` with the live buffer (unsaved edits and all), unified or side by side; chosen from design/diff.html (variant A). Source marks the same changes with bars in the gutter. No extension host: language smarts are to come from language servers run on the project's host.
_Avoid_: Files window, file viewer, IDE.

**Transfer**:
A file or folder copied between this machine and an ssh Environment from the Editor Window's tree: Download…, Upload Files… and Upload Folder… in its right-click menu, or files dropped on a folder (Windows, where WebView2 can say where they live). The system's own dialogs pick the files. A strip under the tree lists the project's Transfers until cleared (`transfers.ts`); three run at once and the rest wait. Each is one ssh call (`transfer.rs`): a file through `cat`, a folder as a tar stream, written beside its target and renamed once whole. A name already at the target asks first (Replace, or Merge for a folder; Keep both; Skip). Downloading a folder that holds git-ignored files asks whether to leave them out; an upload sends everything. Links are left out of folders. Not offered in a local project or for a Linked Folder on this machine; a read-only one can only be downloaded from. Chosen from design/remote-transfer-prototype.html (variant A).
_Avoid_: Sync, SFTP, download (that is a browser window's).

**Grammar Catalog**:
The TextMate grammars the Editor Window can install for languages tri-code doesn't ship (`src/shared/codemirror/grammars.json`, made by `bun run grammars` from the `tm-grammars` package, pinned to an exact version in package.json): per language its file types and comment tokens, per grammar its scope, size, SHA-256 and the grammars installed with it (the web's HTML, CSS and script ones, and a few named needs; a Markdown fence's language is coloured only when installed anyway). Opening a file with no built-in language but one here shows a bar above the editor (Install, Not now until restart, Don't suggest), once per language; the status bar's language opens a picker that also switches the file's language until restart. Grammars are downloaded once from jsDelivr (unpkg as fallback), checked against the hash, and kept in `<app_local_data_dir>/grammars` (`grammars.rs`), so ssh projects use them too; vscode-textmate and the Oniguruma WASM tokenize them in a CodeMirror StreamLanguage, coloured by the same tags as the built-in languages. Settings › Languages lists, installs and removes them. Chosen from design/language-grammars.html.
_Avoid_: Extension, syntax pack, language plugin.

**Preview Tab**:
The Editor Window's italic tab for a file opened with one click (or from Go to File); the next file opened that way replaces it. A double-click or an edit keeps it.
_Avoid_: Temporary tab.

**Stamp**:
A file's modification time and size when the editor read it. Saving sends it back, and a file changed since (an agent wrote to it) is not overwritten without asking.

**Agent Tool**:
Something an agent in a tri-code terminal can do in the app through tri-code's MCP server, in its own project only: the terminal-window tools Rust serves (`agents/mcp.rs`), and the ones the webview runs (`app/agenttools`), such as `run_command` (any Command Palette Command), `open_file`, `browser_screenshot` and the Issues tools. Each has a switch in Settings › Agent tools, kept as `settings.agentTools` when changed; Risky commands, a switch with no tool of its own, lets `run_command` run the palette's destructive Commands.
_Avoid_: MCP command, capability, permission.

**Command Palette**:
The `Alt+X` box under the toolbar that runs any Command by name and opens files (Go to File). The empty box lists recent picks, Commands and files, then every Command by group; typing fuzzy-matches Command titles and the File Index together, Commands first. Built from `commands.ts` each time it opens, so it only offers what applies now (no "Make main" outside Main + stack). A Command with a hotkey runs the same function the hotkey does.
_Avoid_: Command menu, launcher, Ctrl+Shift+P (tri-code binds only Alt chords).

**Hotkey Modifier**:
The key every window hotkey starts with: Alt by default, or Cmd (Super / Win off macOS) in Settings › Hotkeys (`modkey.ts`). The other key is left to the terminal. With Cmd, Cmd+C and Cmd+X copy and cut while text is selected, and no hotkey can take Cmd+A, V, Z or Q.
_Avoid_: Leader key, prefix.

**Keymap**:
Every action a hotkey runs (focus left, close window, go to workspace 2, copy, ...), with its default keys and the keys it has now (`keymap.ts`). An action can have several keys or none; Settings › Hotkeys changes them and only the changed ones are saved, as `settings.hotkeys`. Window actions are Hotkey Modifier chords; the text actions (copy, paste, and the Browser keys: address bar, new / close / next / previous page, reload, favourite) are plain Ctrl / Cmd chords. A browser page's webview gets its keys before the app does, so it hands over the chords the app uses (window hotkeys, Commands' hotkeys, Browser keys) and keeps the rest, Cmd+C and Cmd+X among them, since the app can't see a page's selection (`browser/keys.rs`: WebView2's AcceleratorKeyPressed on Windows, an NSEvent key monitor on macOS, not yet on Linux). In a focused browser window the Browser keys come before window hotkeys, as the editor's do, so with Cmd as the modifier Cmd+L, Cmd+W and Cmd+D are the browser's. Labels and tooltips print an action's current first key, so they follow a rebind. Agents keep their own one hotkey, which may not be a Keymap action's.
_Avoid_: Keybindings, shortcuts (in code and docs; the UI says hotkeys).

**Hold Hints**:
While the Hotkey Modifier is held with no other key for 120 ms, each control's icon turns into its Keycaps in the same box, so nothing is added to it or covered: the workspaces, layout, palette, Hotkeys, Appearance, sidebar, Open project, the rows either side of the active project, New worktree, and the window Shift+N would bring back. A control with only a label (Diff, the next-signal count) draws its key beside it. On the focused window, N, F and W take the place of its – ▢ ×, with M when it can become the main window. Each window it can jump to carries a large key and its swap key; a native browser window takes its key in its title bar instead, because its page draws above HTML. The New Window Menu opens under its `+` with each row's icon turned into its keys, hiding only the webviews it overlaps; a key pressed during the hold closes it so the result shows, while Shift or Ctrl alone leaves it open. The status line lists the keys with no control: shell, workspace steps, gap, swap, send and split, giving up room from the right in a narrow window. A flash message takes its place while it shows. In the sidebar and toolbar, what has no key steps back. Editor and Text keys are not modifier chords and are not drawn. They stay for as long as the hold lasts. Letting go hides them; a chord pressed inside those 120 ms runs as always and draws nothing (`hints.ts`). They follow Settings › Hotkeys and the tiling, so a direction with no window that way has none.

**Keycap**:
How the app draws a key, everywhere: on a control, in a panel's footer, in a dialog, in Settings. One key per cap, with Shift, Enter and Backspace as the symbols a keyboard prints (`Keys.tsx`, `kbd` in `styles.css`; `keys.test.ts` fails if any other file draws or restyles one). Settings › Appearance › Keys makes them neutral or the project's accent colour. Tooltips and text inputs can't hold a Keycap and still write keys as text.
_Avoid_: Chip, kbd.
_Avoid_: Cheat sheet, overlay, tooltip (it is not a tooltip and does not wait for hover).

**File Index**:
A project's files for Go to File, as relative paths: `git ls-files --cached --others --exclude-standard` on the project's host plus the ignored files, walking into wholly ignored folders but not the skipped ones (Settings › Files; by default dependency and build folders like `node_modules`, `.venv`, `target`), or a walk that skips the same folders when the folder is not a repo. Fetched each time the box opens; the last one shows meanwhile.

**tri Command**:
Opening from a terminal, as `code .` does: `tri .` or `tri <folder>` opens that folder as a project, or shows it when it already is one; `tri <file>[:line[:col]]` opens the file in the Editor Window of the deepest project that holds it (a Worktree before its repo), else of a new project at its repo or folder. Local paths only. `tri` is a script that starts tri-code's exe; a running tri-code takes the paths and the caller's folder from that second launch (single instance), and the UI opens them once loaded (`cli.rs`, `cli.ts`). Settings › Command line writes it (`tri.cmd` in the app's `bin` folder, put on the user PATH, on Windows; `~/.local/bin/tri` elsewhere), and tri-code's own terminals get that folder on PATH at once. A debug build is not single instance, so it only takes paths when it starts.
_Avoid_: CLI (in UI text), shell command, launcher.

**Folder Picker**:
The path field that is also the folder list: typing filters, `Enter` goes in or opens, `Backspace` on empty goes up, a `~` or `/` path jumps.

**Project Icon**:
What the sidebar draws for a project: a logo file from the project, an uploaded image, a lucide icon or the first letter. **Auto** is tri-code's pick (the first logo found, else the letter); any other choice in the Appearance panel is an override until "reset to auto".

**Look**:
The Theme and the two fonts, Interface and Code, set in Settings › Appearance for the whole app (`look.ts`). A Theme is a named set of the colours styles.css reads plus the terminals' (`themes.ts`); tri-code Light and Dark are styles.css's own. Either one Theme whatever the OS says, or Follow system with a Day Theme and a Night Theme. Switch theme (`Alt+X`, `Alt+Shift+T`) previews each as you move through the list. Style (density, corners, window look, gap, text size, and one accent or each project's own) sits on top of any Theme. Your own Themes are files in `~/.tri-code/themes/` (`themefile.ts`, `themes.rs`); Customize edits them, and editing a built-in Theme makes a copy. A project's name, icon, accent, Backdrop, Backdrop Effect and Transparency are not part of it; they are in the project's Appearance panel. A saved font that isn't installed stays saved and the default shows until it is.

**Settings Search**:
The box over Settings' page list (focused on open, `/` or Ctrl+F from anywhere in Settings). Typing swaps the page for every matching Setting across all pages, grouped by page and section, with its control still working, and counts the matches beside each page. A Setting matches when every word typed starts a word of its label, description, keywords, choices, section or page. Esc clears it, then closes Settings. Every page is built of Sections (a heading over a card) of Setting rows (`shared/ui/settings.tsx`), which is what the search filters. Chosen from design/settings-search.html (variant A).
_Avoid_: Filter, find in settings.

**Backdrop**:
What a project's windows sit on: its background (a preset drawn from the accent, or an uploaded image, GIF or video) with its Dim. A Wallpaper Engine video wallpaper is uploaded by its `project.json`; its scene, web and application types need Wallpaper Engine. A moving one plays while tri-code is in front, always or never (Playback; never by default with Motion reduced), without sound, and takes no pointer or keyboard. Chosen from design/animated-backdrops.html (variant B, with Wallpaper Engine in the upload). A Worktree shows its repo's. It fills the canvas, or the whole window when Transparency takes in the sidebar and bars.
_Avoid_: Wallpaper.

**Backdrop Effect**:
The Backdrop redrawn through Zeron's Dither or Halftone (`backdrop.ts`, ported under its MIT notice), laid over the picture at a Strength from 0 (off) to 100; in the picture's colours or the accent's alone. Drawn on a canvas, with the Dim in its pixels, so it runs again on a resize or a theme change, previews included. Over a GIF or video it draws one still frame. Presets draw on the Theme's canvas and dusk colours; a Theme that names no dusk gets one mixed from its own colours.
_Avoid_: Filter, shader.

**Transparency**:
How much of the Backdrop shows through panel windows and through terminals, each 0 to 85%, per project; optionally frosted (Blur) and taken into the sidebar, toolbar and status line at the panels' value. Browser windows stay solid: they are native webviews over the page.
_Avoid_: Opacity (the text stays opaque), glass.

**Configuration Export**:
One JSON file (`format: "tri-code-config"`) holding the sections picked in Settings › Backup: Preferences (`settings`, `notify`, `gap`), Commands, Browser Profiles (names and colours only, never cookies or passwords), Environments (with `envSsh`) and Projects (place and appearance, with their uploaded backgrounds, icons and sounds inlined as data URLs). Made for moving to a new machine (`config.ts`). Background videos, Worktrees, the Sample Project, window layouts, PIN Locks and Remote Control pairing are left out. **Import** previews each section, then merges: entries with a matching id are replaced, a project at the same host and path keeps its windows and takes the file's appearance, anything else is added, nothing is deleted. Read through the same `migrate()` as `state.json`, so older exports keep working.
_Avoid_: Backup file, settings sync, profile (a Browser Profile is something else).

**Second Window**:
Another OS window that follows the active Project and shows a different one of its workspaces, for a second monitor (`second/SecondWindow.tsx`, `second.rs`). It has the workspaces, layout and Tab Strip on its toolbar, and no sidebar. A workspace is on one OS window at a time: picking the one the other shows swaps the two. Each Project remembers its own (`ws2`). Hotkeys, menus and the toast belong to the **Screen** in use (`"main"` or `"second"`, `shared/screens.ts`), the one last focused or pressed. A Window dragged onto the other Screen moves to its workspace, with its terminal, unsaved text or page as it was. Closing it leaves its Windows on their workspace; quitting with it open opens it again at launch. The main page opens it with `window.open` and draws into it, so both share one JavaScript heap: code that listens on `window` or `document`, or reads the active element, goes through `shared/screens.ts` to reach both. On Wayland a Window can't be dragged across, as no window knows where it is there; send it with its hotkey. Chosen from design/second-window-prototype.html (variant A).
_Avoid_: Secondary window, popup, detached window.

**Shared Workspace**:
Workspace 5 or 6 (`Alt+5`, `Alt+6`; with `Shift` you go there with the focused window, with `Ctrl+Shift` you send it and stay): one pair for the whole app, behind a lock after the project's own 1 to 4. While one is up, switching project leaves it and its Windows as they are, and each project still remembers which of 1 to 4 it was on. A Window on one still belongs to a Project (named in its title bar), which gives it its folder, favourites and Browser Profile; a new one belongs to the active Project. Sent back to 1 to 4, a browser window joins the active Project, keeping its profile, and any other goes back to its own. When a Project is closed its browser windows there pass to another Project (one with a `localhost` page only to a Project on the same host); its other windows close with it. Windows of a locked Environment are not shown. Kept as `shared` in `state.json` (`Shared` in state.ts): tiling, names, order and what each Screen shows. A new project or Worktree comes up on a workspace of its own. A Workflow Node can't name one. Chosen from design/shared-workspaces-prototype.html (variant A).
_Avoid_: Global workspace, locked workspace (a PIN Lock is an Environment's), pinned workspace (Pinned is the sidebar's).

**Workspace Name**:
A name the user gives one of a project's four workspaces or a Shared Workspace (`Space.name`). Clicking the workspace button you are already on turns it into a field: Enter or clicking away saves, Escape cancels, and an empty field, its × or the right-click menu's Clear name clears it. A named button reads `1 api` (number, then name, cut at ~96px); messages, the palette and the empty-workspace note say `workspace 1 · api`. It stays, across restarts and with the workspace empty, until cleared. Not yet on the phone page. Chosen from design/workspace-rename.html (variant A).
_Avoid_: Workspace title, label, tag.

**Window Name**:
A terminal window's own name (`Tab.label`), shown wherever the window is named (`tabName`) instead of its Command's. A click on the name in its title bar, or on its Tab Strip tab while it is focused, turns it into a field: Enter or clicking away saves, Escape cancels, an empty field goes back to the Command's name. A new window of a Command whose switch is on in Settings › Agents › Window names (on for claude and pi unless changed, `settings.nameCommands`) takes the first name of one shared list (`settings.agentNames`, unset is Ada, Grace, Linus…) that no terminal of the project has; with all taken it is numbered, `claude 4` (agentnames.ts). A label only: the window's Command and command stay. The title bar shows the name alone, the Command in its tooltip. Chosen from design/agent-names.html (title B, list A).
_Avoid_: Agent name (an Agent's `name` is its Command's), tab title, nickname.

**Tab Strip**:
The leftmost toolbar group: the active workspace's Windows in tiling order, the focused one underlined, then `+`. A strip tab only focuses a Window that already exists (bringing back a Minimised one), so nothing is created or moved by clicking one; Windows on other workspaces are not listed.
_Avoid_: Tab bar (there is no tab bar), window list, tab buttons.

**Minimised Window**:
A Window taken off the canvas with – or `Alt+N`. It keeps its place in tiling order and its tab in the Tab Strip, dimmed; the tiler, the mono carousel and `Alt+H/J/K/L` skip it. Focusing it in any way (its tab, the palette, `Alt+U`, `Alt+Shift+N`) brings it back. Stored as `min` (when) on the Tab. Chosen from design/minimise.html (variant A, "strip").
_Avoid_: Hidden window, docked, collapsed.

**New Window Menu**:
The popup under the Tab Strip's `+`: one row per Command the project is offered (with its hotkey), in the list's order, then one per panel kind with the key that also opens it (`Alt+B`, `Alt+I`, `Alt+E`, `Alt+C`, `Alt+;`). Issues, Git and Commands open or focus their one-per-project Window rather than adding a second one; the Editor focuses the Editor Window used last.

**Command**:
A terminal app the New Window Menu offers: a name, a shell command (empty = the login shell), a lucide icon, an optional Alt hotkey, a Scope and optional signal sounds. Still `Agent` in code, in `state.json` as `agents` (one ordered list, which is the menu's order), seeded with claude, pi and shell. A command of several lines is a script: its window opens a login shell and types the lines in one after another, once (`typed` on the tab), so a `cd` or `export` carries on and the window ends in whatever the last line runs. Its sounds replace the project's for that signal (any Signal Sound, or off); unset follows the project. A terminal Window (`TabKind` `"term"`) remembers its Command and the command it was launched with, so editing a Command changes only new Windows and deleting one leaves its Windows running. "Send to agent" targets terminals with a command, never a plain shell.
_Avoid_: Agent (in the UI), Terminal kind, profile (a Browser Profile), preset, palette command (a Command Palette entry).

**Scope**:
Which projects offer a Command: everywhere (unset), every project on one Environment (`{ env: host }`), or one project and its Worktrees (`{ project: id }`). A narrower Command of the same name replaces the wider one where both are offered (devbox's `claude` replaces the global one in devbox's projects); names are unique within a scope. Two Commands some project's menu offers together can't share a hotkey; the first in the list keeps it (`scope.ts`).
_Avoid_: Visibility, filter.

**Web App**:
A Command with a URL instead of a command: it opens a browser window at that address, and the window takes its name and icon as a terminal takes its Command's. Same list, menu row, Scope and hotkeys as the other Commands; typing an address in the Commands Window's Command cell makes one. "app" hides the window's address and favourites bars (⋯ in its title bar shows them). The Commands Window offers the project's Favourites as Web Apps to add. Chosen from design/webapps.html (variant A).
_Avoid_: Bookmark, site, browser profile (a Web App can use a Browser Profile, but isn't one).

**Commands Window**:
A canvas Window, one per project, that edits the Command list as a table: icon, name, command or URL (a script folds to its first line until focused), Scope, sounds, hotkey; rows save as you type. Drag a grip (or ↑ / ↓ on a focused grip) to reorder, the copy button or `Ctrl+D` to duplicate. Commands the project isn't offered stay listed, dimmed. Formerly the Agents Window; still `TabKind` `"agents"`, addressed with `Alt+;`. Chosen from design/commands.html (variant A), after design/agents.html (variant B).
_Avoid_: Settings page, preferences.

**Git Window**:
A canvas Window, one per project, that takes the current branch from changes to a merged PR: stage, commit, push, open a PR, merge. New `TabKind` `"git"`, addressed with `Alt+C`. Runs git and gh on the project's host. Chosen from design/git.html (variant B); its diff reads Unified or Split and drills into the Editor Window (design/diff.html, variant A).
_Avoid_: Source control panel, VCS view.

**Branch Menu**:
Under the Git Window's branch chip: switches the active repo's folder to another branch, or makes one. Uncommitted changes come along; only when git refuses does it ask (stash, take along, or a new Worktree), and always when an agent is working in the folder. A branch another Worktree has checked out opens that Worktree, since git checks a branch out only once. The `→ base` chip beside it is the branch's destination, not a switch. Chosen from design/branch-switch-prototype.html (variant A).
_Avoid_: Checkout menu, branch picker.

**Actions Tab**:
The Git Window's other left column, beside Changes: the repo's GitHub Actions **Runs**, all of them or the branch's, and Run workflow for those with `workflow_dispatch`. The picked Run takes the diff pane: its jobs as a graph (from the `needs` in the workflow file at the Run's commit; a plain row when that file isn't here), the picked job's steps, and its log. A failed job shows the lines around its first error, whose `file:line` opens the Editor Window, and Send to agent types them into the project's agent. The tab's icon is the state of the branch's last commit with Runs. Read through `gh api` on the project's host with ETags (`git/actions.rs`, model in `runs.ts`). Chosen from design/git-actions-prototype.html (variant B).
_Avoid_: Pipelines, CI panel, builds; Workflow alone (that is tri-code's own graph, see Workflow).

**Folder of Repos**:
A Project whose folder is not itself a repo but holds nested repos (`folder_repos`, outermost only). One Git Window shows them in an accordion with an active repo; the active repo owns the commit box, commits, PR and push, while the editor finds a file's repo by the longest path prefix. The status line shows one repo as before, several as `n repos · n changed`. Not called a workspace, which is one of the four window spaces.

**Draft** (✦):
Text that a Draft Command writes for the user to edit before it is used: a commit message, a PR title and body, or a Review. Shown tinted until edited; never committed, pushed or posted unseen.

**Draft Command**:
The shell command that writes a Draft, one per kind (commit message, pull request, review), set in Settings › Git and `claude -p` until changed. It gets the prompt on stdin and its stdout is the Draft; it runs in the project folder on the project's host, through the login shell, as an agent's command does.
_Avoid_: Agent (a terminal Command), model, draft agent.

**Context Chip**:
One input a Draft is given, shown under "✦ reads" and switched off with a click: the diff, the linked In Progress issue, the recent commit subjects, CONTEXT.md.

**Review**:
A Draft over the whole branch diff before merging: findings as `fix`, `note` or `ok`, each with a location. "Send to claude" types a finding into the project's agent window, not submitted.

**Page**:
One page of a browser window, with its own native webview so it keeps its state while hidden. Stored on the browser Tab as `pages` and the shown `page`. With two or more, the window's title bar shows them as tabs, unless the window has Side Tabs. A page's Ctrl+click or middle-click opens a background Page after it; `target=_blank` and `window.open` open one and show it; a sized `window.open` (a sign-in popup) is a real OS window instead, so `window.opener` works. A terminal's Ctrl+click adds a Page to the project's last-used browser window.
_Avoid_: Browser tab (a Tab is a canvas window), sub-tab.

**Side Tabs**:
A browser window listing its Pages down its side instead of in the title bar (`Tab.tabsAt` `"side"`, `pagetabs.tsx`). The button left of minimise switches; Settings › Browser › Tabs (`settings.sideTabs`) is the default for new windows. Drawn with the sidebar's rows, tiles, stem and bold border, and by the same Appearance variables. Pinned, it is a column beside the page (`Tab.side` wide, when dragged). Folded (`Tab.tabsFolded`), or in a window under 520px, it is a strip of tiles that opens over the page on hover; the page shows as a picture meanwhile, since HTML can't paint over a webview. Chosen from design/vertical-tabs.html (variant D).
_Avoid_: Vertical tabs (in UI text), tab sidebar.

**Page Group**:
Pages of one browser window kept together under a name and one of eight colours (`Tab.groups`, `Page.group`). Its Pages always sit together, and it goes with its last one. Folding it hides them, except the shown one. A Page opened from a grouped one joins its group. Shown as a folder with smaller rows under it in Side Tabs, and as a coloured pill in the title bar. Tabs are dragged or right-clicked into and out of groups; a tab held on a loose one and dropped there makes a group of the two. A Page or a whole group dragged off its list gets a browser window of its own, or joins the one whose tabs it is dropped on, without loading again; a window goes with its last Page, and one with a single Page can be dragged by its title bar onto another's tabs.
_Avoid_: Tab group (in code and docs; the UI may say it), folder.

**Browser Profile**:
Whose cookies, sign-ins, saved passwords, autofill and history a browser window uses: a name, a lucide avatar and a colour over a webview data folder of its own (`<app_local_data_dir>/profiles/<id>`; on macOS a WKWebView data store). Global, in `state.json` as `profiles`, seeded with Personal (`default`), which keeps the data from before profiles and can't be deleted. A project picks one (`Project.profile`, a Worktree uses its repo's; unset is Settings' default), a window can use another (`Tab.profile`), and a Web App can pin one. Switching a window's profile reopens all its Pages in the new one. The avatar in the nav bar switches it; Settings › Browser names, colours and deletes them, with Save passwords and Autofill forms per profile. WebView2 saves and fills passwords itself; on macOS, whose web view can't, tri-code does (`browser/passwords.rs`): a script in its own WebKit content world reports sign-ins, a bar under the address offers Save, and logins go to the Keychain, one item per profile. Profiles need macOS 14 (the first with separate web view data stores); before that, and on Linux, every window uses the default. Once there are two, browser windows show a band in their profile's colour, and with Page Profiles the shown page's. Chosen from design/browser-profiles.html (variant B).
_Avoid_: Account, session, container, identity.

**Page Profiles**:
A browser window whose Pages each use their own Browser Profile: "Each page" at the top of the avatar menu (`Tab.profileScope` `"page"`; Settings › Browser can make it the default for new windows as `pageProfiles`). The menu then switches the shown Page (`Page.profile`; unset follows the window's), every page tab carries a dot in its profile's colour, and the band and avatar follow the shown Page. A Page opened from another (Ctrl+click, `target=_blank`, `+`) starts in its profile, so a sign-in it begins keeps working. Switching back to "This window" asks first when the pages differ, then reopens them all in the window's profile. Each Page already has its own webview, so nothing else changes. Chosen from design/browser-debug-profile.html.
_Avoid_: Tab profile, container tab.

**Debug Menu**:
The bug button in a browser window's nav bar, shown when Settings › Browser › Show the debug menu is on (`settings.debugMenu`), and the menu it opens for the shown Page (`debugmenu.tsx`, `browser/debug.rs`). Open DevTools (in its own window; F12 in the page works with the menu off) and Hard reload everywhere there are native webviews. On Windows, over WebView2's DevTools protocol: the Page's console errors (a red count on the button, a dot on a background page tab, Send to agent types them into the project's agent window unsent), Disable cache, Throttle (Fast 4G, Slow 3G, Offline), and Clear site data for the Page's origin in its profile; these last as long as the Page's webview. macOS has no such protocol, so it offers DevTools and Hard reload only; Linux pages are iframes and have no menu. Chosen from design/browser-debug-profile.html.
_Avoid_: Dev menu, inspector (in UI text).

**Extension**:
A Chromium extension installed in a Browser Profile (`browser/extensions.rs`, `extensions.tsx`). Windows only. tri-code's own webviews have a data folder of their own there (`app-ui`, `ui_data` in `browser/mod.rs`), so they share neither a browser process nor extensions with Personal (`default`): an extension that could read every page would otherwise reach the app's commands. Installing copies the picked folder to `<profile data folder>/tricode-extensions`, with an `index.json` of what is there; WebView2 keeps the extension in the profile, and a page opening in it puts back any it dropped. Installing one of the same name replaces it, which is how one is updated. The puzzle button in the nav bar lists the shown Page's; pinned ones have their icon beside it (five at most). WebView2 has no toolbar or popups of its own, so a popup is a webview over the page: `extpopup.js` finds the tab it was opened for and answers the extension's "current tab" lookups with it, since the popup would otherwise be told it is the tab itself. WebView2 can't install from a store, so the Add button's download in the Chrome Web Store or Edge Add-ons is stopped and, once the user agrees, `browser/crx.rs` fetches the package, checks its signature against the extension's id and unpacks it. Badges and automatic updates aren't supported; Add again updates one.
_Avoid_: Plugin, add-on.

**Remote Debugging**:
A Browser Profile's DevTools protocol port (`Profile.debugPort`, from 9222 up), so an agent's Playwright or Chrome DevTools MCP can drive its Pages signed in. Windows only, and not offered for Personal (`default`). WebView2 runs one browser process per data folder and refuses a webview with different arguments, so turning it on, off or to another port closes every Page of the profile, waits, and reopens them (`restartProfile`). Listens on 127.0.0.1 only; Settings warns that any local program can then drive those signed-in pages. A green dot on the Debug Menu's button marks a Page agents can reach.
_Avoid_: CDP port (in UI text), debug profile.

**Select element**:
Pointing an agent at part of a Page: an overlay that `src-tauri/src/browser/pick.js` draws inside the page (tri-code's own HTML cannot paint over a native webview). The picked elements and areas, with the user's comment, become text pasted into an agent window with Send or Enter (Shift+Enter is a new line). It is never submitted: the user edits it in the agent and sends it from there. Copy puts the same text on the clipboard instead. Its keys are drawn as tri-code's Keycap, in the colours tri-code passes in, since the page can't use the app's stylesheet. The composer's "→" menu lists the project's agent windows (with their Agent Signal, last message and workspace), the one "send to agent" uses chosen, then New claude and New pi, which start one in the project and paste once it answers the signal probe. With no agent open, new claude is chosen. Text only for now: no screenshot. Chosen from design/select-element-target.html (variant A).
_Agent window_: a terminal that answered the signal probe or reported, has a conversation to resume, or runs claude or pi (`isAgentWindow`). Plain shells and Commands like a dev server or lazygit are not; "send to agent" never types into them. It prefers the focused agent window, then the one last focused or chosen in the project.
_Avoid_: Inspector, element picker (in UI text).

**Download**:
A file a Page saves, always to the user's Downloads folder under a free name (`report (1).pdf`). `src-tauri/src/browser/downloads.rs` reports each one as a `browser-download` event; the browser window lists this run's downloads under a button in its nav row, and the newest shows in a strip under the nav that pushes the page down (HTML can't paint over the webview). On Windows it hooks WebView2 for progress and Cancel, which also hides WebView2's own flyout; on macOS only the start and the end are known.
_Avoid_: Transfer.

**Agent Signal**:
What an agent says it is doing: `working`, `blocked` (needs you), `done` or `error`, reported over OSC 7501 (the Program Status Protocol) and kept on the tab's live state. tri-code answers the probe claude and pi send at startup; they report nothing until it does. A `done` or `error` stays until its window has been on screen in a focused app; `blocked` stays until the agent reports something else. The loudest signal (blocked, then error, then done, then working) marks the project's icon and the workspace number; a project or workspace whose agents are only working shows a spinning ring there. The tab and title bar also show `working`. Their colours are set in Settings › Signals: working is blue, the rest follow the theme. A terminal bell from any other app counts as `blocked`. So does a window a Workflow Run waits on the user in: what its You Node opened, the Workflow window to answer in, or an agent's window that asked first or ended without a result. That lasts until the Run stops waiting.
_Avoid_: Notification (that is the desktop popup), attention, status (a tab's status is its connection).

**Alert**:
What a signal does beyond its badges: the project's sound for it and a desktop notification. When to alert is "away" (only while you aren't looking at that window), "always" or "badge only". App-wide settings sit behind the bell in the status line (`app.notify`); a project overrides any of them in Appearance › Signals (`project.notify`), and Do not disturb makes every project badge only.
_Avoid_: Notification settings, ping.

**Signal Sound**:
What an Alert plays, picked per signal from three groups (SoundSelect.tsx): tri-code's built-ins (synthesized, no files: chime, ping, soft, bubble, knock), the system's alert sounds (`system:<name>`, read by appearance/syssounds.rs from `~/Library/Sounds`, `/Library/Sounds` and `/System/Library/Sounds` on macOS, `%WINDIR%\Media` on Windows, the freedesktop theme on Linux), and **My sounds** (`mine:<id>`): audio files of up to 2 MB uploaded once and usable by every project and Command, kept in `app.notify.mine` with the files as `my_<id>` beside the backgrounds (appearance/bg.rs), and exported with Preferences. "Upload a sound…" in any picker adds to My sounds. Removing one sends the signals that played it back to their defaults; a missing one plays the app-wide sound. A project's own upload from before My sounds (`"custom"`) still plays. A system sound this machine lacks (a configuration from another OS) stays listed and is silent. Chosen from the "Signal Sounds" design (variant B).
_Avoid_: Custom sound (that is the old per-project upload), ringtone.

**Remote Control**:
The agents on your phone. Turned on in Settings › Remote, it serves a phone page from tri-code itself (`phone/mod.rs`). How a phone reaches it is picked there (**Reach**): **Tailscale** (the default) listens on `127.0.0.1` and puts it on the tailnet with `tailscale serve` at `https://<machine>.<tailnet>.ts.net:<tailnet port>`; **Local network** listens on every interface over plain HTTP at this computer's LAN address, with no Phone Push (Web Push needs HTTPS) and an iPhone pairing in Safari; **Only this computer** listens on `127.0.0.1` for a tunnel or reverse proxy of the user's own, whose address can be given for the pair link. The port (7520) and tailnet port (7443) can be changed for when one is taken. They are kept in `phone.json` beside the pairings, and a change while it serves starts it again at the new address, where a phone pairs once more. The phone opens on the sidebar: what needs you (every window that is blocked or stopped with an error, with how long ago), the pinned projects, then each Environment's projects with their Worktrees and their loudest Agent Signal; a locked Environment shows only its name. A project opens on its workspaces (the desktop's by default) with each window as a tile: a terminal's tile shows the last lines of its screen (read from the desktop's terminal every 1.5s while a phone is connected), other windows what they show (a browser's address, an editor's file). Any terminal (an agent, a shell, a Command) opens live with quick keys and a line to type into. A Git window opens on its changes (staged, then the rest, per nested repo in a folder of repos) and each file's diff; an Editor window on its open files and the project's folders to browse, each file read-only. The other kinds are only named there for now. A project's **+** opens a new window on the workspace shown: a shell first, then the project's commands and web apps (a web app's browser window stays on the desktop). What the phone asks beyond terminals goes through the desktop (`phoneask.ts`), so ssh projects work the same, and only paths under the project's folders are read. On a tablet (760px and wider) the sidebar stays on the left beside the project or terminal. The page draws itself as the desktop does (its tokens, sidebar rows and tiles, Environment icons, window bars with their state, the toolbar's workspace buttons, git rows, keycaps), sized for touch, and follows the desktop's theme and keycap colour from Settings › Appearance, with the accent of the project on screen. While a phone watches a terminal, its PTY takes the phone's size; the desktop window gets its size back when the last phone stops watching. Stays on across restarts until turned off. Chosen from design/remote-control.html (connection A, desktop B, phone list A); the phone page's shape from design/remote-view.html (variant B).
_Avoid_: Remote (that is an ssh Environment), mobile app, web UI.

**Paired Phone**:
A browser that paired with a six-character code from Settings › Remote (QR code or typed, valid ten minutes) and holds a device token; tri-code keeps only the token's hash, in `phone.json` beside its VAPID key. On an iPhone the Home Screen app pairs on first launch, since it doesn't share storage with Safari. Forget revokes it and closes its socket.

**Phone Push**:
A Web Push of an Alert to every Paired Phone that allowed notifications, sent straight to the phone's push service (Apple's, Google's), encrypted for it and signed with the VAPID key. It goes out whenever the desktop alerts, so it follows the project's Alert setting and Do not disturb, and covers needs input, done and errors unless Settings › Remote unticks some. A tap opens that agent's terminal.
_Avoid_: Notification (that is the desktop popup).

**Feedback**:
A bug report or idea for tri-code itself, written in the popover behind the status line's speech bubble (or "Report a bug or suggest a feature" in the Command Palette). It becomes an issue on tri-code's GitHub repo, filed with the local `gh` login and labelled `bug` or `enhancement` when GitHub allows; without gh, GitHub's new-issue form opens prefilled. The version and OS go with it unless clicked off. Chosen from design/support-widget.html (variant A).
_Avoid_: Support ticket, bug reporter.

**Worktree**:
Another checkout of a project's repo on its own branch, made with `git worktree add` in a folder next to the repo (`<repo>.worktrees/<branch>`) on the project's host. In tri-code it is a Project with a `parent` (the repo's project), a `branch` and maybe an `issue` Slug-ID: it has its own windows, workspaces, accent and Agent Signals, and takes its repo's icon, background, Alert settings and Dev Directory. The sidebar lists every checkout under the repo's row, the repo's own folder first; the collapsed rail stacks a small tile per checkout under the project tile (an issue number, or the branch's first letters). The one row you are in has a bold border, open or collapsed, which slides to the next on a switch; its pinned copy and its repo's row are only tinted. Chosen from design/active-place-prototype.html (variant E). `Alt+Shift+W` makes one. A new branch starts with the repo's **branch prefix** (`waldo/`), the start of the dialog's name field, saved on the repo's project (`branchPrefix`) when you press Create; an existing branch is checked out as it is, and Start next feature uses the prefix too. The folder and the sidebar label leave the prefix out (`waldo/fix-sync` lives in `<repo>.worktrees/fix-sync` and reads `fix-sync`); the tooltip shows the whole branch. Chosen from design/worktree-prefix.html (variant A). The dialog's **Setup** is a script run once in the new checkout, in a window of its own (kept per repo as `setup` on the repo's project, so the next one starts with it), and **and open** picks the Commands to open beside it; they all start together. `{repo}`, `{worktree}` and `{branch}` in it become the project's folder, the new checkout's and the branch. Its lines run as one command that stops at the first failure: the window closes when it succeeds (`Tab.once`), and a failure leaves a shell in the new checkout. On Windows it runs in PowerShell, so `cp`, `mv` and `rm` work as on a Mac (setup.ts). Chosen from design/worktrees.html (variant A, "stack" rail); setup from design/worktree-commands.html (variant D). **and copy** lists the repo's ignored files that its own folder has and a new checkout won't (`.env*`, `*.db` / `*.sqlite`, `.dev/*.conf.json`, CSV, Parquet and other data files, anything in a `data/` folder; never inside `node_modules`, `target`, `dist` or other build folders) as chips with a search, and copies the ticked ones in before the setup runs (git/ignored.rs). The ticks are kept per repo as `copyIgnored` (the ticked files and the ones listed then): the first time `.env*` and `.dev` config start ticked, and later a new `.env*` starts ticked and any other new file doesn't. An agent's `create_worktree` copies the same ones. To the right of the form, the dialog lists what Create will do, step by step. Chosen from design/worktree-gitignore.html (variant B).
A Worktree or a project can be **Pinned**: it then also shows in the Pinned list at the top of the sidebar, above every Environment, a Worktree with its repo's name (and Environment, when remote) after its label, a project with its icon and its branch; a pinned Worktree's row in the repo's list keeps a pin. Pinning is from a Worktree row's pin button, the right-click menu of any project or Worktree row, or the Command Palette; removing or finishing it drops the pin. Stored as `pinned` (project ids, in pin order) in `state.json`. A pinned one on a locked Environment stays in the list, dimmed, and opens the PIN pad. The project right-click menu also has New worktree, Appearance and Open folder location (Reveal in Finder on a Mac; local projects only), so the collapsed rail can reach them; a Worktree's has Open folder location too. Chosen from design/worktree-pins.html (variant A).
An agent can ask for one with `create_worktree` (mcp/README.md): tri-code makes it in a git repo with the repo's saved setup and moves the agent's window there. Claude keeps running and changes folder itself; pi is restarted there when its turn ends, on a fork of its conversation. The view follows only if that project was on screen.
_Avoid_: Branch (a Worktree is on one, but switching branch is not what it does), sub-project, workspace (that is the Alt+1–4 canvas).

**Folder Copy**:
A Worktree of a folder that isn't a git repo (several repos side by side, or no git at all): the folder copied to the same `<folder>.worktrees/<branch>`, so it looks and works like any other Worktree. Each repo nested in the folder is left out of the copy and added back as a git worktree on the branch; `node_modules`, `target`, `.venv` and other build folders are skipped. A snapshot of the other files is kept beside it (`.<branch>.copy.json`). **Finish** (its ×) copies what changed outside git back to the folder, asks which side wins for a file changed in both, removes the nested worktrees (keeping a branch that isn't merged) and deletes the copy. In the sidebar the folder's own row reads `base`. Stored as `copy: { repos }` on the Worktree. The Worktree's **label** (sidebar row, tile, tooltip, Finish) is its `title` when the user set one (a name you gave it, shown with ◆), else the branch its nested repos are on (the most of them; `≠` when they differ), else the folder's name when it has no repos. Start next feature branches every clean nested repo from `origin/<default>`. Chosen from design/folder-worktrees.html; see ADR 0003.
_Avoid_: Clone, snapshot, sandbox.

**Sandboxed Worktree**:
A Worktree whose claude runs in a Docker Sandbox (`sbx`; claude only for now, by its program; pi runs on this machine): a microVM of its own that sees the checkout, the repo's `.git` and the folders Settings › Sandbox adds, and nothing else of this machine. Shells, the setup and the other Commands stay on this machine, so dev servers, browser windows and the Docker Window work as before. New worktree's **Sandbox** toggle is all there is to it (on by default once sbx is set up; Create never falls back to an unsandboxed worktree while sbx is being checked). The worktree's `.git` pointer is made relative, since the absolute `C:/...` git writes means nothing in the VM's Linux. The sandbox, named `tri-<repo>-<folder>` and kept as `sandbox` on the Worktree, is then made in the background (a download that breaks off is carried on, up to ten tries) and prepared: git's name, email and line endings as here, Python's environment in the VM (`UV_PROJECT_ENVIRONMENT`), Node 22, bun, Rust or Go when the project has their files. Agent windows show those steps and start once it is ready (Enter tries again after a failure); a removed sandbox is made again the same way. Each agent runs in a bash login shell in it (`sbx exec`, sbx.rs passes the arguments with no shell between). Agents' conversations and hooks live in the VM, so there is no resume and, for now, no Agent Signal. Removing the Worktree removes the sandbox first.
A preview feature, off by default: Settings › Preview turns it on, which adds New worktree's toggle and the Sandbox page. Off, it is hidden everywhere (toggle, Settings page, shields, the Docker Window's sandboxes) and a Worktree that has a sandbox runs claude on its host as if it had none; its `sandbox` is kept, so turning the preview on again brings it back. Removing such a Worktree still removes its sandbox, quietly.
A copy of a folder with repos nested in it is sandboxed the same way: the sandbox mounts each nested repo's `.git` instead of the folder's, each nested worktree's pointer is made relative, the prepare step also looks one folder down for the project's files, and finishing the copy removes the sandbox before the nested worktrees.
An ssh Environment's projects are sandboxed by the sbx installed on that host, not this machine's: every sbx call goes over ssh to its login shell, and each host has its own sign-in, keys, network rules, templates and sandboxes (Settings › Sandbox has a host picker). An agent there runs as `sbx exec` inside the tab's shpool or tmux session, so it outlives a disconnect like any remote agent; the host's other terminals find the `claude` launcher in `~/.local/share/tri-code/sbx-shims`, written there when the sandbox is readied. The host needs hardware virtualization for sbx's VMs.
The Worktree's other terminals (shells, the shell an agent leaves when it quits) run here but have a `claude` launcher first on PATH (`sbx-shims/` in the app's data folder, with `TRI_SANDBOX` and `TRI_SBX` set), so claude typed in any of them runs in the sandbox too, with its arguments, from the workspace's root.
A stopped sandbox (after a restart, or stopped in the Docker Window) is started by every agent window that needs it, before the agent runs (`[sandbox] starting the sandbox…`), and a removed one is made again. A terminal of a Sandboxed Worktree has a shield left of its – ▢ ×: green while its agent runs in the sandbox, faint on the others (claude typed there runs in it). At launch, before any terminal starts, a Worktree whose `sandbox` is missing takes back the tri-code sandbox whose workspace is its folder.
**Agent sign-in** (Settings › Sandbox), set up once: sbx's own Claude OAuth. Sign in with Claude makes a sandbox with no folder mounted (`tri-signin`) and runs claude in it, where /login is caught by sbx's proxy: the real tokens stay with sbx on this machine (its `anthropic` secret, refreshed there), and every sandbox made after that gets stand-ins in `~/.claude/.credentials.json` (the claude kit's credential). An Anthropic API key under Keys works the same way. Both are bound when a sandbox is made, so older ones still ask. gh and git pushes use this machine's gh login (`sbx secret set github --command 'gh auth token'`). The prepare step also marks the worktree trusted in the sandbox's claude.
**Sandbox template**: a repo's first sandbox that had tools installed is stopped and saved (`sbx template save`) as `tri-template/<repo>:latest`; the repo's next sandboxes are made from it (`--pull never -t`) and start with those tools. Settings › Sandbox lists them; removing one has it built again.
_Avoid_: Container, VM (in UI text), jail.

**Leftover**:
Something tri-code started that outlived its window and still holds a place: a **ghost terminal** (a terminal-host session no tab has), a **stray process** (a program in a project's folder whose parent is gone, like a dev server an agent backgrounded), a **remote session** (a `tri-*` shpool or tmux session on an ssh host no tab has), a **leftover checkout** (a folder in `<repo>.worktrees/` git no longer lists, what a removal that couldn't finish leaves) or a **prunable entry** (a worktree git lists whose folder is gone, holding its branch). A row it holds shows a count (click for the list); a leftover checkout is a dashed row under its repo with a ×; the status line shows `N left behind` while there are any, for every project and host. Read when the app gains focus and after a window closes, at most every 30s (`leftovers.ts`, `leftovers.rs`). Remove worktree reads its folder fresh, lists what will end with it, ends it, and names a program that isn't tri-code's (an editor) without ending it; if the folder still can't be deleted, it names what has it open and offers to end that and try again. Only what tri-code started, or what sits in a project's folder with its parent gone, is ever listed. Remote stray processes are not looked for yet. Chosen from design/orphans.html (variant B).
_Avoid_: Orphan, zombie (in UI text).

**Favourite**:
A page a project keeps for its browser windows: a URL and a name, in `state.json` under the project (`favs`). The star in a browser's address field (or `Ctrl+D`) adds one; they show on the bar under the address and as tiles on a blank browser window. Per project, not global, since each project has its own dev server and tracker.
_Avoid_: Bookmark.

**History**:
The pages a Browser Profile's browser windows opened: address, title, icon, count, last visit and the projects it was opened in, one entry per address, for 90 days and at most 5000. One file per profile, `<app_local_data_dir>/history/<id>.json` (`browser/history.rs`, `history.ts`), erased with the profile's data. A `localhost` or `file:` address is kept with its host, and only offered in projects on that host. The address field suggests Favourites and History as you type and finishes the address one step at a time (`histmatch.ts`); since HTML can't paint over the webview, the list shows over a picture of the page. The clock in the nav row (Ctrl+H; Cmd+Y on a Mac) shows it in place of the page, to search, remove from or clear. Settings › Browser › Keep history turns it off. Chosen from design/browser-history.html (variant A).
_Avoid_: Recents, visited list.

**Database Window**:
A canvas Window, one per Connection, for browsing, querying and editing a project's database: a schema tree and Data, Query and Structure views. New `TabKind` `"db"`. Plain HTML; `Alt+Shift+D` addresses the most recent. Postgres, MySQL, SQLite (local projects only) and MongoDB. See ADR 0004. It also opens a Spreadsheet File. MySQL and MariaDB are one Connection kind, `mysql`; the server's version says which, and the chip then reads MARIADB. Chosen from design/mysql-connection.html (variant A).
_Avoid_: DB client, db viewer, studio.

**Spreadsheet File**:
A CSV or TSV file, or an Excel / OpenDocument workbook (`.xlsx`, `.xlsm`, `.xlsb`, `.xls`, `.ods`), shown as tables. In the Editor Window a CSV opens in **Table** mode beside Source and Diff: the grid is a view of the text buffer (`csv.ts`), so a cell edit replaces just that field and saving, Diff, undo and the modified dot work as for any edit. A workbook opens as read-only sheets with a tab per sheet. **Open in Database ↗** opens a Database Window on the file (`db` is `sheet:<path>`, never saved to `databases.json`): Rust reads it on the project's host, so ssh projects work, and loads it into an in-memory SQLite, one table per CSV or sheet, with column types guessed from the cells (`db/sheet.rs`). There a CSV's Apply writes the file back with its own delimiter, line endings and BOM, untouched rows byte for byte, after checking its Stamp; Query runs on the copy and saves nothing. Workbooks stay read-only: writing one back would lose its formatting and formulas. Files up to 50 MB. Chosen from design/csv-xlsx.html (variant C).
_Avoid_: Spreadsheet connection, data file, import (nothing is imported: the file stays the source).

**Connection**:
A saved database target of a project, in `.dev/databases.json` (written only by tri-code): a name, a kind (`postgres`, `sqlite`, `mongo`), a target (a `.env` variable, or a URL whose password lives in `~/.tri-code/secrets/databases.json` on the host), `via` (`direct`, or `host` for an ssh tunnel), `readOnly` and an optional `prod` tag. Opening one makes a Session.
_Avoid_: Datasource, database (the Connection points at one).

**Docker Window**:
A canvas Window, one per project, for what is running on the project's host: containers and their ports over one log pane. Picking a stack follows its compose logs (chips show or hide each service), picking a container follows its own. New `TabKind` `"docker"`, addressed with `Alt+Y`. Runs the `docker` CLI on the project's host, so an ssh Environment works the same way; `docker events` keeps the list live. Each container and stack can be started and stopped; stopping one that isn't the project's asks first. Running containers list first and stopped ones last, within a stack and across stacks, after the project's own. A search over the list matches name, stack, image, state or port, and only narrows the rows: the selection and its logs stay. A Sandboxed Worktree's sandbox is listed too, as a group under a shield: its state with start and stop for the sandbox, and the containers its own Docker runs (an agent's `docker compose`), read, followed and started or stopped through `sbx exec <sandbox> docker`, and polled every 10 s since it has no events here. All on host lists every sandbox. A stopped sandbox isn't asked, which would start it. A port published inside one is the VM's, so its chip only says how to publish it (`sbx ports`). No docker on this machine still shows the sandboxes. Chosen from design/docker.html (variant A).
_Avoid_: Docker dashboard, container view.

**Monitor Window**:
A canvas Window, one per project, showing what the project's host is doing, in the manner of btop: CPU (total history and each core), memory and swap, network, and disks, over a live list of every process. New `TabKind` `"monitor"`, addressed with `Alt+M`. This machine is read through sysinfo. An ssh Environment is read from `/proc` (so it must be Linux) over one ssh connection that prints a sample each interval (1, 2 or 5 s; pausable). The list is a tree or flat, sorts by any column, and "This project" narrows it to processes in the project's folder (the same test Leftovers uses) plus what they started. Ending a process asks once in a strip under the list, then ends it with everything it started. That is TERM, then KILL for what's left (`taskkill /T /F` on Windows), and only if the pid still belongs to the same process. tri-code itself, its terminal host, the ssh feeding the window and init or the OS's own processes aren't offered. Chosen from design/monitor.html (variant A).
_Avoid_: Task manager, system monitor, top (in UI text).

**News Window**:
A canvas Window, one per project, for reading Feeds: the Feeds by topic on the left, their headlines (newest first, each with its picture) in the middle, and the picked item's text with its pictures on the right. New `TabKind` `"news"`, addressed with `Alt+?` (Alt+Shift+/; Alt+. is More gap). Opening an article puts it in the project's browser window (as a terminal link does); Ctrl+click sends it to the system browser. Feeds are fetched by tri-code (not the webview, so no CORS) when a News Window opens and every 15 minutes while one is, with ETag / Last-Modified so an unchanged feed costs one 304. Items (at most 150 per Feed) and read marks are kept in `news.json` in the app data folder, so the window reads offline. Narrower than 760px it shows the list or the item, with the Feeds as a strip. Chosen from design/rss-feed.html (variant A).
_Avoid_: RSS reader, news feed (in UI text).

**WhatsApp Window**:
A canvas Window, one per project, for the user's own WhatsApp chats: the chats (pinned first, then the newest) beside the open conversation. New `TabKind` `"whatsapp"`, addressed with `Alt+Shift+C`. Every project's window shows the same WhatsApp Accounts, each linked as one of its devices as WhatsApp Web is, by a QR code or a code typed on the phone. The client is `whatsapp-rust`, which is unofficial, so the linking screen warns that WhatsApp may suspend a number that uses one. They connect when a WhatsApp Window first opens and stay connected until tri-code quits. Clicking the quote in a reply goes to the original, further back or in another chat, when it is kept here. A message can be reacted to with any emoji. In a group, mentions show names, typing @ offers the members, and a member's tag ("Treasurer") is beside their name. The user's own text can be edited for 15 minutes and deleted for everyone for 60 hours (a group's admins can delete anyone's); any message can be deleted for the user alone, starred, or pinned over the chat for everyone. Polls and events can be answered and asked, and a voice note recorded: the webview's WebM is rewrapped as Ogg (voice.ts), and playing one tells its sender. Missed calls are listed in the chat. Pinning, muting, archiving and marking a chat unread go to the user's other devices. While the user is at a chat they show as online, which WhatsApp asks before it tells who else is online or typing; "Show when I'm online and typing" in the accounts dialog turns both off. Sending is always the user's own act: a message, its reply, reactions and files go out only from the window, and text typed offline waits and goes out in order. "Send to agent" types messages, quoted, into an agent without sending; "Make an issue" opens New Issue filled in. Each account's chats are kept in its own `chats.db` in the app's local data, as the client keeps only its keys (`session.db`); photos and files are fetched when shown and never kept. Unlinking an account deletes both. Narrower than 640px it shows the chats or the conversation. Left out of a build made without the `whatsapp` Cargo feature. Chosen from design/whatsapp.html (variant A).

**WhatsApp Account**:
One linked phone number, with a name, a lucide icon and a colour (a theme colour or any other), kept in `whatsapp/accounts.json`. The chats of every account are in one list, pinned first and then the newest; with more than one, each chat is marked with its account, buttons over the list show just one, and the message box says which number it sends from. The first account's files are in `whatsapp/` itself, the others' in `whatsapp/<id>/`. The window addresses a chat with its account in front (`<id>/<jid>`), as one person can be in two. A number can be linked once. An account whose linking was never finished is dropped. Chosen from design/whatsapp-accounts.html (variant B).

**Hidden Messages**:
A WhatsApp Account set to Hide messages lists who wrote and when, with "Message hidden" for the text, and opening one of its chats asks for the PIN (4–8 digits, one for all accounts). The PIN shows every hidden account's messages until the window has gone unused for the chosen minutes (5 unless changed), the user locks it, or tri-code quits. The backend refuses the messages while locked, so the window never has them. Alerts for such an account never carry the text, locked or not. Five wrong PINs bring a 30 second wait. A forgotten PIN means unlinking the account. It is a gate in tri-code: `chats.db` isn't encrypted.
_Avoid_: PIN Lock (an Environment's), locked chat (WhatsApp's own, which are never listed here).
_Avoid_: Messenger, chat window, inbox.

**Calculator Window**:
A canvas Window, one per project, holding the project's Tape. New `TabKind` `"calc"`, addressed with `Alt+=`. The Tape is a CodeMirror editor with its own highlighting: numbers, names (green where defined and where used), functions, keywords, comments, and a name nothing above defines in red. Each line's answer is in a gutter on the right, and clicking one copies it. Names complete as you type (Tab takes one; Enter is always a new line). Chosen from design/calculator.html (variant B).
_Avoid_: Calc, notepad.

**Tape**:
A Calculator Window's text: sums one per line, each worked out against the lines above it (calcdata.ts, no `eval`). `name = expr` names an answer for the lines below; `ans` is the answer above; `sum` / `total` adds the answers since the last blank line; `… in hex|bin|oct|dec` changes how a line's answer is shown and copied; `//` starts a comment. `%` is percent unless an operand follows it, when it is modulo (`10 % 3`). Kept on the project in `state.json` (`calc`), so it outlives the window; a new project's starts with a sample, and clearing it can be undone.
_Avoid_: Sheet, history.

**Feed**:
An RSS, Atom or JSON Feed address the News Window reads, with a name and a topic. The topics are the user's, edited in Settings › News (`state.json` `newsTopics`; unset is World, Local, Tech, Business, Science, Other): renaming one moves its Feeds with it, removing one moves them to the first topic left. App-wide, in `state.json` as `feeds`. There are none to start with: a News Window with no Feeds opens on adding one. Adding a site's address instead of a feed's finds the feed its page offers. A Feed's icon is found once and remembered on it: the feed's own `<icon>`, else the best `<link rel="icon">` on its site's home page (nearest 64px; apple-touch-icon and SVG count), else the site's `/favicon.ico`, else its RSS logo, else its letter. When the remembered icon stops loading, it is looked for again. An item's picture is its Media RSS thumbnail or content, else an image enclosure, else the first real `<img>` in its text (tracking pixels and feed badges skipped). Pictures load without a referrer.
_Avoid_: Subscription, channel, source.

**Stack**:
The containers of one compose project (its `com.docker.compose.project` label). A stack is the project's when its `com.docker.compose.project.working_dir` is the project's folder or under it, so each Worktree has its own; "All on host" adds every other stack and the containers compose didn't start. Unticking Show stopped hides clean exits (0 or 143: a finished migration, `docker compose stop`); any other exit always shows.
_Avoid_: Compose group, service group.

**Port Chip**:
A container's port in the Docker Window. A published port opens a Page, or copies its address when the container's port is known not to speak HTTP (Postgres, Redis and the like). On an ssh Environment the first click opens an `ssh -L` tunnel, which lasts until the window closes. A dashed chip is exposed only inside the Docker network and does nothing.

**Remote Tunnel**:
How a browser window in a project on an ssh Environment reaches that host: there `localhost:5173` (or `127.0.0.1`, `0.0.0.0`) is the remote's port, and a `file:///…` address the remote's file (`file:///~/…` under its home). Each opens a Forward (`browser/forward.rs`): an `ssh -L` tunnel to the port, on the same port here when it is free so the origin stays `localhost:5173` (cookies, hot reload, sign-in redirects), else on a free one; or, for a file, `python3 -m http.server` started on the remote in the project's folder (the file's own folder when it is outside the project) and tunnelled the same way. One Forward per host and target, shared by every page using it. The page keeps the remote address, so the address bar, Favourites and a restart see that; the webview loads the local one (`tunnelmap.ts`). A chip at the start of the address field names the Environment and opens a popover (ports, state, Copy local address, Reconnect). While a Forward opens for the first time, or after it failed ("nothing is listening"), the window shows that in place of the page and retries every few seconds; a dropped one reconnects on its old port with a bar over the page, then reloads it. A Forward no page uses closes 30 s later. `Alt+Enter` in the address field opens an address on this machine instead (`here` on the Page, chip "this machine"). A new tab lists what of the user's listens on the remote (`ss`, or `lsof` on macOS) and the project's HTML files (in a local project, what listens on this machine: `lsof`/`ss`, or `netstat` on Windows, for processes in the login session); a remote terminal's Ctrl+click, the Editor's Open ↗ on an HTML file and Open in system browser go through the same tunnels. Chosen from design/remote-tunnels.html.
_Avoid_: Port forward (in UI text), proxy.

**Pending Edit**:
A cell change, new row or deleted row in a Database Window that is staged and highlighted but not written. Every table's are listed in the Changes Tray and applied together in one transaction (MongoDB: in order, stopping at the first refusal); a row is found by its primary key, `rowid` or `_id`, and an edit fails if the cell changed underneath. `Ctrl+S` shows the statements first, and a prod Connection always does. Table and column changes are not Pending Edits: their dialogs run at once.
_Avoid_: Draft, unsaved change.

**Changes Tray**:
The list of a Database Window's Pending Edits beside the Data grid, by table, each with its old and new values (or its SQL) and a button to take it back. It warns before Apply about what the database will likely refuse: a required column left empty, or rows still pointing at a deleted one, which it can stage for deletion too. In a narrow window it sits under the grid and shows only when it has something to list. Chosen from design/database-editing-prototype.html (variant C).
_Avoid_: Staging area, diff.

**Workflow**:
A graph of Nodes joined by arrows (model in `workflow.ts`), kept beside `state.json` (`workflows.rs`). A project has its own Workflows (`workflows/projects/<repo-id>/<name>.json`, shared by its Worktrees), each adapted from a Workflow Template or made blank. An arrow is either next (on pass) or on fail (back to an earlier Node, at most `max` times). A Run starts by its Trigger, and usually makes a Worktree first with a Worktree Node. Git stays with the user: a Workflow ends on a You Node that opens the Git Window. Chosen from design/workflow-nodes.html (graph, variable menu A); the first attempt is kept on branch `archive/workflow-v1`.
_Avoid_: Pipeline, automation, recipe.

**Workflow Template**:
An app-wide Workflow (`workflows/<name>.json`) that projects copy and then adapt: the agent, the page a You Node opens (a project favourite or local port is only offered in a project's copy), commands. A copy notes its `template` but is its own from then on: later changes to the Template don't reach it. A project's Workflow can be saved back as a new Template. Templates don't run; a project's Workflows do.
_Avoid_: Preset, blueprint.

**Node**:
One step of a Workflow: a Shell Node runs a command, an Agent Node sends a prompt to an agent (a new window, or continuing an earlier Agent Node's), a You Node waits for the user to approve or request changes, a Worktree Node makes a Worktree. Each gives later Nodes Variables: Shell `output`, `exit`; You `choice`, `comment`; Agent `status` plus its Returns, the JSON fields it hands back (with the `workflow_return` tool, or a ```json block at the end of its turn); Worktree `path`, `branch`. `status: "done"` passes an Agent Node. A Node that opens a window can name the workspace it opens on (`workspace`, 1 to 4, in the project it runs in), which opens it there without going there; unset is the active one. When a You Node waits, a pop-up and the run card open what it asks about, and the pop-up opens the approval; an agent that asks something first or ends without a result gets a pop-up too. Chosen from design/workflow-windows.html (1 A and B, 2 B).
_Avoid_: Step, task, job.

**Worktree Node**:
A Node that makes a Worktree of the Run's repo, on a branch made from its text (`{{input.issue.id}}` by default) with the repo's prefix, and runs its setup script; it passes once the setup has. Every Node after it runs in that Worktree: its shells, agents and the windows a You Node opens. A Run makes at most one.
_Avoid_: Checkout node, branch node.

**Trigger**:
How a Workflow's Runs start: from an issue (Run on issue in the Workflow window, or Run workflow on an issue in the Issues Window), which gives it `input.issue.id`, `title`, `body` and `url`; or by hand (Run), with no Variables to start with.
_Avoid_: Event, hook, input.

**Run**:
One go of a project's Workflow (`wfrun.ts`), shown on its graph and in the run card of the Workflow window, where a You Node waits for an answer. A Node with no readable outcome (an agent that ended its turn without a result) can be passed or failed by hand there. Runs last while the app does; they aren't saved yet. Debug in the Workflow window opens a drawer with the Run's Tries and Check setup (which looks for missing programs and agent setup, starting none of them). Retry from here carries an ended Run on from a Node with the Workflow as it is now, if every Node before it passed. Test this node is a Run of one Node, with typed Variables. Chosen from design/workflow-debug.html (variant A).
_Avoid_: Execution, job.

**Try**:
One go of one Node in a Run (`wfdebug.ts`): the folder, its text with Variables filled in, its output, what it gave back, and hints on what to fix. A Node that runs again gets another Try; earlier ones are kept. Copy report gives them all as text, with what looks like a secret hidden.
_Avoid_: Attempt, log entry.

**Variable**:
`{{node.field}}` or `{{input.issue.field}}` in a Node's text, shown in the inspector as a chip and picked from a menu of what the Nodes before it give, never typed. One that no earlier Node gives is a problem and the run won't start.
**Saved Query**:
A Query view text kept by name for one Connection, in `.dev/databases.json` beside the Connections (`queries`: id, Connection id, name, text) and removed with its Connection. They list above the tables in the Database Window's tree; a click puts one in the editor and runs it, landing on its rows in Data (asking first if the editor has unsaved text, and on a prod Connection before anything that writes); clicking the open one again shows its rows without running it. Right-click offers Run, Edit, Rename and Delete; a double-click renames. `Ctrl+S` saves over the open one, or asks a name for a new one; Save as… copies it. A dot marks unsaved edits. Chosen from design/query-save-export.html (variant A).
_Avoid_: Snippet, favourite query, bookmark.

**Query Result**:
What a Query view run returns: every row (no 500-row cap), held by the Session in Rust up to 256 MB of cells, past which the statement is cancelled and the result says it stopped. The window is sent 500 rows at a time as the grid scrolls to its end. Run lands on the Data view, which then shows the Query Result in place of the picked table (with Edit query and Back to the table); the Query view shows the same result under the editor. Picking a table in the tree shows its rows again. Export CSV writes the held rows (all, or the loaded ones) to a file picked here, or copies the loaded ones; it never runs the query again, so a statement that writes can't run twice. Cells go whole into the CSV (the grid's 64 KB cut is for display only): NULL is empty, a Mongo ObjectId or date its value, other nested values JSON. Chosen from design/query-save-export.html (variant A).
_Avoid_: Result page (a page is the Data view's).
