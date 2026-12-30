// Window hotkeys. Every binding is a Hotkey Modifier chord (Alt unless Settings makes it Cmd, see
// modkey.ts) from the Keymap (keymap.ts), matched on e.code, so plain keys, Ctrl chords and
// terminal input keep reaching xterm. Listens in the capture phase so handled keys never reach
// the terminal.

import { listen } from "@tauri-apps/api/event";
import { Project, Tab, activePage, activeProject, addTab, app, canvasTabs, focusedTab, ownerOf, setRatio, shownOn, space } from "../shared/state/state";
import { activeElement, documentOf, isField, onWindows, toScreen, windowOf } from "../shared/screens";
import { secondSupported, toggleSecond } from "./second/SecondWindow";
import { focusDir, requestClose, swapDir } from "./Canvas";
import { appearanceOpen, closeAppearance, toggleAppearance } from "../modules/appearance";
import { escapeSettings, closeTabMenu, setHotkeyRunner, settingsOpen, tabMenuOpen, toggleHotkeys } from "../shared/nav";
import { aboutOpen, setAboutOpen } from "./About";
import { closeOpenProject, openProjectDialog, openProjectOpen, closeEnvDialog, envDialogOpen } from "../modules/environments";
import { closeLinkDialog, linkDialogOpen } from "../modules/linked-folders";
import { closeWelcome, welcomeOpen } from "../modules/welcome";
import { toggleSidebar } from "./Sidebar";
import { closeNewWorktree, newWorktreeOpen, openNewWorktree } from "../modules/worktrees";
import { closeCtxMenu, ctxMenuOpen } from "../shared/ui/ctxmenu";
import {
  closeFavEdit, favEditOpen, closeGroupEdit, groupEditOpen, closeTunnelPop, tunnelPopOpen, closeProfileMenu, profileMenuOpen, closeDebugMenu,
  debugMenuOpen, closeExtensionMenu, extensionMenuOpen, closeDownloadMenu, downloadMenuOpen, browserKeys, focusApp, nativeBrowsers, pageOfLabel,
} from "../modules/browser";
import { openIssuePanel } from "../modules/issues";
import { closeTransferAsk, openEditor, transferAskOpen } from "../modules/editor";
import { openDockerPanel } from "../modules/docker";
import { openMonitorPanel } from "../modules/monitor";
import { openNewsPanel } from "../modules/news";
import { accountsOpen, closeAccounts, openWhatsAppPanel } from "../modules/whatsapp";
import { openCalcPanel } from "../modules/calc";
import { openWorkflowPanel } from "../modules/workflows";
import { openGitPanel } from "../modules/git";
import { openDbWindow } from "../modules/db";
import { diffKeys } from "../shared/text/DiffView";
import { agentForKey, launchAgent, newShell, openAgentsPanel, recording } from "../modules/agents";
import { closeIconPicker, iconPickerOpen } from "../shared/ui/lucide";
import { closePalette, paletteOpen, togglePalette } from "./Palette";
import { closeThemeDialog, closeThemeSwitch, themeDialogOpen, themeSwitchOpen, toggleThemeSwitch } from "./settings/ThemeSettings";
import { cycleLayout, makeMain, maximize, minimise, restoreLast, stepGap, stepProject, stepWorkspace, workspace } from "./commands";
import { sendWindow } from "./send";
import { nextSignal, closeSignals, signalsOpen } from "../modules/signals";
import { closeFeedback, feedbackOpen } from "./Feedback";
import { closeUsagePop, usagePopOpen } from "../modules/usage";
import { closeLeftovers, leftoversOpen } from "../modules/leftovers";
import { closeMediaPop, mediaPlayPause, mediaPopOpen, mediaSkip } from "../modules/media";
import { flash } from "../shared/ui/ui";
import { hasSelection } from "../modules/terminal";
import { ACTIONS, BROWSER_ACTIONS, actionFor, editorKey, isKey, keysOf } from "../shared/keys/keymap";
import { createEffect, createRoot } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { hintChord, hintDown, hintsShown, hintUp, isHintModifier } from "../shared/keys/hints";
import { modDown } from "../shared/keys/modkey";

const DIRS: Record<string, [number, number]> = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] };

/** With Cmd as the modifier, Cmd+C and Cmd+X copy and cut while text is selected. */
function textChord(e: KeyboardEvent, f: Tab | undefined): boolean {
  if (!e.metaKey || e.shiftKey || e.ctrlKey || (e.code !== "KeyC" && e.code !== "KeyX")) return false;
  const el = activeElement();
  const field = isField(el) ? el.selectionStart !== el.selectionEnd : false;
  return field || !!windowOf().getSelection()?.toString() || (!!f && hasSelection(f.id));
}

/** A text field (not a terminal's), popover or dialog keeps Cmd+Enter: it sends, runs or commits.
 *  Ctrl+Enter never reaches the Keymap in Cmd mode, so Cmd must not be stolen for New shell either. */
function fieldEnter(e: KeyboardEvent): boolean {
  if (!e.metaKey || (e.code !== "Enter" && e.code !== "NumpadEnter")) return false;
  const el = activeElement() as HTMLElement | null;
  if (!el || el.closest(".xterm")) return false;
  return !!el.closest(".pop, [role=dialog]") || el.isContentEditable || (isField(el) && !["button", "checkbox", "radio"].includes(el.type));
}

/** The keyboard is in window `f` (its bar or address), or nowhere in particular: not a dialog or popover. */
function inWindow(f: Tab): boolean {
  const el = activeElement();
  return !el || el.tagName === "BODY" || !!el.closest(`[data-tab="${f.id}"]`);
}

/** Run one Keymap action for the active project. Returns false to let the key through. */
function run(id: string, p: Project, f: Tab | undefined): boolean {
  const [verb, arg] = id.split("-");
  const d = DIRS[arg];
  if (verb === "focus" && d) {
    if (!focusDir(p, d[0], d[1])) flash("no window that way");
    return true;
  }
  if (verb === "swap" && d) {
    if (!swapDir(p, d[0], d[1])) flash("nothing to swap with that way");
    return true;
  }
  if (verb === "split" && d) {
    if (space(p).layout !== "master" || canvasTabs(p).length < 2) {
      flash("only Main + stack has a resizable split");
    } else {
      const ratio = Math.min(0.8, Math.max(0.2, space(p).ratio + d[0] * 0.05));
      setRatio(p.id, ratio);
      flash(`main ${Math.round(ratio * 100)}%`);
    }
    return true;
  }
  if (verb === "ws") {
    workspace(p, Number(arg) - 1);
    return true;
  }
  if (verb === "send" || verb === "move") {
    if (!f) flash(`no window to ${verb}`);
    else sendWindow(p, f, Number(arg) - 1, verb === "move");
    return true;
  }

  switch (id) {
    case "term-like":
      newShell(p);
      return true;
    case "browser":
      addTab(p.id, "browser");
      flash("new browser");
      return true;
    case "issues":
      openIssuePanel(p);
      return true;
    case "files":
      openEditor(p);
      return true;
    case "git":
      openGitPanel(p);
      return true;
    case "db":
      openDbWindow(p);
      return true;
    case "docker":
      openDockerPanel(p);
      return true;
    case "monitor":
      openMonitorPanel(p);
      return true;
    case "news":
      openNewsPanel(p);
      return true;
    case "whatsapp":
      openWhatsAppPanel(p);
      return true;
    case "calc":
      openCalcPanel(p);
      return true;
    case "workflows":
      openWorkflowPanel(p);
      return true;
    case "agents":
      openAgentsPanel(p);
      return true;
    case "diff":
      if (!f || !diffKeys.get(f.id)?.()) flash(f?.kind === "editor" ? "no changes since HEAD" : "no diff here");
      return true;
    case "close":
      if (!f) return false;
      requestClose(f.id);
      return true;
    case "maximize":
      if (!f) return false;
      maximize(p, f);
      return true;
    case "minimise":
      if (!f) return false;
      minimise(p, f);
      return true;
    case "restore-last":
      restoreLast(p);
      return true;
    case "main":
      if (!f) return false;
      makeMain(p, f);
      return true;
    case "layout":
      cycleLayout(p);
      return true;
    case "gap-less":
    case "gap-more":
      stepGap(id === "gap-more" ? 1 : -1);
      return true;
    case "help":
      toggleHotkeys();
      return true;
    case "sidebar":
      toggleSidebar();
      return true;
    case "appearance":
      toggleAppearance();
      return true;
    case "next-signal":
      nextSignal();
      return true;
    case "media-play":
      mediaPlayPause();
      return true;
    case "media-next":
      mediaSkip("next");
      return true;
    case "media-prev":
      mediaSkip("prev");
      return true;
    case "second-window":
      if (!secondSupported) return false;
      toggleSecond();
      return true;
    case "new-worktree":
      if (newWorktreeOpen()) closeNewWorktree();
      else openNewWorktree(p);
      return true;
    case "project-prev":
    case "project-next":
      stepProject(p, id === "project-next" ? 1 : -1);
      return true;
    case "workspace-prev":
    case "workspace-next":
      stepWorkspace(p, id === "workspace-next" ? 1 : -1);
      return true;
  }
  return false;
}

/** Actions that work with no project yet: they are how the first one is opened. */
function runAnywhere(id: string): boolean {
  if (id === "palette") togglePalette();
  else if (id === "theme-switch") toggleThemeSwitch();
  else if (id === "open-project") openProjectOpen() ? closeOpenProject() : openProjectDialog();
  else if (id === "help") toggleHotkeys();
  else return false;
  return true;
}

function onKey(e: KeyboardEvent) {
  // The agents window or Settings is recording a hotkey: the chord (and Escape) are its to take.
  if (recording()) return;
  // The modifier on its own is not a chord: the focused window keeps the key (a terminal wants
  // Alt), and the Hold Hints start their clock. Any other key means a chord, not a hint gesture.
  if (isHintModifier(e)) {
    hintDown();
    return;
  }
  hintChord(e.key === "Shift" || e.key === "Control");
  // A keyup the OS took from us (focus kept) would leave the hints up: the modifier is not down.
  if (hintsShown() && !modDown(e)) hintUp();
  // Escape closes the overlays first; it is never bound on its own.
  if (e.code === "Escape" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
    if (ctxMenuOpen()) closeCtxMenu();
    else if (iconPickerOpen()) closeIconPicker();
    else if (paletteOpen()) closePalette();
    else if (themeSwitchOpen()) closeThemeSwitch();
    else if (themeDialogOpen()) closeThemeDialog();
    else if (aboutOpen()) setAboutOpen(false);
    else if (envDialogOpen()) closeEnvDialog();
    else if (accountsOpen()) closeAccounts();
    else if (openProjectOpen()) closeOpenProject();
    else if (linkDialogOpen()) closeLinkDialog();
    else if (transferAskOpen()) closeTransferAsk();
    else if (welcomeOpen()) closeWelcome();
    else if (newWorktreeOpen()) closeNewWorktree();
    else if (mediaPopOpen()) closeMediaPop();
    else if (appearanceOpen()) closeAppearance();
    else if (settingsOpen()) escapeSettings();
    else if (signalsOpen()) closeSignals();
    else if (feedbackOpen()) closeFeedback();
    else if (usagePopOpen()) closeUsagePop();
    else if (leftoversOpen()) closeLeftovers();
    else if (tabMenuOpen()) closeTabMenu();
    else if (favEditOpen()) closeFavEdit();
    else if (groupEditOpen()) closeGroupEdit();
    else if (tunnelPopOpen()) closeTunnelPop();
    else if (profileMenuOpen()) closeProfileMenu();
    else if (debugMenuOpen()) closeDebugMenu();
    else if (extensionMenuOpen()) closeExtensionMenu();
    else if (downloadMenuOpen()) closeDownloadMenu();
    else return;
    e.preventDefault();
    e.stopPropagation();
    return;
  }

  const p = activeProject();
  const f = p && focusedTab(p);
  if (textChord(e, f) || fieldEnter(e)) return;
  // A focused browser window's own keys come before window hotkeys, as the editor's do: with Cmd
  // as the modifier, Cmd+L, Cmd+W and Cmd+D are the browser's, as in Safari or Chrome.
  const act = f?.kind === "browser" && inWindow(f) ? BROWSER_ACTIONS.find((a) => isKey(a, e)) : undefined;
  if (act && f) {
    browserKeys.get(f.id)?.(act, false);
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  const id = actionFor(e);
  // The focused editor's own actions (fold recursively and the rest) come before window hotkeys.
  let done = editorKey(e);
  if (!done && id) done = runAnywhere(id) || (!!p && run(id, p, f));
  else if (!done && p) {
    const a = agentForKey(e, p);
    if (a) {
      launchAgent(p, a);
      done = true;
    }
  }
  if (done) {
    e.preventDefault();
    e.stopPropagation();
  }
}

/** Run a Keymap action as its key would, for the active project: the tour's keys can be clicked
 *  (through shared/nav's `runHotkey`, so the Tour doesn't import this file). */
function runHotkey(id: string): boolean {
  const p = activeProject();
  return runAnywhere(id) || (!!p && run(id, p, focusedTab(p)));
}
setHotkeyRunner(runHotkey);

let installed = false;

/** The modifier came up: whatever the hold drew goes away. */
function onKeyUp(e: KeyboardEvent) {
  if (isHintModifier(e)) hintUp();
}

/** When Alt+Space last arrived, by either road, so the other road's copy is dropped. */
const altSpaceAt = { real: 0, relayed: 0 };
const SAME_PRESS_MS = 250;
const isAltSpace = (e: KeyboardEvent) => e.code === "Space" && e.altKey && !e.metaKey;

/** WebView2 gives Alt+Space to Windows (the window menu), not the page; altspace.rs takes it back
 *  and emits `alt-space`. Replayed as a keydown, it reaches the hotkeys and the key recorders. */
function relayAltSpace(p: { shift: boolean; ctrl: boolean }) {
  if (Date.now() - altSpaceAt.real < SAME_PRESS_MS) return;
  altSpaceAt.relayed = Date.now();
  const init = { code: "Space", key: " ", altKey: true, shiftKey: p.shift, ctrlKey: p.ctrl, bubbles: true, cancelable: true };
  (activeElement() ?? documentOf().body).dispatchEvent(new KeyboardEvent("keydown", init));
}

/** A real Alt+Space keydown right after the relayed one is the same press: drop it. */
function dedupeAltSpace(e: KeyboardEvent) {
  if (!e.isTrusted || !isAltSpace(e)) return;
  if (Date.now() - altSpaceAt.relayed < SAME_PRESS_MS) {
    e.preventDefault();
    e.stopImmediatePropagation();
  } else altSpaceAt.real = Date.now();
}

/** A chord as browser/keys.rs matches it against a key pressed in a page. */
type PageChord = { code: string; ctrl: boolean; alt: boolean; shift: boolean; meta: boolean };

/** Every chord a browser page hands over (browser/keys.rs): the window hotkeys, the Commands' and
 *  the Browser keys. Anything else stays the page's. */
function pageChords(): PageChord[] {
  const meta = app.settings.modKey === "meta";
  const held = (c: { code: string; ctrl?: boolean; shift?: boolean }): PageChord => ({ code: c.code, ctrl: !!c.ctrl, shift: !!c.shift, alt: !meta, meta });
  // A page can't say whether it has a selection, so Cmd+C and Cmd+X stay its copy and cut.
  const copyKey = (c: PageChord) => c.meta && !c.ctrl && !c.shift && (c.code === "KeyC" || c.code === "KeyX");
  const out = ACTIONS.filter((a) => !a.text).flatMap((a) => keysOf(a.id).map(held)).filter((c) => !copyKey(c));
  for (const a of app.agents) if (a.hotkey && !copyKey(held(a.hotkey))) out.push(held(a.hotkey));
  for (const id of BROWSER_ACTIONS) {
    for (const c of keysOf(id)) if (!c.then) out.push({ code: c.code, ctrl: !!c.ctrl, shift: !!c.shift, alt: false, meta: !!c.meta });
  }
  return out;
}

type PageKey = PageChord & { label: string; repeat: boolean };

/** A key a browser page handed over: a Browser key runs on its window, anything else as if pressed
 *  in the app. When that leaves another window focused, the app takes the keyboard back. */
function onPageKey(k: PageKey) {
  const page = pageOfLabel(k.label);
  // Pressed in a page of the Second Window (or the main one), it acts there.
  const owner = page && ownerOf(page.tab.id), home = owner && shownOn(owner, page.tab);
  if (home) toScreen(home);
  const init = { code: k.code, ctrlKey: k.ctrl, altKey: k.alt, shiftKey: k.shift, metaKey: k.meta, repeat: k.repeat, bubbles: true, cancelable: true };
  const e = new KeyboardEvent("keydown", init);
  const act = page && BROWSER_ACTIONS.find((a) => isKey(a, e));
  if (act) return browserKeys.get(page.tab.id)?.(act, true);
  onKey(e);
  requestAnimationFrame(() => {
    const p = activeProject();
    const f = p && focusedTab(p);
    if (!page || !f || f.id !== page.tab.id || activePage(f)?.id !== page.pageId) focusApp();
  });
}

/** Register the window keydown listener once (called from App's onMount). */
export function installHotkeys() {
  if (installed) return;
  installed = true;
  // First, so a duplicate never reaches onKey or a key recorder.
  onWindows("keydown", dedupeAltSpace, { capture: true });
  if ("__TAURI_INTERNALS__" in window) void listen<{ shift: boolean; ctrl: boolean }>("alt-space", (e) => relayAltSpace(e.payload));
  if ("__TAURI_INTERNALS__" in window && nativeBrowsers) {
    void listen<PageKey>("browser-key", (e) => onPageKey(e.payload));
    createRoot(() => createEffect(() => {
      invoke("browser_keys", { keys: pageChords() }).catch((err) => console.warn("browser_keys failed:", err));
    }));
  }
  onWindows("keydown", onKey, { capture: true });
  onWindows("keyup", onKeyUp, { capture: true });
  // Alt+Tab and the rest take the keyup to another window; leaving the app must not leave hints up.
  onWindows("blur", hintUp);
}
