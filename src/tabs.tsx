// The toolbar's tab strip: the active workspace's windows as quiet underline tabs, then a `+`
// that opens the New window menu. The strip is "go to an open window", the menu is "make a new
// one". Chosen from design/tabs.html (variant E): the six labelled `+ kind` buttons it replaces
// took about 330px of the 34px toolbar — the widest thing in it — and said nothing about what
// was already open.

import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { Project, Tab, TabKind, activePage, activeProject, addTab, agentOf, focusTab, lastMinimised, live, projectById, space, tabName, tabProfile, visibleTabs } from "./state";
import { profileColor, profilesInUse } from "./profiles";
import { nativeBrowsers } from "./browsers";
import { openEditor } from "./files";
import { openIssuePanel } from "./issues";
import { openGitPanel } from "./git";
import { openDbWindow } from "./db";
import { openDockerPanel } from "./docker";
import { openMonitorPanel } from "./monitor";
import { openNewsPanel } from "./news";
import { openWorkflowPanel } from "./wfstore";
import { hotkeyKeys, hotkeyProblem, launchAgent, offeredIn, openAgentsPanel } from "./agents";
import { Icon } from "./lucide";
import { SIG_TEXT, sigOf } from "./signals";
import { flash } from "./ui";
import { groupKeys, heldKeys } from "./keymap";
import { Caps, HoldFace, KeyList } from "./Keys";
import { hintChord, hintsShown, holdMenuShown } from "./hints";

/** Glyphs of the windows that aren't terminals (those show their agent's icon). Newer kinds have
 *  a lucide icon instead (ICON). */
const GLYPH: Partial<Record<Exclude<TabKind, "term">, string>> = {
  browser: "◎", issues: "☑", editor: "▤", git: "±", agents: "⚙", db: "⛁", docker: "▣", monitor: "▥", news: "◉",
};
const ICON: Partial<Record<Exclude<TabKind, "term">, string>> = { workflow: "workflow" };

const KindGlyph = (props: { kind: Exclude<TabKind, "term"> }) => (
  <Show when={GLYPH[props.kind]} fallback={<Icon name={ICON[props.kind] ?? "square"} size={13} class="glyph" />}>
    <span class="glyph" aria-hidden="true">{GLYPH[props.kind]}</span>
  </Show>
);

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
  { kind: "workflow", key: "workflows" },
  { kind: "agents", key: "agents" },
];

/** What the strip shows for a window. An editor is named by the file it shows. */
const label = (t: Tab) => (t.kind === "editor" ? (t.path ?? "").split("/").pop() || "editor" : tabName(t));

/** A window's glyph: its agent's lucide icon for a terminal or web app, else the kind's glyph. */
function Glyph(props: { tab: Tab }) {
  const agentIcon = () => agentOf(props.tab)?.icon ?? (props.tab.kind === "term" ? "square-terminal" : "globe");
  return (
    <Show when={props.tab.kind !== "term" && !props.tab.agent} fallback={<Icon name={agentIcon()} size={13} class="glyph" />}>
      <KindGlyph kind={props.tab.kind as Exclude<TabKind, "term">} />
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
  if (kind === "workflow") return void openWorkflowPanel(p);
  addTab(p.id, kind);
  flash(`new ${kind}`);
}

type Menu = { projectId: string; anchor: HTMLElement };
const [menu, setMenu] = createSignal<Menu | null>(null);

export const tabMenuOpen = () => menu() !== null;

export function closeTabMenu() {
  setMenu(null);
  hintChord(); // a pick from the menu the hold opened closes it too
}

/** Open the New window menu under its `+` button, or close it if it is already open. */
export function toggleTabMenu(anchor: HTMLElement, projectId: string) {
  if (menu()) closeTabMenu();
  else setMenu({ projectId, anchor });
}

/** Put the menu under its button, kept inside the window (the toolbar is 34px tall). */
function placeMenu(el: HTMLElement, a: HTMLElement) {
  const r = a.getBoundingClientRect();
  el.style.left = Math.min(Math.max(8, r.left - 4), window.innerWidth - el.offsetWidth - 8) + "px";
  el.style.top = Math.min(r.bottom + 5, window.innerHeight - el.offsetHeight - 8) + "px";
}

/** Mount once (in App). Closes on an outside pointerdown; Escape is handled in hotkeys.ts. */
export function TabMenu() {
  const onDown = (e: PointerEvent) => {
    if (menu() && !(e.target as Element).closest(".tabmenu, .tab-add")) closeTabMenu();
  };
  onMount(() => document.addEventListener("pointerdown", onDown));
  onCleanup(() => document.removeEventListener("pointerdown", onDown));

  /** The menu a click opened, or the one holding the modifier opens under the `+`. */
  const shown = createMemo((): Menu | null => {
    const open = menu();
    if (open) return open;
    const p = holdMenuShown() ? activeProject() : undefined;
    const anchor = p && document.querySelector<HTMLElement>(".tab-add");
    return p && anchor ? { projectId: p.id, anchor } : null;
  });

  return (
    <Show when={shown()} keyed>
      {(m) => (
        <Show when={projectById(m.projectId)} keyed>
          {(p) => (
            <div class="tabmenu" classList={{ held: hintsShown() }} role="menu" aria-label="New window" ref={(el) => requestAnimationFrame(() => placeMenu(el, m.anchor))}>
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
                    <span class="mslot"><HoldFace id={k.key}><KindGlyph kind={k.kind} /></HoldFace></span>
                    {k.kind === "agents" ? "commands" : k.kind === "db" ? "database" : k.kind}
                    <Show when={!hintsShown()}><Caps id={k.key} /></Show>
                  </button>
                )}
              </For>
            </div>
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
  { label: "send", ids: ["send-1", "send-2", "send-3", "send-4"] },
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
  return (
    <div class="tabs" role="group" aria-label="Windows on this workspace">
      <For each={visibleTabs(props.project)}>
        {(t) => (
          <button
            class="tab"
            classList={{ min: !!t.min, "by-agent": t.by === "agent" }}
            aria-pressed={!t.min && space(props.project).focus === t.id}
            title={`${tabName(t)}${hint(t) ? " · " + hint(t) : ""}${sigOf(t) ? " · " + SIG_TEXT[sigOf(t)!] : ""}${t.min ? " · minimised, click to bring back" : ""}`}
            onClick={() => focusTab(props.project.id, t.id)}
          >
            <HoldFace id="restore-last" when={lastMinimised(props.project)?.id === t.id}><Glyph tab={t} /></HoldFace>
            {label(t)}
            <Show when={t.kind === "browser" && nativeBrowsers && profilesInUse()}>
              <span class="tab-pf" style={{ background: profileColor(tabProfile(props.project, t)) }} title={tabProfile(props.project, t).name} />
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
