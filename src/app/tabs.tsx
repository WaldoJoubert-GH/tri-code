// The toolbar's tab strip: the active workspace's windows as quiet underline tabs, then a `+`
// that opens the New window menu. The strip is "go to an open window", the menu is "make a new
// one". Chosen from design/tabs.html (variant E): the six labelled `+ kind` buttons it replaces
// took about 330px of the 34px toolbar — the widest thing in it — and said nothing about what
// was already open.

import { For, Show, createMemo } from "solid-js";
import { Project, Tab, TabKind, activePage, activeProject, addTab, agentOf, focusTab, lastMinimised, live, ownerOf, projectById, space, tabName, tabProfile, visibleTabs, wsOf } from "../shared/state/state";
import { documentOf, useScreen } from "../shared/screens";
import { profileColor, profilesInUse, nativeBrowsers } from "../modules/browser";
import { openEditor } from "../modules/editor";
import { openIssuePanel } from "../modules/issues";
import { openGitPanel } from "../modules/git";
import { openDbWindow } from "../modules/db";
import { openDockerPanel } from "../modules/docker";
import { openMonitorPanel } from "../modules/monitor";
import { openNewsPanel } from "../modules/news";
import { openWhatsAppPanel } from "../modules/whatsapp";
import { openCalcPanel } from "../modules/calc";
import { openWorkflowPanel } from "../modules/workflows";
import { hotkeyKeys, hotkeyProblem, launchAgent, offeredIn, openAgentsPanel } from "../modules/agents";
import { Icon } from "../shared/ui/lucide";
import { SIG_TEXT, sigOf } from "../modules/signals";
import { flash } from "../shared/ui/ui";
import { requestClose } from "./Canvas";
import { setRenaming } from "./winname";
import { Popover } from "../shared/ui/Popover";
import { groupKeys, heldKeys } from "../shared/keys/keymap";
import { Caps, HoldFace, KeyList } from "../shared/keys/Keys";
import { hintsShown, holdMenuShown } from "../shared/keys/hints";
import { type TabMenuAt, closeTabMenu, tabMenu, tabMenuOpen, toggleTabMenu } from "../shared/nav";

/** Lucide icons of the windows that aren't terminals (those show their agent's icon); the palette's New commands use the same. */
const GLYPH: Record<Exclude<TabKind, "term">, string> = {
  browser: "globe", issues: "list-todo", editor: "file-code", git: "git-branch", agents: "settings-2", db: "database", docker: "container", monitor: "activity", news: "rss", calc: "calculator", workflow: "workflow", whatsapp: "message-circle",
};

/** The panels the New window menu offers under the agents, with the key that also opens one. */
const PANELS: { kind: Exclude<TabKind, "term">; /** The Keymap action that also opens it. */ key: string }[] = [
  { kind: "browser", key: "browser" },
  { kind: "issues", key: "issues" },
  { kind: "editor", key: "files" },
  { kind: "git", key: "git" },
  { kind: "db", key: "db" },
  { kind: "docker", key: "docker" },
  { kind: "monitor", key: "monitor" },
  { kind: "news", key: "news" },
  { kind: "whatsapp", key: "whatsapp" },
  { kind: "calc", key: "calc" },
  { kind: "workflow", key: "workflows" },
  { kind: "agents", key: "agents" },
];

/** What the strip shows for a window. An editor is named by the file it shows. */
const label = (t: Tab) => (t.kind === "editor" ? (t.path ?? "").split("/").pop() || "editor" : tabName(t));

/** A window's glyph: its agent's lucide icon for a terminal or web app, else the kind's. */
function Glyph(props: { tab: Tab }) {
  const agentIcon = () => agentOf(props.tab)?.icon ?? (props.tab.kind === "term" ? "square-terminal" : "globe");
  return (
    <Show when={props.tab.kind !== "term" && !props.tab.agent} fallback={<Icon name={agentIcon()} size={13} class="glyph" />}>
      <Icon name={GLYPH[props.tab.kind as Exclude<TabKind, "term">]} size={13} class="glyph" />
    </Show>
  );
}

/** Tooltip detail: the live process title, the browser address, or the file's path. */
function hint(t: Tab): string {
  if (t.kind === "editor") return t.path ?? "";
  if (t.kind === "browser") return activePage(t)?.url ?? "";
  return live[t.id]?.title ?? "";
}

/** Open a panel; the singleton ones are opened or focused, never duplicated. */
function newPanel(p: Project, kind: (typeof PANELS)[number]["kind"]) {
  if (kind === "issues") return openIssuePanel(p);
  if (kind === "editor") return void openEditor(p);
  if (kind === "git") return void openGitPanel(p);
  if (kind === "agents") return void openAgentsPanel(p);
  if (kind === "db") return void openDbWindow(p);
  if (kind === "docker") return void openDockerPanel(p);
  if (kind === "monitor") return void openMonitorPanel(p);
  if (kind === "news") return void openNewsPanel(p);
  if (kind === "whatsapp") return void openWhatsAppPanel(p);
  if (kind === "calc") return void openCalcPanel(p);
  if (kind === "workflow") return void openWorkflowPanel(p);
  addTab(p.id, kind);
  flash(`new ${kind}`);
}

/** Mount once (in App). Under its `+`; closes on an outside pointerdown, and Escape is handled in hotkeys.ts. */
export function TabMenu() {
  /** The menu a click opened, or the one holding the modifier opens under the `+`. */
  const shown = createMemo((): TabMenuAt | null => {
    const open = tabMenu();
    if (open) return open;
    const p = holdMenuShown() ? activeProject() : undefined;
    const anchor = p && documentOf().querySelector<HTMLElement>(".tab-add");
    return p && anchor ? { projectId: p.id, anchor } : null;
  });

  return (
    <Show when={shown()} keyed>
      {(m) => (
        <Show when={projectById(m.projectId)} keyed>
          {(p) => (
            <Popover class={`tabmenu${hintsShown() ? " held" : ""}`} role="menu" label="New window" anchor={m.anchor} side="below" gap={5} keep=".tab-add" onClose={closeTabMenu}>
              <div class="mt">New window</div>
              <For each={offeredIn(p)}>
                {(a) => (
                  <button
                    role="menuitem"
                    onClick={() => {
                      closeTabMenu();
                      launchAgent(p, a);
                    }}
                  >
                    <span class="mslot"><HoldFace keys={a.hotkey && !hotkeyProblem(a) ? heldKeys(a.hotkey) : undefined}><Icon name={a.icon} size={13} class="glyph" /></HoldFace></span>
                    {a.name || "untitled"}
                    <Show when={!hintsShown() && a.hotkey && !hotkeyProblem(a) && a.hotkey}>{(h) => <KeyList keys={hotkeyKeys(h())} />}</Show>
                  </button>
                )}
              </For>
              <div class="msep" />
              <For each={PANELS}>
                {(k) => (
                  <button
                    role="menuitem"
                    onClick={() => {
                      closeTabMenu();
                      newPanel(p, k.kind);
                    }}
                  >
                    <span class="mslot"><HoldFace id={k.key}><span class="glyph" aria-hidden="true"><Icon name={GLYPH[k.kind]} size={15} /></span></HoldFace></span>
                    {k.kind === "agents" ? "commands" : k.kind === "db" ? "database" : k.kind}
                    <Show when={!hintsShown()}><Caps id={k.key} /></Show>
                  </button>
                )}
              </For>
            </Popover>
          )}
        </Show>
      )}
    </Show>
  );
}

/** The keys with no control to sit on, in the order the Hold Bar gives up room from the right. */
const NO_CONTROL = [
  { label: "shell", ids: ["term-like"] },
  { label: "workspace", ids: ["workspace-prev", "workspace-next"] },
  { label: "gap", ids: ["gap-less", "gap-more"] },
  { label: "swap", ids: ["swap-left", "swap-down", "swap-up", "swap-right"] },
  { label: "move", ids: ["move-1", "move-2", "move-3", "move-4", "move-5", "move-6"] },
  { label: "send", ids: ["send-1", "send-2", "send-3", "send-4", "send-5", "send-6"] },
  { label: "split", ids: ["split-left", "split-right"] },
];

/** The status line while the modifier is held: the keys with no control. It has the room, and no webview ever covers it. */
export function HoldBar() {
  return (
    <span class="holdbar" aria-hidden="true">
      <For each={NO_CONTROL}>
        {(g) => <span class="lbl">{g.label}<KeyList keys={groupKeys(g.ids)} /></span>}
      </For>
    </span>
  );
}

/** The workspace's windows, in tiling order, plus `+`. */
export function TabStrip(props: { project: Project }) {
  const mine = useScreen();
  const ws = () => wsOf(props.project, mine);
  return (
    <div class="tabs" role="group" aria-label="Windows on this workspace">
      <For each={visibleTabs(props.project, ws())}>
        {(t) => (
          <button
            class="tab"
            classList={{ min: !!t.min, "by-agent": t.by === "agent" }}
            aria-pressed={!t.min && space(props.project, ws()).focus === t.id}
            title={`${tabName(t)}${hint(t) ? " · " + hint(t) : ""}${sigOf(t) ? " · " + SIG_TEXT[sigOf(t)!] : ""}${t.min ? " · minimised, click to bring back" : ""} · ${t.kind === "term" && !t.min && space(props.project, ws()).focus === t.id ? " · click to rename" : ""} · middle-click to close`}
            // A click on the focused terminal's tab renames it, as its title bar's name does.
            onClick={() => (t.kind === "term" && !t.min && space(props.project, ws()).focus === t.id ? setRenaming(t.id) : focusTab(props.project.id, t.id))}
            // Middle-click closes the window, as the title bar's × does (with the same undo toast).
            // The press is stopped too, or Windows starts its autoscroll over the strip.
            onMouseDown={(e) => e.button === 1 && e.preventDefault()}
            onAuxClick={(e) => {
              if (e.button !== 1) return;
              e.preventDefault();
              requestClose(t.id);
            }}
          >
            <HoldFace id="restore-last" when={lastMinimised(props.project, ws())?.id === t.id}><Glyph tab={t} /></HoldFace>
            {label(t)}
            <Show when={t.kind === "browser" && nativeBrowsers && profilesInUse()}>
              <span class="tab-pf" style={{ background: profileColor(tabProfile(ownerOf(t.id) ?? props.project, t)) }} title={tabProfile(ownerOf(t.id) ?? props.project, t).name} />
            </Show>
            <Show when={sigOf(t)}>{(s) => <span class={`sg s-${s()}`} aria-hidden="true" />}</Show>
          </button>
        )}
      </For>
      <button
        class="tab-add"
        aria-haspopup="menu"
        aria-expanded={tabMenuOpen()}
        title="New window"
        onClick={(e) => toggleTabMenu(e.currentTarget, props.project.id)}
      >
        +
      </button>
    </div>
  );
}
