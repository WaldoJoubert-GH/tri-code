import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { type JSX, For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack } from "solid-js";
import {
  activeProject, app, isRemote, isTerminal, loadState,
  persistChanges, repoOf, sessionName, wsOf,
  type Project, isShared,
} from "../shared/state/state";
import { applySignalColors, nextSignal, sigOf, SignalsPopover, signalsOpen, toggleSignals } from "../modules/signals";
import { FeedbackPopover, feedbackOpen, toggleFeedback } from "./Feedback";
import { LeftoversChip, LeftoversPopover, leftoversOpen, watchLeftovers } from "../modules/leftovers";
import { adoptSandboxes } from "../modules/sandbox";
import Canvas from "./Canvas";
import Sidebar, { sidebarPeek } from "./Sidebar";
import { HoldBar, TabMenu } from "./tabs";
import { WorkspaceBar } from "./WorkspaceBar";
import { SecondBar, secondSupported, setOverlayLayer, startSecond, toggleSecond } from "./second/SecondWindow";
import { onWindows, screen, secondOpen, useScreen } from "../shared/screens";
import { CtxMenu, ctxMenuOpen } from "../shared/ui/ctxmenu";
import { ClaudeUsage, CommandCodeUsage, usagePopOpen } from "../modules/usage";
import { SettingsDialog } from "./settings/Settings";
import { hotkeysOpen, openSettings, settingsOpen, tabMenuOpen, toggleHotkeys } from "../shared/nav";
import { startAgentWindows, startFileDrop, applyTerminalClear, applyTerminalLook, ensureSession, setLinkHandler } from "../modules/terminal";
import { startAgentTools } from "./agenttools/agenttools";
import { startAgentWorktrees, NewWorktreeDialog, WorktreeDialog, newWorktreeOpen } from "../modules/worktrees";
import { startAgentSetup, trackAgentFocus, SetupBanner, seedAgentKeys } from "../modules/agents";
import { startCli } from "./cli/cli";
import { phoneStatus, startPhoneSync } from "../modules/phone";
import { MediaPopover } from "../modules/media";
import { mediaPopOpen } from "../modules/media";
import { AppearancePopover, Backdrop, appearanceOpen, setBgImage, toggleAppearance } from "../modules/appearance";
import { clearLook } from "../shared/backdrop";
import { AboutDialog, aboutOpen, setAboutOpen } from "./About";
import { Icon, IconPicker, iconPickerOpen } from "../shared/ui/lucide";
import { AccountsDialog, accountsOpen } from "../modules/whatsapp";
import { OpenProjectDialog, openProjectOpen, EnvDialog, envDialogOpen, PinPad, envLocked, syncEnvs } from "../modules/environments";
import { LinkFolderDialog, linkDialogOpen } from "../modules/linked-folders";
import { TransferAsk, transferAskOpen } from "../modules/editor";
import { loadIcons } from "../shared/ui/icons";
import { installHotkeys } from "./hotkeys";
import { installClipboardFallback } from "../shared/ui/clipboard";
import {
  openExternal, openExternalIn, openUrlInProject, setBrowsersOverlaid, setBrowsersSuspended, FavPopover, favEditOpen, GroupPopover, groupEditOpen,
  TunnelPopover, tunnelPopOpen, ProfileMenu, profileMenuOpen, DebugMenu, debugMenuOpen, ExtensionMenu, extensionMenuOpen, DownloadMenu, downloadMenuOpen,
} from "../modules/browser";
import { Palette, paletteOpen, togglePalette } from "./Palette";
import { Tour, startTour, tourOpen } from "../modules/tour";
import { Welcome, openWelcome, welcomeOpen } from "../modules/welcome";
import { applyLook, themeOf } from "../shared/look";
import { ThemeDialog, ThemeSwitch, loadThemes, themeDialogOpen, themeNow, themeSwitchOpen } from "./settings/ThemeSettings";
import { clock, closeToast, flashMsg, startClock, toast, undoToast } from "../shared/ui/ui";
import { keyOf, withKey } from "../shared/keys/keymap";
import { Caps, HoldFace, HoldKey } from "../shared/keys/Keys";
import { hintsShown, holdMenuShown } from "../shared/keys/hints";
import { appVersion, askRestart, installUpdate, startUpdateChecks, updateReady } from "./updater";
import { RestartDialog } from "./RestartDialog";
import {
  type Change, type GitStatus, type RepoStatus, branchStatus, folderStatus, isStaged, isUnstaged, openGitPanel,
  peekStatus, unpushed,
} from "../modules/git";
import {
  dev, formatHm, formatHms, inProgress, issueKey, loadDev, openIssuePanel, runningEntry, slugOf, stateOf, todayTotal,
} from "../modules/issues";

/** A menu, popover or dialog that can lie over a browser page is open. */
const overlayOpen = () => holdMenuShown() || appearanceOpen() || settingsOpen() || tabMenuOpen() || ctxMenuOpen() || iconPickerOpen() || favEditOpen() || groupEditOpen() || tunnelPopOpen() || profileMenuOpen() || debugMenuOpen() || extensionMenuOpen() || downloadMenuOpen() || openProjectOpen() || linkDialogOpen() || transferAskOpen() || envDialogOpen() || accountsOpen() || newWorktreeOpen() || paletteOpen() || themeSwitchOpen() || themeDialogOpen() || aboutOpen() || askRestart() || signalsOpen() || feedbackOpen() || leftoversOpen() || mediaPopOpen();

/** The toast, in the window in use. */
function Toast() {
  const mine = useScreen();
  return (
    <Show when={screen() === mine && toast()}>
        {(t) => (
          <div class="toast">
            <span>{t().msg}</span>
            <Show when={t().undo}>
              <button onClick={undoToast}>Undo</button>
            </Show>
            <For each={t().actions ?? []}>
              {(a) => <button onClick={() => (closeToast(), a.run())}>{a.label}</button>}
            </For>
          </div>
        )}
    </Show>
  );
}

export default function App() {
  const [ready, setReady] = createSignal(false);

  onMount(async () => {
    installHotkeys();
    startClock();
    installClipboardFallback();
    setLinkHandler((url, tabId, external) => {
      const ownerProject = app.projects.find((p) => p.tabs.some((t) => t.id === tabId));
      if (external) {
        // A remote terminal's localhost link opens through its tunnel.
        if (ownerProject) openExternalIn(ownerProject, url);
        else openExternal(url);
        return;
      }
      const owner = ownerProject?.id ?? app.activeProject;
      if (owner) openUrlInProject(owner, url, tabId);
    });
    // After a webview reload, browser webviews from the previous page are unreachable.
    await invoke("browser_close_all").catch((e) => console.warn("browser_close_all failed:", e));
    await loadState();
    seedAgentKeys();
    // Terminals run on in the terminal host and tabs attach to them; one with no tab left has to go.
    const keep = app.projects.flatMap((p) => p.tabs.filter((t) => isTerminal(t) && !t.demo).map((t) => sessionName(p, t)));
    await invoke("pty_reap", { keep }).catch((e) => console.warn("pty_reap failed:", e));
    await syncEnvs();
    for (const p of app.projects) {
      if (p.bg !== "image") continue;
      invoke<string | null>("bg_load", { projectId: p.id })
        .then((dataUrl) => {
          if (dataUrl) return setBgImage(p.id, dataUrl);
        })
        .catch((e) => console.error("bg_load failed:", e));
    }
    loadIcons();
    // Before any terminal starts: a Sandboxed Worktree's agents must not start outside its sandbox.
    await adoptSandboxes().catch((e) => console.warn("adoptSandboxes failed:", e));
    setReady(true);
    startUpdateChecks();
    watchLeftovers();
    // A first launch opens the Welcome window, which offers the tour at its end; one that quit
    // mid-tour opens the tour's sample project again.
    if (!app.welcomed) openWelcome();
    else if (!app.toured) void startTour();
  });
  persistChanges(ready);
  createEffect(on(ready, (r) => r && startPhoneSync(), { defer: true }));
  createEffect(on(ready, (r) => r && startAgentWindows(), { defer: true }));
  createEffect(on(ready, (r) => r && startAgentWorktrees(), { defer: true }));
  createEffect(on(ready, (r) => r && startAgentTools(), { defer: true }));
  createEffect(on(ready, (r) => r && startAgentSetup(), { defer: true }));
  createEffect(on(ready, (r) => r && startCli(), { defer: true }));
  createEffect(on(ready, (r) => r && trackAgentFocus(), { defer: true }));

  // Start a session for every terminal tab once, including tabs added later.
  const started = new Set<string>();
  createEffect(() => {
    if (!ready()) return;
    for (const p of app.projects) {
      if (envLocked(p.host)) continue; // they start once it is unlocked
      for (const t of p.tabs) {
        if (!isTerminal(t) || started.has(t.id)) continue;
        started.add(t.id);
        untrack(() => ensureSession(p, t));
      }
    }
  });

  // The accent of the active project drives --accent (see styles.css), unless Settings › Appearance ›
  // Style says one accent for everything: the chosen one, else the theme's.
  createEffect(() => {
    const s = app.settings;
    const accent = s.projectColors === false ? s.accent ?? themeNow().colors.accent : activeProject()?.accent ?? "#7aa2f7";
    document.documentElement.style.setProperty("--accent-raw", accent);
  });

  // Signal colours changed in Settings → Signals override the theme's --state-* tokens.
  createEffect(() => applySignalColors());

  // Git colours changed in Settings → Git override the theme's --git-* tokens.
  createEffect(() => {
    const st = document.documentElement.style, c = app.settings.gitColors ?? {};
    for (const k of ["add", "del", "mod", "ren"] as const) {
      if (c[k]) st.setProperty(`--git-${k}`, c[k]!);
      else st.removeProperty(`--git-${k}`);
    }
    if (app.settings.gitTint === undefined) st.removeProperty("--git-tint");
    else st.setProperty("--git-tint", `${app.settings.gitTint}%`);
  });

  // The theme and fonts from Settings → Appearance. Waits for state.json, because until then the
  // store holds the defaults and would undo the look restored from the last launch.
  createEffect(() => {
    if (!ready()) return;
    const { theme, themeDay, themeNight, fontUi, fontMono, accentKeys, density, corners, chrome, textSize, projectColors, motion } = app.settings;
    applyLook({ theme, themeDay, themeNight, fontUi, fontMono, accentKeys, density, corners, chrome, textSize, projectColors, motion });
    // The title bar, and the system theme web pages see in browser windows.
    const forced = themeOf({ theme });
    getCurrentWindow().setTheme(forced === "system" ? null : forced).catch((e) => console.warn("setTheme failed:", e));
    applyTerminalLook();
  });

  // Your themes from ~/.tri-code/themes/: once state.json is in, then each time the app comes back to
  // the front, so a file dropped into the folder shows up.
  createEffect(() => {
    if (!ready()) return;
    void loadThemes();
  });
  window.addEventListener("focus", () => ready() && void loadThemes());

  // A file dropped where nothing takes it would open in place of the app (lib.rs turns the native
  // drop handler off), with no way back. Places that take files (an issue's images, a terminal
  // window: startFileDrop) handle it first.
  const filesOnly = (e: DragEvent) => !e.defaultPrevented && !!e.dataTransfer?.types.includes("Files");
  onWindows("dragover", (e) => {
    if (!filesOnly(e)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "none";
  });
  onWindows("drop", (e) => filesOnly(e) && e.preventDefault());
  startFileDrop();

  // Warm the active project's `.dev/` so the toolbar chips and sidebar bar have data.
  createEffect(() => {
    if (!ready()) return;
    const p = activeProject();
    const r = p && !envLocked(p.host) && repoOf(p);
    if (r && !untrack(() => dev[r.id]?.loaded)) untrack(() => loadDev(r));
  });

  // Native browser windows draw above HTML, so hide them while an overlay is open.
  // Only the ones under an overlay hide; the tour spotlights anything, so it hides them all.
  // A toast with a time of its own needs you, so it must not be under a page. Read first, so both are tracked.
  createEffect(() => { const needsYou = !!toast()?.ms; const other = overlayOpen(); setBrowsersOverlaid(needsYou || other); });
  createEffect(() => setBrowsersSuspended(tourOpen()));

  // The backdrop and Transparency are the active project's repo's.
  const repo = () => {
    const p = activeProject();
    return p && repoOf(p);
  };
  const see = () => clearLook(repo()?.clear);
  /** What the Second Window draws. */
  const second = () => (
    <div class="app second" classList={{ holding: hintsShown(), ...see().classes }} style={see().vars}>
      <Backdrop project={repo()} />
      <SecondBar />
      <div class="stage">
        <Stage locked={(host) => <div class="empty">Unlock {host} in the main window</div>} />
        <Toast />
      </div>
    </div>
  );
  createEffect(on(ready, (r) => r && startSecond(second, () => overlayOpen() || welcomeOpen() || tourOpen() || usagePopOpen()), { defer: true }));
  createEffect(() => applyTerminalClear());

  return (
    <div class="app" classList={{ rail: app.sidebarCollapsed, peek: sidebarPeek(), holding: hintsShown(), ...see().classes }} style={see().vars}>
      <Backdrop project={repo()} />
      <Sidebar />
      <Toolbar />
      <div class="stage">
        <Stage locked={(host) => <PinPad host={host} />} fallback={<div class="empty">{withKey("Open a project", "open-project")} to get started.</div>} />
        <SetupBanner />
        <Toast />
      </div>
      <StatusBar />
      {/* Drawn in whichever window is in use (second/SecondWindow.tsx). */}
      <div class="overlays" ref={setOverlayLayer}>
        <TabMenu />
        <CtxMenu />
        <AppearancePopover />
        <MediaPopover />
        <SettingsDialog />
        <ThemeSwitch />
        <ThemeDialog />
        <FavPopover />
        <GroupPopover />
        <TunnelPopover />
        <ProfileMenu />
        <DebugMenu />
        <ExtensionMenu />
        <DownloadMenu />
        <Palette />
        <OpenProjectDialog />
        <LinkFolderDialog />
        <TransferAsk />
        <EnvDialog />
        <AccountsDialog />
        <NewWorktreeDialog />
        <WorktreeDialog />
        <AboutDialog />
        <RestartDialog />
        <SignalsPopover />
        <FeedbackPopover />
        <LeftoversPopover />
        <IconPicker />
        <Tour />
        <Welcome />
      </div>
    </div>
  );
}

/** The active project's canvas on this Screen. Another project gets a canvas of its own, except on a
 *  Shared Workspace: there the canvas and its windows stay as they are. */
function Stage(props: { locked: (host: string) => JSX.Element; fallback?: JSX.Element }) {
  const mine = useScreen();
  /** Kept once the last project has closed, for the windows that still let go of it. */
  const project = createMemo<Project | undefined>((was) => activeProject() ?? was);
  const host = createMemo(() => { const p = activeProject(); return p && envLocked(p.host) ? p.host : ""; });
  const canvas = createMemo(() => { const p = activeProject(); return p && !host() ? (isShared(wsOf(p, mine)) ? "shared" : p.id) : ""; });
  return (
    <Show when={activeProject()} fallback={props.fallback}>
      <Show when={host()} keyed>{(h) => props.locked(h)}</Show>
      <Show when={canvas()} keyed>{(_) => <Canvas project={project()!} />}</Show>
    </Show>
  );
}

function Toolbar() {
  const where = () => {
    const p = activeProject();
    return p ? `${isRemote(p) ? `${p.host}:` : ""}${p.path}` : "";
  };

  // The search stays centred (design/search-center.html): the wider side group, as --side, caps the
  // middle track so the search shrinks before it has to leave the centre.
  let top!: HTMLDivElement, left!: HTMLDivElement, right!: HTMLDivElement;
  onMount(() => {
    const ro = new ResizeObserver(() => top.style.setProperty("--side", `${Math.max(left.offsetWidth, right.offsetWidth)}px`));
    ro.observe(left);
    ro.observe(right);
    onCleanup(() => ro.disconnect());
  });

  return (
    <div class="top" ref={top}>
      <div class="top-l" ref={left}>
        <Show when={activeProject()} keyed>
          {(p) => (
            <>
              <WorkspaceBar project={p} />
            </>
          )}
        </Show>
      </div>
      <button
        class="where"
        id="where"
        title={where() ? `${where()} · ${withKey("Go to file", "palette")}` : ""}
        aria-haspopup="dialog"
        aria-expanded={paletteOpen()}
        disabled={!activeProject()}
        onClick={togglePalette}
      >
        <Show when={activeProject()}>
          <HoldFace id="palette"><Icon name="search" size={14} /></HoldFace>
          <span class="wp"><bdi>{where()}</bdi></span>
          <Caps id="palette" class="hover-caps" />
        </Show>
      </button>
      <div class="top-r" ref={right}>
        <InProgressChips />
        <Show when={activeProject()}>
          <button class="tool theme-btn" id="themeBtn" title={withKey("Project appearance", "appearance")} aria-label="Project appearance" onClick={(e) => toggleAppearance(e.currentTarget)}>
            <HoldFace id="appearance"><Icon name="palette" size={14} /></HoldFace>
          </button>
        </Show>
        <Show when={secondSupported && activeProject()}>
          {(p) => (
            <button class="tool second-btn" aria-pressed={secondOpen()} aria-label="Second window" title={withKey(secondOpen() ? "Close the second window" : "Second window: another workspace of this project", "second-window")} onClick={toggleSecond}>
              <HoldFace id="second-window"><Icon name="monitor" size={14} /></HoldFace>
              <Show when={secondOpen()}>on {wsOf(p(), "second") + 1}</Show>
            </button>
          )}
        </Show>
        <button class="tool" id="palBtn" title={withKey("Command palette", "palette")} aria-label="Command palette" onClick={togglePalette}>
          <HoldFace id="palette"><Icon name="square-chevron-right" size={14} /></HoldFace>
        </button>
        <button class="tool" title={withKey("Hotkeys", "help")} aria-pressed={hotkeysOpen()} onClick={toggleHotkeys}>
          <HoldFace id="help">?</HoldFace>
        </button>
      </div>
    </div>
  );
}

function StatusBar() {
  return (
    <div class="status">
      <BranchStatus />
      {/* A chord's message still shows mid-hold: it says why the key did nothing. */}
      <Show when={hintsShown() && !flashMsg() && activeProject()} fallback={<span class="flash">{flashMsg()}</span>}>
        <HoldBar />
      </Show>
      <StatusTimer />
      <SignalCounts />
      <Show when={updateReady()}>
        {(u) => (
          <button class="update" title={`Install tri-code ${u().version} and restart. Local terminal sessions end; remote ones reattach.`} onClick={installUpdate}>
            ↻ Restart to update · {u().version}
          </button>
        )}
      </Show>
      <Show when={phoneStatus().url}>
        <button
          class="bellbtn phonebtn"
          title={`Remote control is on · ${phoneStatus().devices.filter((d) => d.online).length} phone(s) connected · Settings › Remote`}
          aria-label="Remote control"
          onClick={() => openSettings("remote")}
        >
          <Icon name="smartphone" size={13} />
          <Show when={phoneStatus().devices.filter((d) => d.online).length}>{(n) => <span>{n()}</span>}</Show>
        </button>
      </Show>
      <LeftoversChip />
      <button
        class="bellbtn"
        id="feedbackBtn"
        title="Report a bug or suggest a feature"
        aria-label="Feedback"
        aria-haspopup="dialog"
        aria-expanded={feedbackOpen()}
        onClick={(e) => toggleFeedback(e.currentTarget)}
      >
        <Icon name="message-square-plus" size={13} />
      </button>
      <button
        class="bellbtn"
        id="bellBtn"
        classList={{ dnd: app.notify.dnd }}
        title={app.notify.dnd ? "Do not disturb is on · signals and sounds for every project" : "Signals and sounds for every project"}
        aria-label="Signals and sounds"
        aria-haspopup="dialog"
        aria-expanded={signalsOpen()}
        onClick={(e) => toggleSignals(e.currentTarget)}
      >
        <Icon name={app.notify.dnd ? "bell-off" : "bell"} size={13} />
      </button>
      <button class="ver" title="About tri-code: check for updates, changelog" onClick={() => setAboutOpen(true)}>
        v{appVersion}
      </button>
      <Show when={app.settings.claudeUsage !== false}>
        <ClaudeUsage />
      </Show>
      <Show when={app.settings.commandCodeUsage !== false}>
        <CommandCodeUsage />
      </Show>
    </div>
  );
}

/** What the agents are doing across every project. A click goes to the next one that needs you (Alt+U). */
function SignalCounts() {
  const count = (s: string) => app.projects.reduce((n, p) => n + p.tabs.filter((t) => sigOf(t) === s).length, 0);
  const parts = () =>
    (["blocked", "error", "done", "working"] as const)
      .map((s) => ({ s, n: count(s) }))
      .filter((x) => x.n);
  const label = (s: string, n: number) =>
    s === "blocked" ? `${n} need${n === 1 ? "s" : ""} you` : s === "error" ? `${n} error${n === 1 ? "" : "s"}` : `${n} ${s}`;
  return (
    <Show when={parts().length}>
      <button class="sigs" title={parts().some((x) => x.s !== "working") ? withKey("Go to the next agent that needs you", "next-signal") : "Agents at work"} onClick={nextSignal}>
        <HoldKey id="next-signal" when={parts().some((x) => x.s !== "working")} />
        <For each={parts()}>{(x) => <span class={`s-${x.s}`}><span class={`sg s-${x.s}`} />{label(x.s, x.n)}</span>}</For>
      </button>
    </Show>
  );
}

/** The project's "In Progress" issues, next to Appearance. Click a chip to drill in. */
function InProgressChips() {
  return (
    <Show when={activeProject()} keyed>
      {(p) => <ProjectInProgressChips p={p} />}
    </Show>
  );
}

function ProjectInProgressChips(props: { p: NonNullable<ReturnType<typeof activeProject>> }) {
  const p = props.p;
  const r = repoOf(p);
  const list = () => (r ? inProgress(r.id) : []);
  return (
    <Show when={list().length}>
      <div class="prog" role="group" aria-label="In Progress issues">
        <For each={list().slice(0, 2)}>
          {(i) => {
            const run = () => runningEntry(r!.id)?.issue_id === issueKey(i);
            return (
              <button
                classList={{ run: run() }}
                title={`${slugOf(dev[r!.id], i)} · ${i.title} · In Progress${run() ? " · timer running" : ""}. Click to open`}
                onClick={() => openIssuePanel(p!, issueKey(i))}
              >
                <span class="sd" style={{ background: stateOf(dev[r!.id], i)?.color ?? "#f59e0b" }} />
                <span class="sid">{slugOf(dev[r!.id], i)}</span>
                <span class="pt">{i.title}</span>
                <Show when={run()}>
                  <span class="pe"><i class="rec" />{formatHm(clock() - Date.parse(runningEntry(r!.id)!.started_at))}</span>
                </Show>
              </button>
            );
          }}
        </For>
        <Show when={list().length > 2}>
          <button class="more" title={`${list().slice(2).map((i) => slugOf(dev[r!.id], i)).join(", ")} · open the list`} onClick={() => openIssuePanel(p!)}>
            +{list().length - 2}
          </button>
        </Show>
      </div>
    </Show>
  );
}

/** Running Entry and the day's total, in the status line. */
function StatusTimer() {
  const repo = () => {
    const a = activeProject();
    return a && repoOf(a);
  };
  const d = () => {
    const p = repo();
    return p ? dev[p.id] : undefined;
  };
  const run = () => {
    const p = repo();
    return p ? runningEntry(p.id) : null;
  };
  return (
    <Show when={d()?.connected}>
      <span class="timer">
        <Show when={run()}>
          {(r) => {
            const issue = () => d()!.issues.find((i) => issueKey(i) === r().issue_id);
            return (
              <>
                <i class="rec" />
                <Show when={issue()}>{(x) => <b>{slugOf(d(), x())}</b>}</Show>{" "}
                {formatHms(clock() - Date.parse(r().started_at))} ·{" "}
              </>
            );
          }}
        </Show>
        today {repo() ? formatHm(todayTotal(repo()!.id)) : "0m"}
      </span>
    </Show>
  );
}

/** The active project's branch and changes, like `git status --short`; nothing when it is not a repo. */
function BranchStatus() {
  const [hover, setHover] = createSignal<DOMRect | null>(null);
  const project = () => activeProject();
  const fl = () => {
    const p = project();
    return p ? folderStatus[p.id] : undefined;
  };
  const st = () => {
    const p = project();
    if (!p) return undefined;
    return branchStatus[p.id] ?? (fl()?.length === 1 ? fl()![0].status : undefined);
  };
  const tick = () => {
    const p = activeProject();
    if (p && !document.hidden) void peekStatus(p);
  };
  createEffect(on(() => app.activeProject, tick));
  // Every 10s locally, every 30s over ssh; and when the window comes back.
  let n = 0;
  const timer = setInterval(() => {
    const p = activeProject();
    if (p && (!isRemote(p) || ++n % 3 === 0)) tick();
  }, 10_000);
  window.addEventListener("focus", tick);
  onCleanup(() => (clearInterval(timer), window.removeEventListener("focus", tick)));

  return (
    <Show
      when={fl() && fl()!.length > 1}
      fallback={
        <Show when={st()}>
          {(s) => (
            <>
              <button
                class="gstat"
                aria-label="Git status · open the git window"
                onClick={() => project() && openGitPanel(project()!)}
                onMouseEnter={(e) => setHover(e.currentTarget.getBoundingClientRect())}
                onMouseLeave={() => setHover(null)}
              >
                <Icon name="git-branch" size={12} />
                <span class="nm" classList={{ det: !s().branch }}>{s().branch ?? `HEAD ${s().commits[0]?.sha.slice(0, 7) ?? ""}`}</span>
                <Show when={s().files.length}><span>*</span></Show>
                <Show when={aheadBehind(s())}><span class="ab">{aheadBehind(s())}</span></Show>
                <ChangeCounts s={s()} />
              </button>
              <Show when={hover()}>{(r) => <GitStatusPop s={s()} at={r()} />}</Show>
            </>
          )}
        </Show>
      }
    >
      <button
        class="gstat"
        aria-label="Git status · a folder of repos · open the git window"
        onClick={() => project() && openGitPanel(project()!)}
        onMouseEnter={(e) => setHover(e.currentTarget.getBoundingClientRect())}
        onMouseLeave={() => setHover(null)}
      >
        <Icon name="git-branch" size={12} />
        <span class="nm">{fl()!.length} repos</span>
        <Show when={fl()!.some((r) => (r.status?.files.length ?? 0) > 0)}><span>*</span></Show>
        <FolderCounts repos={fl()!} />
      </button>
      <Show when={hover()}>{(r) => <FolderStatusPop repos={fl()!} at={r()} />}</Show>
    </Show>
  );
}

/** The sum of a folder's repos' changes, in the same + ~ − ? symbols as ChangeCounts. */
function FolderCounts(props: { repos: RepoStatus[] }) {
  const n = () => {
    const out = { A: 0, M: 0, D: 0, U: 0 };
    for (const r of props.repos) for (const c of r.status?.files ?? []) out[kindOf(c)]++;
    return out;
  };
  const parts = () =>
    ([["A", "+"], ["M", "~"], ["D", "−"], ["U", "?"]] as const)
      .filter(([k]) => n()[k])
      .map(([k, sym]) => ({ k, t: `${sym}${n()[k]}` }));
  return (
    <Show when={parts().length}>
      <span class="cnt"><For each={parts()}>{(x) => <span class={x.k}>{x.t}</span>}</For></span>
    </Show>
  );
}

function FolderStatusPop(props: { repos: RepoStatus[]; at: DOMRect }) {
  const changed = () => props.repos.reduce((n, r) => n + (r.status?.files.length ?? 0), 0);
  return (
    <div class="gstat-pop" style={{ left: `${Math.min(props.at.left, window.innerWidth - 392)}px`, bottom: `${window.innerHeight - props.at.top + 6}px` }}>
      <div class="ph">
        <b>{props.repos.length} repos</b>
        <span>{changed() ? `${changed()} changed across the folder` : "nothing to commit anywhere"}</span>
      </div>
      <For each={props.repos}>
        {(r) => (
          <div class="repo-line">
            <span class="rn">{r.repo || "project"}</span>
            <span class="rb">{r.status?.branch ?? "—"}</span>
            <span class="rc" classList={{ warn: (r.status?.files.length ?? 0) > 0, bad: !!r.error }}>
              {r.error ? "error" : r.status?.files.length ? `${r.status.files.length} changed` : "clean"}
            </span>
          </div>
        )}
      </For>
      <div class="pf">Click to open the git window{keyOf("git") ? ` · ${keyOf("git")}` : ""}</div>
    </div>
  );
}

function aheadBehind(s: GitStatus): string {
  const up = unpushed(s);
  return [up ? `↑${up}` : "", s.upstream && s.behind ? `↓${s.behind}` : ""].filter(Boolean).join(" ");
}

/** Short-status letter for a change: added, deleted, untracked, else modified. */
const kindOf = (c: Change) => (c.x === "?" ? "U" : c.x === "A" ? "A" : c.x === "D" || c.y === "D" ? "D" : "M");

function ChangeCounts(props: { s: GitStatus }) {
  const parts = () => {
    const n = { A: 0, M: 0, D: 0, U: 0 };
    for (const c of props.s.files) n[kindOf(c)]++;
    return ([["A", "+"], ["M", "~"], ["D", "−"], ["U", "?"]] as const).filter(([k]) => n[k]).map(([k, sym]) => ({ k, t: `${sym}${n[k]}` }));
  };
  return (
    <Show when={parts().length}>
      <span class="cnt"><For each={parts()}>{(x) => <span class={x.k}>{x.t}</span>}</For></span>
    </Show>
  );
}

function GitStatusPop(props: { s: GitStatus; at: DOMRect }) {
  const s = () => props.s;
  const sections = () => [
    { title: "Staged", list: s().files.filter(isStaged), code: (c: Change) => c.x },
    { title: "Changes", list: s().files.filter((c) => isUnstaged(c) && c.x !== "?"), code: (c: Change) => c.y },
    { title: "Untracked", list: s().files.filter((c) => c.x === "?"), code: () => "?" },
  ].filter((x) => x.list.length);
  const tracking = () =>
    !s().branch ? `detached at ${s().commits[0]?.sha.slice(0, 7) ?? "HEAD"}`
    : !s().upstream ? "no upstream · not pushed yet"
    : `tracking ${s().upstream}${s().ahead || s().behind ? ` · ↑${s().ahead} ↓${s().behind}` : " · up to date"}`;
  const cls = (code: string) => (code === "?" ? "U" : code === "A" || code === "D" ? code : "M");
  return (
    <div class="gstat-pop" style={{ left: `${Math.min(props.at.left, window.innerWidth - 392)}px`, bottom: `${window.innerHeight - props.at.top + 6}px` }}>
      <div class="ph">
        <b>{s().branch ?? "HEAD"}</b>
        <span>{tracking()}</span>
      </div>
      <Show when={s().files.length} fallback={<div class="clean">Nothing to commit, working tree clean.</div>}>
        <For each={sections()}>
          {(sec) => (
            <>
              <div class="sec">{sec.title} · {sec.list.length}</div>
              <For each={sec.list.slice(0, 8)}>
                {(c) => <div class="f"><span class={`s ${cls(sec.code(c))}`}>{sec.code(c)}</span><span class="p">{c.path}</span></div>}
              </For>
              <Show when={sec.list.length > 8}><div class="more">+{sec.list.length - 8} more</div></Show>
            </>
          )}
        </For>
      </Show>
      <div class="pf">Click to open the git window{keyOf("git") ? ` · ${keyOf("git")}` : ""}</div>
    </div>
  );
}
