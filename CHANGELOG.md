# Changelog

Each release's section becomes its GitHub Release notes, and tri-code shows this file in the About dialog. Add a `## <version>` section above the newest one before tagging.

## 0.2.7 — 2026-12-31

- Browser windows can list their tabs down the side instead of across the title bar. The button left of minimise switches a window, and Settings › Browser › Tabs sets it for new ones. Folded, or in a narrow window, the tabs are a strip that opens over the page when you point at it. ([#117](https://github.com/WaldoJoubert-GH/tri-code/pull/117))
- Browser tabs can be grouped under a name and a colour: right-click a tab, or hold one over another and drop it there. A group can be folded, and its tabs stay together. ([#117](https://github.com/WaldoJoubert-GH/tri-code/pull/117))
- Drag a browser tab or a whole group out of its window to give it a window of its own, or onto another browser window's tabs to move it there. The page doesn't reload. ([#117](https://github.com/WaldoJoubert-GH/tri-code/pull/117))
- A project's background can be a GIF, an MP4 or WebM video (up to 500 MB), or a Wallpaper Engine video wallpaper, picked by its `project.json`. It plays without sound while tri-code is in front; Playback in the project's appearance changes that to Always or Paused. With Motion reduced it stays still unless you choose otherwise. Settings › Backup leaves background videos out of the exported file.

## 0.2.6 — 2026-12-29

- The WhatsApp Window (`Alt+Shift+C`) shows your own chats beside your work, linked to your phone like WhatsApp Web. Reply, react, mention people, edit, delete, star and pin messages, send files, voice notes, polls and events, type a message into an agent's prompt or turn it into an issue. Several accounts share one list, and an account can hide its messages behind a PIN. It uses an unofficial client, and WhatsApp may suspend a number that uses one, so try it with a spare number first. ([#114](https://github.com/WaldoJoubert-GH/tri-code/pull/114))
- Extensions in browser windows (Windows): the Add button in the Chrome Web Store and Edge Add-ons installs one, and the puzzle button in the nav bar pins, turns off or removes it, or installs an unpacked one from its folder. Pinned ones show their icon in the bar and open their popup there. Each browser profile has its own. On Windows tri-code's own interface now keeps its data apart from Personal's pages, so extensions there can't reach it; Personal's sign-ins stay.
- Links that open in a new tab work with a plain click in browser windows; many did nothing unless you Ctrl+clicked them. On Windows so do sites that open an empty tab first and give it its address after.
- The project or worktree you are in has a bold border in the sidebar, open or collapsed. It slides to the next one when you switch, unless Motion is reduced.
- An agent using the browser tools no longer takes you to another workspace or project. `open_url` works in the background there, and `browser_screenshot` says the page isn't on screen.

## 0.2.5 — 2026-12-26

- Switch branch from the git window: click the branch name in its header, type to find a branch (or name a new one) and press Enter. Uncommitted changes come along. When git won't allow that, it lists the files in the way and offers to stash them, take them along anyway, or open the branch in a new worktree. It asks first when an agent is working in the folder, and a branch checked out in another worktree takes you there.
- The git window has an Actions tab with the repo's GitHub Actions runs, for every branch or the current one. Pick a run for its job graph, steps and log. A failed job opens on its first error, where a click on a `file:line` opens the file and Send to agent types the failure into your agent's window. Re-run or cancel a run, or start a workflow by hand. It needs `gh`, logged in, on the project's host.
- Refreshing git status no longer makes a commit running at the same time fail.
- In a project on an ssh host, the editor's file tree can copy files both ways. Right-click a file or folder for Download…, or a folder for Upload Files… and Upload Folder…, or drop files from Explorer on a folder (Windows). A strip under the tree shows each one's progress, with Cancel and Retry. A name already there asks whether to replace it, keep both or skip it. A folder's download can leave out what git ignores. A cancelled or cut-off transfer leaves no half-written file.
- The editor's file tree opens and closes folders without redrawing the rest, which was slow with a big folder open. Over ssh, folders are listed together in one connection instead of one each.
- Saving a file over ssh twice in quick succession no longer says it changed on disk, and a file that really did change asks before it is overwritten instead of failing with "ssh failed".
- The Database Window can do the rest of the job. Point at a row's number to delete it, or click the numbers (Shift for a range, `Ctrl+A` for all) to delete, duplicate, copy or set a value on many rows at once. Right-click a cell, column or table for everything else.
- Changes to every table collect in a list beside the grid, each with its old and new value and a button to take it back, and one Apply writes them all together. It says when rows in another table still point at one you are deleting, and can delete those too. `Ctrl+Y` redoes what `Ctrl+Z` undid.
- Tables and columns can be created, renamed, duplicated, emptied and dropped, and columns and indexes changed from Structure, with the SQL shown before it runs. SQLite can only rename a column.
- Also in the Database Window: paste rows from a spreadsheet, import a CSV, export a whole table as CSV, JSON or SQL, build a filter without typing SQL, hide columns, and follow a foreign key to its row.
- `Alt+Shift+1`–`6` now takes you to the workspace along with the focused window. To send the window and stay where you are, as those keys did before, use `Alt+Ctrl+Shift+1`–`6`. Keys you changed yourself in Settings › Hotkeys are kept.
- Workspaces 5 and 6 are shared by every project (`Alt+5`, `Alt+6`, or the buttons behind the lock). What is on them stays as it is while you switch project, so a browser there keeps its page. `Alt+Shift+5` and `Alt+Shift+6` move a window there, and its title bar says which project it is from. Sent back to 1–4, a browser window joins the project you are in and any other window goes back to its own. Closing a project closes its terminals there but leaves its browser windows open. If a Command of yours uses one of these keys, change one of the two in Settings › Hotkeys or the Commands window.

## 0.2.4 — 2026-12-23

- A second window for another monitor: `Alt+Shift+O`, or the monitor button in the toolbar, opens it. It follows the project you are in and shows a different workspace of it, remembered per project. Hotkeys, menus and messages go to the window you are using, and picking the workspace the other one shows swaps the two. Drag a window by its title bar onto the other one to move it there, with its terminal, unsaved text or page as it was (on Wayland, send it with `Alt+Shift+1`–`4`). Closing the second window leaves everything on its workspace, and quitting with it open opens it again at launch.
- Commands such as `claude auth login`, `claude mcp list` and `claude update` run as typed. tri-code added its session options to them, which they refuse.
- On a Mac, Claude's usage meter finds your Claude Code login in the Keychain, where Claude Code keeps it.

## 0.2.3 — 2026-12-21

- A click on Claude's usage meter opens a popover that says in one line how the week is going, with a small card for each limit and the pace target folded beneath. Escape closes it.
- A warning pops up above Claude's meter when the week gets within 5% of your daily target, and again when it passes it: once each a day, with a sound. Not today stops it until the next day, Do not disturb silences it, and Settings › Target warning sound picks the sound.
- Files dropped on a terminal window type their quoted paths into it, so an agent can be handed a PDF or a screenshot by dragging it in. Files dropped anywhere else no longer open in the app window, which left no way back.
- On a Mac, the menu bar has a View menu with Toggle Full Screen, so fn+F works again.

## 0.2.2 — 2026-12-07

- Agents can do much more in tri-code through its MCP server: run anything in the Command Palette (`list_commands`, `run_command`), list every window, open a file in the editor, open, reload and picture browser pages and read their console errors, list, read, create, edit and comment on Issues, change their State and time them, and show you a message. Settings › Agent tools switches each tool on or off, the terminal-window tools included. Palette Commands that remove a worktree, restart to update, import a configuration or close your window stay off until you switch on Risky commands.
- Terminal windows can have names of their own. Click a window's name in its title bar, or its Tab Strip tab while it is focused, to rename it. New claude and pi windows take the first free name from a list (Ada, Grace, Linus…) that Settings › Agents › Window names edits, with a switch per Command. The name shows wherever the window is named: the Tab Strip, the palette, notifications and the phone.
- The New Issue and Edit forms fit their window however many labels Plane or GitHub has: the body scrolls and the buttons stay in sight. Tags are now picked through a search, and an issue's Labels dropdown has the same search. ([#53](https://github.com/WaldoJoubert-GH/tri-code/issues/53))
- Agents connect to tri-code without Node: the MCP server is part of the app. A `claude` tri-code starts is connected on its own (Settings › Agents turns that off), pi is set up once, and set-ups that ran the old script are moved over at launch. Agents are told their project and the Commands they may open.
- An agent's `open_window` no longer times out while its window opens.

## 0.2.1 — 2026-12-02

- The Workflows Window (`Alt+R`) runs a project's Workflows: graphs of Shell, Agent, You and Worktree Nodes joined by next and on-fail arrows. A Run starts by hand or from an issue, a Node's results fill in the text of later ones, and a You Node waits for you to approve or request changes. A Workflow starts blank or from a Workflow Template. The Debug drawer keeps each Try with its output and hints, retries from a Node, tests one Node, and checks for missing programs and agent setup. Runs last only while tri-code is open. ([#93](https://github.com/WaldoJoubert-GH/tri-code/pull/93))
- Browser windows keep History, one per Browser Profile, for 90 days and at most 5000 pages. The address field suggests Favourites and History as you type. The clock button (`Ctrl+H`, `Cmd+Y` on a Mac) opens it to search, remove or clear pages, and Settings › Browser › Keep history turns it off.
- Settings has one search across all its pages, focused with `/` or `Ctrl+F`, and the settings it finds can be changed right there. Each page is now laid out as cards of rows.
- Agents' connection to tri-code uses a spare port when 7521 is taken, so a second tri-code's terminals reach the right app. ([#93](https://github.com/WaldoJoubert-GH/tri-code/pull/93))
- Browser windows no longer cover a toast that needs you. ([#93](https://github.com/WaldoJoubert-GH/tri-code/pull/93))

## 0.2.0 — 2026-11-29

- The Calculator Window (`Alt+=`) holds the project's Tape: each line is worked out against the lines above it, with the answer beside it, and a click on an answer copies it. The Tape is kept with the project, so it outlives the window; a new project starts with a sample, and clearing it can be undone with Ctrl+Z. ([#91](https://github.com/WaldoJoubert-GH/tri-code/pull/91))
- The Database Window saves queries per Connection, listed above the tables. A click runs one, Ctrl+S saves over the open one, and right-click runs, edits, renames or deletes it. Query results are no longer cut at 500 rows: every row is held and paged in as you scroll, and Export CSV writes the held rows instead of running the query again, so a statement that writes can't run twice. ([#92](https://github.com/WaldoJoubert-GH/tri-code/pull/92))
- Icons replace the text glyphs across the windows and dialogs, drawn at one size in the theme's colour. In the git window, row and section actions become icon buttons, Pull, Push and Commit show their counts as a badge, and unpushed commits are marked; a narrow window keeps the icons and drops the words. ([#90](https://github.com/WaldoJoubert-GH/tri-code/pull/90))
- Popups and menus open in one way everywhere and close on a click outside them. Issues' New issue form and the Database's Review hold focus until closed and hand it back after, and on the phone page the New window sheet closes with Escape or the back gesture.
- Rows that only a mouse could use (git's repos, history, files and stashes, Database groups, Connections and Saved queries, projects in the sidebar) can be reached and opened from the keyboard, and git's row actions show while a row has focus.
- With reduced motion turned on in the system, pulses and spinners stand still, and the product page's demo waits for Play.
- "Time ago" reads the same everywhere, in your system's language; News no longer says "now ago".

## 0.1.60 — 2026-11-26

- The Database Window connects to MySQL and MariaDB. They share one Connection kind, with the chip reading MARIADB when the server says so; each database is a group, and system databases are left out. Queries and pending edits follow MySQL's names and escaping, count rows found so setting a cell to its current value still works, stop a cancelled or over-long query with `KILL QUERY`, and note when a table's engine can't roll a failed batch back. TLS is read from the URL's usual parameters. ([#89](https://github.com/WaldoJoubert-GH/tri-code/pull/89))

## 0.1.59 — 2026-11-24

- Dialogs, the Command Palette and the icon picker share one modal built on the native `<dialog>` element, so focus stays inside them and returns to whatever opened them. In text fields, Enter that confirms IME composition no longer submits or renames early, so CJK input works.
- The Editor Window exports Markdown files to PDF with an Export PDF button. On Windows it saves straight to the PDF you pick; elsewhere the system print dialog opens, where Save as PDF does the rest. Each project's Appearance sets the PDF's page size, margin and custom CSS, and Use in the preview shows the PDF layout. Markdown also renders footnotes, emoji shortcodes, KaTeX math and Mermaid diagrams. ([#86](https://github.com/WaldoJoubert-GH/tri-code/pull/86))
- Toasts can carry action buttons.

## 0.1.58 — 2026-11-23

- A News Window reads RSS, Atom and JSON feeds, one per project. Feeds are grouped by topic, with headlines on the left and the picked item's text and pictures on the right. Items and read marks are kept, so it reads offline, and articles open in the project's browser window. Topics are edited in Settings › News. ([#84](https://github.com/WaldoJoubert-GH/tri-code/pull/84))
- The Remote Control phone page mirrors the desktop: the home screen is the sidebar (what needs you, pinned projects, each Environment's projects and Worktrees), and a project opens on its workspaces with each window as a tile. Terminals open live, and Git and Editor windows open read-only, over ssh too. It follows the desktop's theme, and on a tablet the sidebar stays beside the canvas. ([#85](https://github.com/WaldoJoubert-GH/tri-code/pull/85))
- In a browser window, Select element's card stays above the highlight boxes.

## 0.1.57 — 2026-11-23

- tri-code's hotkeys and the Browser keys (Ctrl+L, Ctrl+T, Ctrl+W and the rest) work while a browser page has focus, on Windows and macOS. Every other key still goes to the page.
- Favourites show the site's own icon in the favourites bar and on the start page, falling back to the site's `/favicon.ico` and then a letter. The + new tab button sits right after the last page tab.
- Hyperlinks that terminal programs such as `gh` and Claude Code print as OSC 8 links open like plain-text links.

## 0.1.56 — 2026-11-20

- A project can link other folders to show beside its own. Each Linked Folder gets its own root in the Editor Window's tree and its files appear under its name in Go to File. A link can be read-only, left out of Go to File, renamed, reordered or unlinked, and unlinking never deletes the folder. Add one from the tree header, the Command Palette or the Welcome window; on an ssh project a link can point at a folder on this machine. Settings › Files turns the feature off. ([#82](https://github.com/WaldoJoubert-GH/tri-code/pull/82))
- In a browser window, Select element's Screenshot switch attaches a cropped image of each selection, and a new Screenshot mode freezes the page to mark up with pen, arrow, box, numbered pins and text. Each pin adds a note line, and Send hands the marked-up image to the agent. ([#81](https://github.com/WaldoJoubert-GH/tri-code/pull/81))
- Atom and Material file icon themes join Classic and None in Settings › Appearance › File icons, and File Icon Theme… in the Command Palette previews each as you move through them. The Editor Window's tree, tabs and Go to File dim files that `.gitignore` matches, unless they have changes. ([#80](https://github.com/WaldoJoubert-GH/tri-code/pull/80))

## 0.1.55 — 2026-11-20

- On a Mac, Cmd+X cuts in text fields and the Editor, and Cmd+Enter in fields, popovers and dialogs sends, runs or commits again instead of opening a New shell. Shortcut hints read Cmd on a Mac and Ctrl elsewhere. ([#74](https://github.com/WaldoJoubert-GH/tri-code/issues/74))
- On a Mac, Ctrl+clicking a link in a terminal opens it. ([#74](https://github.com/WaldoJoubert-GH/tri-code/issues/74))
- A new tab in a browser window of a local project lists what is listening on this machine, dev servers first, as it already did on an ssh Environment. ([#74](https://github.com/WaldoJoubert-GH/tri-code/issues/74))
- The File Index leaves out files inside skipped folders such as `node_modules/` at any depth, not only where the folder sits at the top.
- Feedback focuses the title and says so when Enter is pressed with nothing to file.

## 0.1.54 — 2026-11-19

- Browser windows gain a Debug Menu. DevTools opens for every page, and on Windows the menu also shows console errors, counted on its button and sendable to an agent, with Disable cache, network throttling and Clear site data for the page's origin. Page Profiles let each page in a window use its own Browser Profile, and Remote Debugging gives a non-default Browser Profile a DevTools port on 127.0.0.1 so tools such as Playwright or Chrome DevTools MCP can drive its signed-in pages. ([#70](https://github.com/WaldoJoubert-GH/tri-code/pull/70))
- The sidebar shows what this computer is playing above Settings, with play, pause, skip and seek. The rail shows the artwork in a progress ring, a popover lists other players, and play/pause and next/previous are hotkey actions and Palette entries. Settings › Windows › Media turns it off. Windows only for now. ([#73](https://github.com/WaldoJoubert-GH/tri-code/pull/73))
- Alt+A and Alt+Shift+A start the first two Commands (claude and pi), unless they already have hotkeys or the chord is taken. A key you remove stays removed.
- On Windows, Alt+Space reaches tri-code instead of opening the window menu, so it can be bound in Settings › Hotkeys.
- The Command Palette opens with Alt+X only; Alt+T no longer opens it.

## 0.1.53 — 2026-11-18

- The Editor Window highlights languages tri-code doesn't ship by installing their TextMate grammar. A banner offers the grammar when a file has no built-in language, the status bar's language picker can switch a file's language, and Settings › Languages lists, installs and removes grammars. Each grammar downloads once, is checked against its hash, and works offline and in ssh projects afterwards. ([#67](https://github.com/WaldoJoubert-GH/tri-code/pull/67))
- Signal sound pickers offer the system's own alert sounds and My sounds alongside the built-ins. My sounds are audio files of up to 2 MB, uploaded once for use in any project or Command, and they travel with exported Preferences. Removing one resets the signals that played it to their defaults. ([#68](https://github.com/WaldoJoubert-GH/tri-code/pull/68))
- New worktree lists the repo's ignored `.env` files, local databases, `.dev` configs and data files, and copies the ticked ones into the new checkout before setup runs. Ticks are remembered per repo, a new `.env` file starts ticked, and an agent's `create_worktree` copies the same files. The dialog shows what Create will do, step by step. ([#69](https://github.com/WaldoJoubert-GH/tri-code/pull/69))

## 0.1.52 — 2026-11-16

- A Welcome window opens on first launch in place of the tour. Five steps set the theme and Hotkey Modifier, the Commands the New Window Menu offers (each checked on PATH, with its install line when missing), signal alerts and sounds, Environments, and a first project or the tour. Each choice is saved as it is made, so closing early keeps what was chosen. Reopen it from Alt+X › Set up tri-code or from Settings, which gains an Environments page and the signals form. ([#65](https://github.com/WaldoJoubert-GH/tri-code/pull/65))
- The Tour has six stops instead of eight. Each asks for one thing, ticks when it is done and moves on by itself, with a progress rail and keys that can be clicked as well as pressed. The Sample Project is now a git repo with one commit and an uncommitted file for the git window to show, and closing the tour closes the Worktrees made during it. ([#66](https://github.com/WaldoJoubert-GH/tri-code/pull/66))
- The About dialog shows the four latest releases, with Load more for the older ones.

## 0.1.51 — 2026-11-13

- The Monitor Window (Alt+M) shows what a project's host is doing: CPU, memory, network and disks over a live process list that can be sorted, shown as a tree, or narrowed to the project's own processes. Over ssh it reads the host's /proc through one open connection. Ending a process ends its whole tree, and checks first that the pid still belongs to the process shown. ([#61](https://github.com/WaldoJoubert-GH/tri-code/pull/61))
- Open project gains New folder and Clone tabs (Ctrl+1-3). New folder makes a folder, optionally with git init, and opens it; Clone runs git clone with its progress shown and opens the result. Both work locally and over ssh, and a clone keeps running if the dialog is closed. The folder picker remembers where it was per Environment. ([#63](https://github.com/WaldoJoubert-GH/tri-code/pull/63))
- Settings › Windows can show, auto-hide or hide the sidebar's Environment headers. With them hidden, an Environment's actions move into its projects' right-click menu, and tiles of an Environment with a PIN Lock show a lock that can be clicked to lock it now. ([#64](https://github.com/WaldoJoubert-GH/tri-code/pull/64))
- Preview: Sandboxed Worktrees run a worktree's agents in a Docker Sandbox, a microVM that sees only its checkout, its repo's .git and the folders added in Settings › Sandbox. Turn it on in Settings › Preview. ([#62](https://github.com/WaldoJoubert-GH/tri-code/pull/62))

## 0.1.50 — 2026-11-11

- CSV, TSV and Excel or OpenDocument workbooks open as tables. A CSV gets a Table mode in the Editor Window, and "Open in Database" opens any of them in a Database Window, with Data, Query and Pending Edits working as on a database. Apply writes a CSV back with its own delimiter, line endings and BOM, leaving untouched rows as they were, and won't overwrite a file changed on disk. Workbooks are read-only. Over ssh the file is read on the project's host. ([#59](https://github.com/WaldoJoubert-GH/tri-code/pull/59))
- `tri .` or `tri <folder>` in a terminal opens that folder as a project, or focuses it if it already is one, and `tri <file>[:line[:col]]` opens the file in the Editor Window of the project that holds it. Settings › Command line installs the `tri` command. ([#58](https://github.com/WaldoJoubert-GH/tri-code/pull/58))
- Settings › Windows sets a daily Claude usage target, and the week meter on the status line shows a pace tick for where that target puts you by now, stepping per day or moving smoothly. ([#60](https://github.com/WaldoJoubert-GH/tri-code/pull/60))
- On Windows, updating no longer fails while a terminal is open: the terminal host now runs from its own folder with its ConPTY files, so it doesn't hold the install folder.

## 0.1.49 — 2026-11-10

- The git window now pulls, with rebase, merge or fast-forward only, optionally stashing local changes first; a drawer lists the incoming commits, and a pull stopped by a conflict shows Continue and Abort. Push goes to any remote and branch, with tracking optional. Discard and delete ask first and can be undone. Each file's menu can stash it, stop tracking it or add it to .gitignore, and stashes can be listed, applied, popped, dropped and shown. The header picks the branch's destination, which also retargets its open PR. ([#57](https://github.com/WaldoJoubert-GH/tri-code/pull/57))
- Browser windows in a project on an ssh Environment reach the remote's localhost through a tunnel, kept on the same local port when free so cookies and hot reload keep working, and open the remote's HTML files the same way. The window shows when a tunnel is opening or has failed, and reconnects a dropped one. A new tab lists the remote's listening ports and the project's HTML files, and Alt+Enter in the address field opens this machine's address instead. ([#56](https://github.com/WaldoJoubert-GH/tri-code/pull/56))
- Database windows no longer repeat or skip rows when paging through a table without a key.

## 0.1.48 — 2026-11-09

- macOS installers are back: 0.1.47's macOS build failed, so it shipped for Windows only.

## 0.1.47 — 2026-11-09

- tri-code now finds what a closed window left behind: a terminal session no tab shows, a dev server an agent backgrounded, a remote session, a Worktree folder git no longer lists, or a Worktree whose folder is gone while git still holds its branch. Each project row shows its count and the status line the total; click it for the list, with End buttons. Only processes started in tri-code terminals are ended; anything else is named, not killed. Remove worktree names what still holds its folder and offers to end it first. ([#55](https://github.com/WaldoJoubert-GH/tri-code/pull/55))
- In Browser windows, Select element now sends its text only to agent windows, never to a dev server or plain shell. The composer lists the agents to choose from or starts a new claude or pi, and the text is typed in unsent so it can be edited before sending. Copy puts it on the clipboard instead. ([#54](https://github.com/WaldoJoubert-GH/tri-code/pull/54))

## 0.1.46 — 2026-11-05

- A project's Appearance panel adds a Backdrop Effect, which redraws the background through a Dither or Halftone at a chosen Strength, in the picture's colours or the accent's alone. Transparency lets the Backdrop show through panel windows and terminals, each up to 85%, optionally frosted and taken into the sidebar, toolbar and status line. Browser windows stay solid. Both are saved with the project and travel in a Configuration Export. ([#52](https://github.com/WaldoJoubert-GH/tri-code/pull/52))
- Agents can call `create_worktree` on the tri-code MCP server to make a Worktree with the repo's saved setup and move their window there with the program still running. A branch that already has a Worktree is reused. Claude switches its own folder; pi is restarted in the Worktree with `pi --fork` on its conversation when its turn ends. ([#51](https://github.com/WaldoJoubert-GH/tri-code/pull/51))

## 0.1.45 — 2026-11-03

- Terminals now run in a small host process, so closing or updating tri-code no longer ends running agents; the next launch attaches to them and takes back their recent output. Closing the window with terminals running hides it to a tray icon, whose menu quits and either keeps them or stops them. A second launch shows the running window instead of starting another, and a tab can resume its Claude conversation after a restart. The update to this version still ends local terminals, because 0.1.44 runs them itself. ([#49](https://github.com/WaldoJoubert-GH/tri-code/pull/49))
- The Docker Window (`Alt+Y`) lists the project's containers and their ports above a log pane. Picking a Stack follows its compose logs, and picking a container follows its own. Containers and Stacks can be started and stopped, and a Port Chip opens a Page, or copies the address when the port isn't HTTP. Over ssh it runs on the project's host and opens an `ssh -L` tunnel for a port. ([#50](https://github.com/WaldoJoubert-GH/tri-code/pull/50))
- Holding the Hotkey Modifier now shows the keys in place: each control's icon turns into its key, across the workspaces, sidebar, Palette and the focused window's title bar, and the New Window Menu opens with its rows showing theirs. A chord pressed during the hold runs as always and shows nothing. ([#48](https://github.com/WaldoJoubert-GH/tri-code/pull/48))
- Keys look the same everywhere in the app, with Shift, Enter and Backspace as keyboard symbols. Settings › Appearance › Keys makes them neutral or the project's accent colour.
- Moving between windows only follows directions the layout has: a tall main window no longer treats the right-hand stack as above or below it.
- In Browser windows, a page's `confirm()` no longer counts as accepted without asking, and its `alert()` no longer vanishes.

## 0.1.44 — 2026-11-02

- Settings › Appearance sets the theme (System, Light or Dark) and the Interface and Code fonts, chosen from the fonts installed on the machine. They apply across the whole app, including terminals and the window title bar, and the first paint matches the last launch. ([#42](https://github.com/WaldoJoubert-GH/tri-code/pull/42))
- New environment and Edit environment are now one form. Right-click an environment's header to edit its name, icon, connection and PIN, or to lock or unlock it. A changed connection is tested first. A new destination moves the environment: its projects, Worktrees, ssh options, PIN, recents and scoped Commands follow it, and its terminals restart on the new host. ([#43](https://github.com/WaldoJoubert-GH/tri-code/pull/43))
- shpool sessions now start when the command contains braces, as a worktree Setup does.

## 0.1.43 — 2026-11-01

- The Issues Panel has a Timeline (`v`): the filtered list as a Gantt chart with Day, Week and Month zoom, and `t` jumps to today. Plane issues place their bars by Start and Target Date, and dragging a bar or either end sets both dates in Plane. Open issues past their Target Date show a hatched tail with the days late. GitHub and Local issues run from created to closed or today. ([#40](https://github.com/WaldoJoubert-GH/tri-code/pull/40))
- Settings › Backup exports the configuration to one JSON file for moving to a new machine: Preferences, Commands, Browser Profiles, Environments and Projects, with their backgrounds, icons and sounds. Import previews each section, then merges: matching entries are replaced, the rest are added, and nothing is deleted. Also in the Command Palette as Export and Import configuration. ([#41](https://github.com/WaldoJoubert-GH/tri-code/pull/41))

## 0.1.42 — 2026-10-29

- Browser windows save downloads to the Downloads folder, under a free name. A button in the nav row lists them with a progress ring, and the newest shows in a strip under the nav. On Windows a download shows its progress and can be cancelled; "Download again" re-fetches through the page so its cookies apply. ([#37](https://github.com/WaldoJoubert-GH/tri-code/pull/37))
- The Issues Panel shows each issue's assignees as avatars and its created date, and `o` sorts by created date. A search box drops down matching issues, with Source and Status menus (`f`, `s`). New Issue and Edit (`e`) are one form with title, description, labels and assignees, and Plane and GitHub writes send only what changed. ([#38](https://github.com/WaldoJoubert-GH/tri-code/pull/38))
- Restarting to update while an agent is working, needs you, or has failed now asks first, counting them, with Cancel focused.
- The sidebar keeps Settings at the bottom and the pinned shelf at the top while a long list of Environments scrolls, without a scrollbar.
- The phone app has its own icons, so Android installs it as a real app with notifications under tri-code, iOS gets a Home Screen icon, and the notification badge shows as a white trident instead of a blank square. ([#39](https://github.com/WaldoJoubert-GH/tri-code/pull/39))

## 0.1.41 — 2026-10-28

- New worktree starts its branch with the repo's branch prefix (e.g. `waldo/`), saved on the repo and left out of the folder and sidebar label. The dialog also takes a setup script, saved per repo, that runs once in its own window and closes when it succeeds, and "and open" picks the Commands to start beside it. ([#34](https://github.com/WaldoJoubert-GH/tri-code/pull/34))
- Worktrees and projects can be pinned to a Pinned list above the Environments, from a row's pin button, its right-click menu or the Command Palette. Project right-click menus gain Pin, New worktree, Appearance and Reveal in Finder / Open folder location. A Worktree's own name now shows as ◆.
- On Windows, closing a terminal ends its whole process tree, removing a worktree retries deleting its leftover folder while programs release their files, and setup lines run in PowerShell so `cp`, `mv` and `rm` work as on macOS.
- Repos without `origin/HEAD` (only `git clone` sets it) now use the remote's `main` or `master`, whichever exists, as the base branch instead of assuming `main`.

## 0.1.40 — 2026-10-27

- The Database window browses and edits a project's Postgres, SQLite and MongoDB databases. Open it from the Command Palette (New › Database, or a saved connection by name). Connections are saved per project in `.dev/databases.json`; passwords stay out of `.dev/` and live on the project's host. Over ssh it tunnels through `ssh -L` after the Environment's PIN check. A read-only connection opens read-only in the driver, and pending edits apply in one transaction, each checking the row it expects, so a row changed underneath fails instead of being overwritten. ([#31](https://github.com/WaldoJoubert-GH/tri-code/pull/31))
- Settings › Signals sets the colour of each Agent Signal; Reset goes back to the theme's. Working is blue by default.
- Project and workspace badges count working windows too: a badge with only working windows shows a spinning ring, with a count when there are several. The project tooltip lists every window with a signal, not only those that need you.

## 0.1.39 — 2026-10-26

- Agents can open and drive their project's windows. A small MCP server bundled with tri-code gives them `open_window`, `list_windows`, `status`, `read`, `send`, `wait_for` and `close_window`, so an agent can start a command, read its terminal, type into it and wait for it to finish. Settings › Agents shows whether it's installed and installs or removes it in Claude's and pi's own configs; a banner offers setup once per local project. An agent opens only Commands with the new Agent toggle on in the Commands window, sees only its own project's windows, and closes only the ones it opened. ([#28](https://github.com/WaldoJoubert-GH/tri-code/pull/28))
- A worktree can be given a name, shown as a pinned title with a badge, from a dialog opened by double-click or the right-click menu. Without one its label follows the branch; for a Folder Copy it follows the branch its nested repos are on, marked ≠ when they differ. ([#27](https://github.com/WaldoJoubert-GH/tri-code/pull/27))
- Start next feature creates a branch from `origin/<default>` in each clean nested repo. Repos with uncommitted changes are skipped and named, never stashed.
- Finish also deletes each nested repo's current branch, not only the copy's first one, where it's merged. Unmerged branches are kept.

## 0.1.38 — 2026-10-26

- The ✦ drafts (commit message, pull request and review) run a command you set for each kind in Settings › Git, instead of always `claude -p`. Unset keeps `claude -p`. The examples there show each Claude command with the same model through pi (`pi -p --model commandcode/… --no-tools --no-session`). A command reads the prompt on stdin and its output is the draft; it runs in the project folder on the project's host, through the login shell, as an agent's command does. ([#26](https://github.com/WaldoJoubert-GH/tri-code/issues/26))

## 0.1.37 — 2026-10-24

- The status line shows Command Code's plan usage beside Claude's, both under their agent icons: the 5-hour and weekly limits, plus Command Code's credit pool as dollars left of the plan's monthly grant (`$52.6/$70`), read with Command Code's own login (`~/.commandcode/auth.json`) from the billing endpoints its `/usage` uses. It stays hidden until you are signed in there, Settings › Windows switches it off, and a hidden one is not fetched.

## 0.1.36 — 2026-10-24

- The agents window is now the Commands window (`Alt+;`). A command can be several lines: its window opens a shell and types them in one after another, so `cd` and `export` carry on and the last line keeps running. Each command has a scope (everywhere, one environment, or one project and its worktrees), and a project's own `claude` replaces the global one there. The copy button (or `Ctrl+D`) duplicates a row, ↑ / ↓ on a focused grip reorders it, and the bell gives a command its own sounds for needs input, done and error, or mutes them. ([#25](https://github.com/WaldoJoubert-GH/tri-code/pull/25))
- The Command Palette and Go to File are one box: `Alt+X`, `Alt+T` and a click on the project path all open it, and typing finds commands and files together, commands first. `/` browses the project's top folder. ([#24](https://github.com/WaldoJoubert-GH/tri-code/pull/24))
- The editor has right-click menus: in the code (Cut, Copy, Paste, Find, Go to Line, comments, folding, Copy Path), on file tabs (Close, Close Others, Keep Open) and in the file tree. The tree can make, rename and delete files: `+` or New File names one in place (`a/b.ts` makes the folders), `F2` renames and `Delete` asks first. Locally a deleted file goes to the Recycle Bin or Trash; over ssh it's removed for good. Open tabs follow a rename and close on a delete. ([#23](https://github.com/WaldoJoubert-GH/tri-code/pull/23))
- The file tree and open files pick up changes made outside the editor, by an agent or a shell, within a few seconds. A shown file with no unsaved edits updates in place, keeping the cursor and scroll.
- tri-code has a product page, with the features and a download for each platform: <https://waldojoubert-gh.github.io/tri-code/>. ([#21](https://github.com/WaldoJoubert-GH/tri-code/pull/21))

## 0.1.35 — 2026-10-23

- Browser Profiles: each profile keeps its own cookies, sign-ins, history, autofill and saved passwords. A project picks a profile (a worktree uses its repo's), a browser window or Web App can use another, and the avatar in the nav bar switches it, reopening the window's pages in the new profile. Once there are two, browser windows show a band in their profile's colour. Settings › Browser names, colours and deletes profiles and turns Save passwords and Autofill forms on or off for each; deleting a profile erases its data. On macOS 14+ saved logins go to the Keychain, and a bar under the address offers to save or update them. Personal keeps the data from before profiles. ([#20](https://github.com/WaldoJoubert-GH/tri-code/pull/20))
- `Mod+Shift+[` and `Mod+Shift+]` step to the previous and next workspace, also from the Command Palette.
- The editor folds on VS Code's chords: `Ctrl+K Ctrl+[` / `]` fold and unfold recursively, `Ctrl+K Ctrl+0` folds all and `Ctrl+K Ctrl+J` unfolds all (`Cmd` on a Mac). They're in a new Editor group in Settings › Hotkeys.
- In a Split diff both sides scroll sideways together, each stopping where its own longest line ends.

## 0.1.34 — 2026-10-23

- Remote Control (Settings › Remote): your agents on your phone over Tailscale. Pair a phone with a six-character code or QR, see each project's agent windows with their signals, open one to watch its terminal live and type into it, and get a push when the desktop would alert. Nothing listens on your LAN. ([#17](https://github.com/WaldoJoubert-GH/tri-code/pull/17))
- On macOS, finishing a copy of a folder that isn't a git repo works again, and so do removing a worktree, a project or an environment, and discarding or overwriting changes in the editor: their questions were answered Cancel without being shown. They now ask in a native dialog on every platform.

## 0.1.33 — 2026-10-23

- Worktrees already in a repo's `<repo>.worktrees/` folder, made with `git worktree add` by hand or before the project was added, show under the repo in the sidebar and open and remove like the rest. ([#14](https://github.com/WaldoJoubert-GH/tri-code/pull/14))
- Git colours are easier to see: added and removed lines have a stronger tint and a solid bar down their edge, and in Split a changed line reads red on the left and green on the right, with the words that changed picked out.
- Settings › Git sets the colours for added, deleted, modified and renamed files and how strongly diff lines are highlighted, with a preview. They apply to the git window, diffs, the editor's file tree and the status line; ↺ goes back to the theme's colour.
- Long lines in a diff scroll sideways instead of running out of view. In Split each side has its own scrollbar, and a sideways swipe or `Shift`+wheel scrolls the side under the pointer.

## 0.1.32 — 2026-10-22

- The editor's file tree and tabs show git status: a changed file's name takes the change's colour with its letter beside it (M modified, A added, U untracked, R renamed, ! conflict), and a folder holding changes gets a dot. Saving a file updates them straight away.
- A changed file in the editor has Source | Diff: Diff compares HEAD with what's in the editor, unsaved edits included. In Source, a thin bar in the gutter marks lines changed since HEAD. `Alt+D` switches between them, and double-clicking a diff line goes back to Source at that line.
- The git window shows diffs Unified or Split, with +n −n on each file and arrows between hunks. Double-click a line to open it in the editor. In a diff, `J`/`K` move a line, `N`/`P` a hunk, `Enter` opens the line and `U`/`S` switch the layout. Settings › Files › Diffs sets the default layout.
- A project folder holding several repos gets a repo picker in the git window; commits, PRs and pushes go to the chosen repo. The status line shows how many repos have changes, with a list on hover.

## 0.1.31 — 2026-10-22

- Feedback: the speech-bubble button beside the bell (or Feedback in the Command Palette) reports a bug or an idea as an issue on tri-code's GitHub, using your `gh` login. Without `gh`, GitHub's new-issue form opens filled in. Your version and OS go with it unless you turn that off.
- Clicking a desktop notification brings tri-code forward and focuses the agent it was about. If that agent's window has since closed, a flash says so.
- When an agent quits, its window carries on as a shell, with the agent's output still above the prompt. Exiting a shell closes its window.

## 0.1.30 — 2026-10-22

Bug fixes.

- Go to File finds files inside gitignored folders (a `.todo/` or `migrations/` your `.gitignore` leaves out), on your machine as well as over ssh. Dependency and build folders (`node_modules`, `.venv`, `target`…) stay out; change the list in Settings › Files.
- The Appearance panel opens beside the sidebar instead of over it, stays on screen as its content loads, and no longer scrolls sideways on macOS. The project's logo sits centred in its tile.
- Agents start at their window's size, instead of small until the window is resized.
- `Alt+Enter` opens a plain shell instead of a copy of the focused terminal.
- Browser windows: pages hide under a maximised window and under menus and dialogs that overlap them, a reload no longer leaves a page stuck white, text that isn't an address searches, and a new blank page focuses its address bar.

## 0.1.29 — 2026-10-22

- The files window and file windows are now one editor window per project (`Alt+E`): the file tree, a tab per open file and a real code editor (CodeMirror), with syntax colours for the common languages, search (`Ctrl+F`), multiple cursors, folding and bracket matching. Markdown, HTML and SVG still show rendered, with Source to edit them; images, video and audio still play.
- One click in the tree, or Go to File, opens a preview tab (in italics) that the next file replaces. Double-click it or start typing to keep it. `Ctrl`+click opens a second editor beside.
- The status bar shows the line and column, indentation, line endings and language. Files with Windows line endings or a BOM are saved the way they were read.
- Saving won't overwrite a file that changed on disk since you opened it (an agent wrote to it) without asking, on your machine or over ssh.
- Move a line with `Ctrl+Shift+↑/↓` (`Alt+↑/↓` move between windows).
- The "Opening a file" setting is gone, and with it Settings' General page. Open files windows become editors; open file windows become editors with the tree hidden (▤ shows it).

## 0.1.28 — 2026-10-21

- Worktrees for any folder. New worktree on a folder that isn't a git repo (several repos side by side, or no git at all) copies it to `<folder>.worktrees/<branch>`, so it shows and works like any other worktree; the folder's own row reads `base`. Each repo inside it becomes a git worktree on the same branch, and `node_modules`, `target`, `.venv` and other build folders are skipped, so install again in the copy. Finish (the × on its row) copies the files that changed outside git back, asks which side wins for a file changed in both, removes the nested worktrees (a branch that isn't merged stays) and deletes the copy.
- Open project lists VS Code `.code-workspace` files above the folders; opening one opens the folder it is in.
- Every hotkey can be changed in Settings › Hotkeys (the `?` button, or `Alt+/`): pick whether window hotkeys start with `Alt` or `Cmd` / `Win` / `Super`, click a key to rebind it, `+` to add another, Swap when the key is taken, and ↺ or Reset all to go back. It replaces the old hotkey overlay.
- Settings is now a dialog with General, Windows and Hotkeys pages.
- Closing a window is now `Alt+W`, and New worktree `Alt+Shift+W`.
- macOS builds are signed ad hoc, so Gatekeeper no longer reports them as damaged. On macOS the menu bar keeps only About, Quit and Edit, so `Cmd+W`, `Cmd+M` and `Cmd+H` stay free for hotkeys when Cmd is the modifier.

## 0.1.27 — 2026-10-21

- The status line shows the active project's branch on the left: `*` when it has uncommitted changes, ↑/↓ against its upstream, and counts like `git status --short` (`+` added, `~` modified, `−` deleted, `?` untracked). Hover for the files, click to open the git window. It refreshes when you switch project, when tri-code regains focus, and every 10s (30s over ssh).
- Window title bars show the window's icon in colour instead of a dot: an agent's own icon, or the panel's (globe, git branch, folder tree…). A terminal's icon is green when running, amber while reconnecting and red once exited.
- The gap between windows moved from the status line to Appearance. `Alt+,` and `Alt+.` still step it.

## 0.1.26 — 2026-10-21

- The issues panel isn't only for Plane any more. Tick any mix of Plane, GitHub Issues and Local issues from ⚙ in its toolbar (a project with none set up starts there); they show in one list, with Sentry beside them, and `f` filters by source. Existing Plane projects carry on unchanged.
- GitHub Issues use `gh` on the project's machine with the login it already has, so tri-code needs no token. They show as `#231`, with Open, In Progress, Closed and Not planned; In Progress is a label (`in progress` unless you name another), added to the repo the first time it's needed. Labels and text comments work too.
- Local issues need no account: they live in the project's `.dev/local-issues.json`. Give them a prefix (`TODO-3`) or leave it empty for plain numbers.
- With more than one source on, `n` asks for a title and Tab picks where the new issue goes. Timers and the In Progress chips work for issues from any source.
- Changing an issue's state shows the new state with a spinner until it's saved.
- The state and label dropdowns close when you click outside them or switch windows.

## 0.1.25 — 2026-10-21

- Browser windows show a thin line under the address bar while a page loads (on the title bar for web apps that hide it), so a slow click no longer looks like nothing happened. Quick loads under 150 ms show nothing.
- Type any gap between windows, from 0 to 64 px, in Settings or the status line. `Alt+,` and `Alt+.` still step through the presets.
- Settings › Carousel gutter: how wide the space each side of the centred window is in the carousel layout, where its neighbours peek. Leave it empty for the old automatic width; 0 hides the neighbours.
- The Settings icon at the foot of the sidebar is centred.

## 0.1.24 — 2026-10-21

- Choose what opening a file does when a file window is already open: replace its file, open a new window, add it as a tab, or open a preview that the next file replaces until you keep it (double-click its name, or start editing). The first time, the file window asks, with "remember". Change it later from ⋯ in any file window, or from Settings.
- Settings, at the foot of the sidebar (or `Alt+X` › Settings): opening files and the gap between windows, for every project.
- Ctrl+click in the files window opens a file in a new window. A file that's already open is focused instead of opened again.
- Go to File finds gitignored files like `.env`. Whole ignored folders such as `node_modules` stay out.
- Drag a project in the sidebar to reorder it within its environment. Its worktrees move with it.

## 0.1.23 — 2026-10-21

- ssh environments that need a key file. In New environment, paste the ssh command you use in a terminal (`ssh -i key.pem user@host`, with `-p` and `-o` too) or fill in the Key file field; tri-code uses that key, and only that key, for every terminal, git and file call to the host. A failed test says what to try: the key, its passphrase (add it with `ssh-add`), or file permissions that are too open.
- Lock an ssh environment with a PIN. Turn on "Lock with PIN" when you add it and pick how long an unlock lasts. While it's locked, its projects show a PIN pad instead of their windows, its terminals don't start, and tri-code won't connect to it. The lock in its sidebar header shows the state; click it to lock again now. Restarting tri-code locks it again.
- Project icons can be any lucide icon: the Appearance panel's Glyph tab is now Icon, with 32 to pick from and a search over the full set.
- The status bar timer follows the project you switch to. The hotkey hints and the focused-window info are gone from the status line.

## 0.1.22 — 2026-10-20

- A tour for new users. The first launch opens a sample project with claude part-way through a task, a dev server, the files window and pi waiting on workspace 2, and walks through eight stops: projects, workspaces, windows, Go to File, agent signals, the status line, Appearance and the Command Palette. Most stops have something to try and tick once you have; pi asks you something on cue so you can see a signal arrive and jump to it with `Alt+U`. The sample agents are recordings, so nothing runs. Close the `tour` project when you're done, and replay it any time from `Alt+X` › Take the tour.
- Web apps: set up a browser window like an agent. In the agents window (`Alt+;`), type an address where the command goes and the row becomes a web app, with its own name, icon, `Alt` hotkey and place in the `+` menu. Its windows open at that address and carry its name and icon. "app" mode hides the address and favourites bars (⋯ in the title bar shows them). Your project's favourites are offered as web apps to add.
- Minimise a window: the – in its title bar or `Alt+N` takes it off the canvas without closing it, and the others tile into its space. Its tab stays in the toolbar, dimmed; click it, or focus it any other way, to bring it back where it was. `Alt+Shift+N` brings back the last one. The session keeps running, and a signal still shows on the dimmed tab.

## 0.1.21 — 2026-10-20

- The file window shows images, and plays video and audio (mp4, webm, mp3 and more), locally and over ssh, instead of saying "Binary file". SVGs get a Preview next to Source and Edit.
- New app icon.

## 0.1.20 — 2026-10-20

- Each review note in the git window has a Copy button in place of "Send to claude"; it puts the note on the clipboard, ready to paste wherever you want it.

## 0.1.19 — 2026-10-20

- Typing an address into a new browser window or tab and pressing Enter loads it the first time; before, it opened a blank page and needed a second Enter.

## 0.1.18 — 2026-10-20

- Worktrees: run agents on several branches of one repo at once. `Alt+W` (or the branch-plus icon on a project's row) makes a new checkout on its own branch, in a folder next to the repo, optionally named after an In Progress issue, and opens claude in it. Each worktree sits under its repo in the sidebar with its own windows, workspaces, colour and signal badge; on the collapsed sidebar each one is a small tile under the project's icon, so you can see which branch needs you.
- The git window works in a worktree as it does in the repo; merging deletes the remote branch, and "Remove worktree" closes its windows and deletes its folder and branch.

## 0.1.17 — 2026-10-19

- Agent signals work on Windows. tri-code now ships Windows Terminal's ConPTY, which passes agents' status reports through to the terminal; the one built into Windows dropped them, so no badges, sounds or notifications showed up.

## 0.1.16 — 2026-10-19

- Agent signals. claude and pi now tell tri-code whether they are working, waiting for you, done or failed, with no setup on their side. A dot on the project's icon, its workspace number and the window's tab shows it, and the title bar says it in words ("needs you · 2m ago"). The status line counts them across every project; click the counts or press `Alt+U` to go to the next agent that needs you.
- When an agent you aren't looking at needs input, finishes or fails, tri-code plays a sound and shows a desktop notification. The bell in the status line sets a sound for each, when to alert (when away, always, or badge only), volume, and Do not disturb. Appearance › Signals overrides them per project, and you can upload your own sound.
- Works locally and over ssh or shpool; tmux drops the signals, so remote sessions running inside tmux only get the terminal bell.

## 0.1.15 — 2026-10-19

- The toolbar starts with the workspaces, then the layout buttons, then the window tabs. The gap setting moved to the bottom-left of the status bar.

## 0.1.14 — 2026-10-19

- Select element works on sites that block inline styles, such as claude.ai and GitHub; its bar, boxes and composer showed up unstyled there.

## 0.1.13 — 2026-10-19

- Select element: the crosshair in a browser window's address row lets you click elements (Shift adds more) or drag an area, describe the change, and type it into your agent window with Enter, or send it with Ctrl+Enter. The agent gets each element's selector, HTML, main styles and text, and its component and source file when the dev build has them.

## 0.1.12 — 2026-10-19

- Browser windows have tabs. Ctrl+click or middle-click a link to open it in a background tab; `target=_blank` links open a tab and show it. The tabs sit in the window's title bar once there are two; `+` adds a blank one.
- Ctrl+click on a link in a terminal opens a new tab in the browser window instead of replacing its page.
- Sign-in and payment popups open in their own window, so signing in with GitHub and the like works.

## 0.1.11 — 2026-10-19

- The sidebar's project tiles and environment icons are the same size open or collapsed, and nothing shifts when it collapses, expands or peeks.

## 0.1.10 — 2026-10-19

- Edit any text file in its file window: Edit, then Save (or Ctrl+S); Revert discards. Preview shows unsaved edits.
- Markdown preview: relative images load, links to other files open them, `#heading` links scroll, and the scrollbar sits at the window edge.

## 0.1.9 — 2026-10-18

- The window title and the status bar show the running version.
- About dialog (click the version, or "About tri-code" in `Alt+X`): check for updates now and read the changelog.

## 0.1.8 — 2026-10-18

- Hover the collapsed sidebar to peek at the full project list.
- Environments can have a display name (double-click the header) and an icon.

## 0.1.7 — 2026-10-18

- Command Palette (`Alt+X`): run any command by name.

## 0.1.6 — 2026-10-17

- Agents window: add custom terminal apps and give them hotkeys.

## 0.1.5 — 2026-10-17

- Go to File (`Alt+T`): search and browse project files from the toolbar path.

## 0.1.4 — 2026-10-16

- The folder picker shows dot-folders and has a drive switcher.

## 0.1.3 — 2026-10-16

- SVG logos and favicons are picked up anywhere in a project.

## 0.1.2 — 2026-10-16

- Every platform's build uploads to one release.

## 0.1.1 — 2026-10-16

- First release: installers for Windows and macOS, and installed copies update themselves from GitHub.
