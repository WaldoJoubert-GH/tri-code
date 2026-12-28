import { invoke } from "@tauri-apps/api/core";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { For, Show, createEffect, createSignal, on, onCleanup } from "solid-js";
import {
  Project, app, dropProject, envHeadersHidden, envIcon, envName, isLocalHost, isPinned, moveProject, projectById, removeEnvironment, renameProject, setApp, setEnvStyle,
  setSidebarCollapsed, togglePin, worktreesOf,
  isShared,
} from "../shared/state/state";
import { setBrowsersCovered } from "../modules/browser";
import { appearanceOpen, closeAppearance, openAppearance } from "../modules/appearance";
import { dev, isActive, sourcesOf, stateOf } from "../modules/issues";
import { IconFace } from "../shared/ui/icons";
import { Icon, iconPickerOpen, toggleIconPicker } from "../shared/ui/lucide";
import { Caps, HoldFace } from "../shared/keys/Keys";
import { projectStepKey } from "../shared/keys/hints";
import { openProjectDialog, envDialogOpen, openEnvDialog, envLocked, lockEnv } from "../modules/environments";
import { SIG_TEXT, sigOf, sigSummary, topSig } from "../modules/signals";
import {
  adoptWorktrees, labelOf, loadWorktrees, openNewWorktree, removeWorktree, renameWorktree, tileLabel,
  openWorktreeDialog,
} from "../modules/worktrees";
import { type CtxItem, openCtxMenu } from "../shared/ui/ctxmenu";
import { folderStatus, peekStatus } from "../modules/git";
import { ask, flash } from "../shared/ui/ui";
import { withKey } from "../shared/keys/keymap";
import { isMac } from "../shared/keys/modkey";
import { settingsOpen, toggleSettings } from "../shared/nav";
import { LeftoverCount, endLeftover, staleCheckouts } from "../modules/leftovers";
import { sandboxOf } from "../modules/sandbox";
import { MediaDock } from "../modules/media";
import { mediaPopOpen } from "../modules/media";
import { isEnter } from "../shared/ui/enterkey";

/** Width of the full sidebar, which the peek floats out to. Matches .app's first grid column. */
const FULL = 220;

// Peek (like Edge's vertical tabs): hovering the rail floats the full list over the canvas
// without reflowing the windows; leaving folds it back.
const [hover, setHover] = createSignal(false);
const [peek, setPeek] = createSignal(false);
export const sidebarPeek = peek;
/** Something opened from the peeked list (appearance, icon picker, a rename) holds it open until it closes. */
const [renaming, setRenaming] = createSignal<string | null>(null);
const held = () => appearanceOpen() || iconPickerOpen() || settingsOpen() || envDialogOpen() || mediaPopOpen() || renaming() !== null;

// Press and drag a project row to move it within its environment. Pointer events rather than HTML5
// drag and drop, so a press that barely moves is still a click and the rail works the same way.
const [dragging, setDragging] = createSignal<string | null>(null);
const [dropAt, setDropAt] = createSignal<{ id: string; after: boolean } | null>(null);
/** The click that follows the pointerup of a drag must not select the project. */
let dragged = false;

function dragProject(e: PointerEvent, p: Project) {
  if (e.button !== 0 || (e.target as HTMLElement).closest("button, input")) return;
  const x0 = e.clientX, y0 = e.clientY;
  const move = (m: PointerEvent) => {
    if (!dragging()) {
      if (Math.hypot(m.clientX - x0, m.clientY - y0) < 4) return;
      setDragging(p.id);
    }
    // A repo's Worktree list counts as its lower half, so dropping there lands below the whole family.
    const el = document.elementFromPoint(m.clientX, m.clientY)?.closest<HTMLElement>("[data-drop]");
    const q = el && projectById(el.dataset.drop!);
    if (!el || !q || q.id === p.id || q.host !== p.host) return void setDropAt(null);
    const r = el.getBoundingClientRect();
    setDropAt({ id: q.id, after: el.classList.contains("wts") || m.clientY > r.top + r.height / 2 });
  };
  const up = () => {
    removeEventListener("pointermove", move);
    removeEventListener("pointerup", up);
    removeEventListener("pointercancel", up);
    const d = dropAt();
    if (d) moveProject(p.id, d.id, d.after);
    if (dragging()) (dragged = true), setTimeout(() => (dragged = false));
    setDragging(null);
    setDropAt(null);
  };
  addEventListener("pointermove", move);
  addEventListener("pointerup", up);
  addEventListener("pointercancel", up);
}

/** Collapse to the rail, or expand back to the full list. */
export function toggleSidebar() {
  const collapsed = !app.sidebarCollapsed;
  closeAppearance();
  setPeek(false);
  setSidebarCollapsed(collapsed);
  flash(collapsed ? "sidebar collapsed" : "sidebar expanded");
}

/** Show the project's folder in Explorer or Finder. Only a folder on this machine can be shown. */
function folderItem(p: Project): CtxItem {
  return {
    label: isMac ? "Reveal in Finder" : "Open folder location",
    disabled: !isLocalHost(p.host),
    run: () => void revealItemInDir(p.path).catch((err) => flash(`can't open ${p.path}: ${err}`)),
  };
}

const pinItem = (p: Project): CtxItem => ({ label: isPinned(p.id) ? "Unpin" : "Pin to top", run: () => togglePin(p.id) });

/** The right-click menu of a project's row (and its own folder's row under it): what the row's hover
 *  buttons do, which the collapsed rail has no room for, plus pinning and its folder. `env` is its
 *  Environment's items, added while the sidebar hides Environment headers. */
function projectMenu(e: MouseEvent, p: Project, env: CtxItem[] = []) {
  const anchor = e.currentTarget as HTMLElement;
  const items: CtxItem[] = [
    pinItem(p),
    "sep",
    ...(p.sample ? [] : [{ label: "New worktree…", run: () => openNewWorktree(p) }]),
    {
      label: "Appearance…",
      run: () => {
        setApp("activeProject", p.id);
        openAppearance(anchor, p.id);
      },
    },
    { label: "Rename", run: () => setRenaming(p.id) },
    "sep",
    folderItem(p),
    ...(env.length ? ["sep" as const, ...env] : []),
  ];
  openCtxMenu(e, items);
}

/** The right-click menu of a Worktree's row: pin it to the top, rename, go back to following its
 *  branch, start the next feature (a copy's repos), show its folder, and finish or remove it. */
function worktreeMenu(e: MouseEvent, w: Project) {
  const items: CtxItem[] = [
    pinItem(w),
    "sep",
    { label: "Rename…", run: () => openWorktreeDialog(w.id, "rename") },
    { label: "Reset to auto", disabled: !w.title, run: () => renameWorktree(w, "") },
    ...(w.copy ? [{ label: "Start next feature…", disabled: !folderStatus[w.id]?.length, run: () => openWorktreeDialog(w.id, "next") }] : []),
    "sep",
    folderItem(w),
    "sep",
    { label: w.copy ? "Finish…" : "Remove worktree…", run: () => openWorktreeDialog(w.id, "finish") },
  ];
  openCtxMenu(e, items);
}

/** Rename in place: Enter or blur saves, Escape cancels. `save` gets the trimmed value, possibly empty. */
function RenameInput(props: { value: string; placeholder?: string; save: (value: string) => void; done: () => void }) {
  let cancelled = false;
  const save = (value: string) => {
    if (!cancelled) props.save(value.trim());
    props.done();
  };
  return (
    <input
      class="rename"
      value={props.value}
      placeholder={props.placeholder}
      spellcheck={false}
      ref={(el) => requestAnimationFrame(() => (el.focus(), el.select()))}
      onClick={(e) => e.stopPropagation()}
      onBlur={(e) => save(e.currentTarget.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (isEnter(e)) e.currentTarget.blur();
        else if (e.key === "Escape") (cancelled = true), e.currentTarget.blur();
      }}
    />
  );
}

export default function Sidebar() {
  // A short delay on the way in so sweeping past the rail doesn't flicker it open, a longer one on the way out.
  let timer: number | undefined;
  createEffect(() => {
    const want = app.sidebarCollapsed && (hover() || (peek() && held()));
    clearTimeout(timer);
    if (want !== peek()) timer = window.setTimeout(() => setPeek(want), want ? 180 : 260);
  });
  createEffect(() => setBrowsersCovered(peek() ? FULL : 0));
  createEffect(() => document.body.classList.toggle("dragging-project", dragging() !== null));
  onCleanup(() => clearTimeout(timer));

  // The border on the active row (styles.css, `aside::before`) slides only when you switch. When the
  // list itself moves under it (a new Worktree, a reorder, the density), it stays on its row.
  const [gliding, setGliding] = createSignal(false);
  let glideTimer: number | undefined;
  createEffect(on(() => app.activeProject, () => {
    clearTimeout(glideTimer);
    setGliding(true);
    glideTimer = window.setTimeout(() => setGliding(false), 300);
  }, { defer: true }));
  onCleanup(() => clearTimeout(glideTimer));

  /** The loudest signal among another project's windows, and how many windows share it. A repo
   *  with Worktrees counts the windows of every checkout but the one you are in. `working` counts
   *  too, so a project whose agents are only working shows a spinner. */
  const badge = (p: Project) => {
    const tabs = [p, ...worktreesOf(p.id)].filter((x) => x.id !== app.activeProject).flatMap((x) => x.tabs);
    const s = topSig(tabs, true);
    return s ? { s, n: tabs.filter((t) => sigOf(t) === s).length } : null;
  };
  const ownBadge = (p: Project) => {
    const s = app.activeProject === p.id ? null : topSig(p.tabs, true);
    return s ? { s, n: p.tabs.filter((t) => sigOf(t) === s).length } : null;
  };
  /** The repo lists its checkouts under it: it has Worktrees, or a folder of one git forgot. */
  const hasRows = (p: Project) => worktreesOf(p.id).length > 0 || staleCheckouts(p.id).length > 0;
  /** The repo project or one of its Worktrees is the active project. */
  const inFamily = (p: Project) => app.activeProject === p.id || worktreesOf(p.id).some((w) => w.id === app.activeProject);

  /** Pinned projects and Worktrees, in pin order, for the shelf above the Environments. */
  const pins = () => app.pinned.map(projectById).filter((w): w is Project => !!w);

  /** One checkout's row. In its repo's list (the repo's own folder too) it can be removed; on the
   *  Pinned shelf (`shelf`) it carries its repo's name instead, and dims while its Environment is locked.
   *  A pinned repo shows there with its icon and name, its branch after. */
  /** The key that steps to this project from the active one, if any. */
  const stepKey = (p: Project) => projectStepKey(app.projects.map((x) => x.id), app.activeProject, p.id);
  /** What a repo's own row turns into during a hold. With Worktrees, the rows under it carry the keys. */
  const projectFace = (p: Project) => {
    if (worktreesOf(p.id).length) return undefined;
    if (app.activeProject === p.id) return p.sample ? undefined : "new-worktree";
    return stepKey(p);
  };

  const wtRow = (w: Project, shelf = false) => {
    const repo = () => (w.parent && projectById(w.parent)) || w;
    const locked = () => shelf && envLocked(repo().host);
    const shelvedRepo = shelf && !w.parent;
    return (
      <div
        class="wt"
        classList={{ active: app.activeProject === w.id, here: !shelf && app.activeProject === w.id, shelved: shelf, locked: locked() }}
        aria-current={app.activeProject === w.id || undefined}
        style={{ "--wa": w.accent }}
        title={[
          ...labelOf(w).tip, shelf ? `${repo().name} · ${envName(repo().host)}` : "", w.path,
          sandboxOf(w) ? `sandboxed: its terminals run in ${sandboxOf(w)}` : "",
          `${w.tabs.length ? `${w.tabs.length} window${w.tabs.length === 1 ? "" : "s"}` : ""}`, sigSummary(w),
        ].filter(Boolean).join("\n")}
        onClick={() => {
          setApp("activeProject", w.id);
          // A copy's repos are not polled like one repo's: read them as the copy is picked.
          if (w.copy) void peekStatus(w);
        }}
        onDblClick={() => w.parent && openWorktreeDialog(w.id, "rename")}
        onContextMenu={(e) => (w.parent ? worktreeMenu(e, w) : projectMenu(e, w))}
      >
        <span class="wtile" classList={{ face: shelvedRepo }}>
          <HoldFace id={stepKey(w)} when={!shelf}>
            {w.parent ? tileLabel(w) : shelvedRepo ? <IconFace project={w} /> : <Icon name="git-branch" size={12} />}
            <Show when={labelOf(w).mark}>
              {(m) => <span class={`mark ${m()}`} title={m() === "named" ? "Named" : "Repos are on different branches"}><Icon name={m() === "named" ? "diamond" : "equal-not"} size={8} class={m() === "named" ? "fill" : ""} /></span>}
            </Show>
            {/* The collapsed rail has no room for the row's shield: it rides the tile's corner there. */}
            <Show when={sandboxOf(w)}>
              <span class="sbx-badge" aria-label="Sandboxed"><Icon name="shield" size={8} /></span>
            </Show>
          </HoldFace>
        </span>
        <Show when={ownBadge(w)}>
          {(b) => <span class={`sb s-${b().s}`} aria-label={`${b().n} ${SIG_TEXT[b().s]}`}>{b().n > 1 ? b().n : ""}</span>}
        </Show>
        <span class="bn" classList={{ name: shelvedRepo }}>{shelvedRepo ? w.name : labelOf(w).text}</span>
        <Show when={shelf}>
          <span class="sub">{shelvedRepo ? labelOf(w).text : repo().name}{isLocalHost(repo().host) ? "" : ` · ${envName(repo().host)}`}</span>
        </Show>
        <Show when={!shelf}><LeftoverCount place={w.id} /></Show>
        <Show when={sandboxOf(w)}>
          <span class="sbx-mark" aria-label="Sandboxed"><Icon name="shield" size={11} /></span>
        </Show>
        <Show when={locked()} fallback={<span class="count">{w.tabs.length || ""}</span>}>
          <span class="lk" title={`${envName(repo().host)} is locked`}><Icon name="lock" size={11} /></span>
        </Show>
        <Show when={w.parent || shelf}>
          <button
            class="pin"
            classList={{ on: !shelf && isPinned(w.id) }}
            title={isPinned(w.id) ? "Unpin" : "Pin to top"}
            aria-label={`${isPinned(w.id) ? "Unpin" : "Pin"} ${labelOf(w).text}`}
            aria-pressed={isPinned(w.id)}
            onClick={(e) => (e.stopPropagation(), togglePin(w.id))}
          >
            <Icon name={shelf ? "pin-off" : "pin"} size={11} />
          </button>
        </Show>
        <Show when={w.parent && !shelf}>
          <button
            class="x"
            title={w.copy ? "Finish: copy the changes back and delete the copy" : "Remove worktree"}
            aria-label={`${w.copy ? "Finish" : "Remove worktree"} ${labelOf(w).text}`}
            onClick={(e) => (e.stopPropagation(), void removeWorktree(w))}
          ><Icon name="x" size={12} /></button>
        </Show>
      </div>
    );
  };

  // Branch names come from `git worktree list`; ask again whenever a repo's set of Worktrees changes.
  createEffect(() => {
    for (const p of app.projects) {
      if (!p.parent && worktreesOf(p.id).length && !envLocked(p.host)) void loadWorktrees(p);
    }
  });
  // Once a session, pick up the checkouts already in each repo's `.worktrees/` folder.
  const adopted = new Set<string>();
  createEffect(() => {
    for (const p of app.projects) {
      if (p.parent || p.sample || envLocked(p.host) || adopted.has(p.id)) continue;
      adopted.add(p.id);
      void adoptWorktrees(p).catch(() => {});
    }
  });

  const remove = async (p: Project) => {
    const wts = worktreesOf(p.id);
    const tabs = [p, ...wts].reduce((n, x) => n + x.tabs.length, 0);
    if (!await ask(`Remove "${p.name}"${wts.length ? ` and its ${wts.length} worktree(s)` : ""} and end its ${tabs} tab(s)? Worktree folders stay on disk.${[p, ...wts].some((x) => x.tabs.some((t) => isShared(t.space) && t.kind === "browser")) ? " Its browser windows on workspaces 5 and 6 stay open if another project can take them." : ""}`)) return;
    wts.forEach(dropProject);
    dropProject(p);
  };

  const removeEnv = async (host: string) => {
    const ps = app.projects.filter((p) => p.host === host);
    const tabs = ps.reduce((n, p) => n + p.tabs.length, 0);
    if (ps.length && !await ask(`Remove environment "${envName(host)}", its ${ps.length} project(s) and ${tabs} tab(s)?`)) return;
    ps.forEach(dropProject);
    removeEnvironment(host);
    void invoke("env_ssh_set", { host, ssh: null });
    void invoke("env_forget_lock", { host });
  };

  /** Right-click on an Environment's header. */
  const envMenu = (e: MouseEvent, host: string) => {
    const lock: CtxItem[] = !app.envLocks[host] ? []
      : envLocked(host) ? ["sep", { label: "Unlock…", run: () => openEnvDialog(host) }]
      : ["sep", { label: "Lock now", run: () => void lockEnv(host) }];
    openCtxMenu(e, [
      { label: "Open project here…", run: () => openProjectDialog(host) },
      "sep",
      { label: "Rename", run: () => setRenaming(`env:${host}`) },
      { label: "Edit environment…", run: () => openEnvDialog(host) },
      ...lock,
      "sep",
      { label: "Remove environment…", run: () => void removeEnv(host) },
    ]);
  };

  /** The header's items for a project's menu while headers are hidden, named, since nothing on
   *  screen says which Environment they act on. Rename and the icon are in Edit environment. */
  const envItems = (host: string): CtxItem[] => {
    const name = envName(host);
    return [
      { label: `Open project on ${name}…`, run: () => openProjectDialog(host) },
      { label: `Edit ${name}…`, run: () => openEnvDialog(host) },
      ...(!app.envLocks[host] ? []
        : envLocked(host) ? [{ label: `Unlock ${name}…`, run: () => openEnvDialog(host) }]
        : [{ label: `Lock ${name} now`, run: () => void lockEnv(host) }]),
      { label: `Remove ${name}…`, run: () => void removeEnv(host) },
    ];
  };

  /** Active issues per State, in each Source's colours (the pi-todos widget). */
  const miniBar = (p: Project) => {
    const d = dev[p.id];
    if (!d?.connected) return [];
    const on = sourcesOf(d.config);
    const counts = new Map<string, { color: string; name: string; n: number }>();
    for (const i of d.issues) {
      if (i.source === "sentry" || !on.includes(i.source) || !isActive(d, i)) continue;
      const s = stateOf(d, i);
      const key = `${i.source}/${s?.id ?? "?"}`;
      const entry = counts.get(key) ?? { color: s?.color ?? "#888", name: s?.name ?? "Unknown", n: 0 };
      entry.n += 1;
      counts.set(key, entry);
    }
    return [...counts.values()];
  };


  return (
    <aside classList={{ gliding: gliding() }} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <div class="side-head">
        <span>Projects</span>
        <button
          class="collapse"
          onClick={toggleSidebar}
          title={withKey(peek() ? "Keep sidebar open" : app.sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar", "sidebar")}
          aria-label={peek() ? "Keep sidebar open" : app.sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-expanded={!app.sidebarCollapsed || peek()}
        >
          <HoldFace id="sidebar">{peek() ? "⇥" : app.sidebarCollapsed ? "»" : "«"}</HoldFace>
        </button>
      </div>
      <Show when={pins().length}>
        <section class="pinned">
          <h2>
            <span class="env-icon"><Icon name="pin" size={14} /></span>
            <span class="host">Pinned</span>
          </h2>
          <For each={pins()}>{(w) => wtRow(w, true)}</For>
        </section>
      </Show>
      <For each={app.environments}>
        {(host) => (
          <section classList={{ "env-flat": envHeadersHidden() }}>
            <Show when={!envHeadersHidden()}>
            <h2
              title={app.sidebarCollapsed && !peek() ? (envName(host) === host ? host : `${envName(host)} · ${host}`) : undefined}
              onContextMenu={(e) => renaming() !== `env:${host}` && envMenu(e, host)}
            >
              <button
                class="env-icon"
                title="Change icon"
                aria-label={`Icon of ${envName(host)}`}
                onClick={(e) => toggleIconPicker(e.currentTarget, envIcon(host), (icon) => setEnvStyle(host, { icon }))}
              >
                <Icon name={envIcon(host)} size={14} />
              </button>
              <Show
                when={renaming() === `env:${host}`}
                fallback={
                  <span class="host" title={`${isLocalHost(host) ? "This machine" : `ssh ${host}`} · double-click to rename`} onDblClick={() => setRenaming(`env:${host}`)}>
                    {envName(host)}
                    <Show when={envName(host) !== host}><span class="real">{host}</span></Show>
                  </span>
                }
              >
                <RenameInput value={envName(host)} placeholder={host} save={(name) => setEnvStyle(host, { name })} done={() => setRenaming(null)} />
              </Show>
              <Show when={app.envLocks[host]}>
                <button
                  class="env-lock"
                  classList={{ on: envLocked(host) }}
                  title={envLocked(host) ? "Locked: open a project to enter the PIN" : "Unlocked: click to lock now"}
                  aria-label={envLocked(host) ? `${envName(host)} is locked` : `Lock ${envName(host)}`}
                  onClick={() => {
                    if (!envLocked(host)) return void lockEnv(host);
                    const first = app.projects.find((p) => p.host === host);
                    if (first) setApp("activeProject", first.id);
                  }}
                >
                  <Icon name={envLocked(host) ? "lock" : "lock-open"} size={12} />
                </button>
              </Show>
              <button class="env-add" title={`Open a project on ${host}`} aria-label={`Open a project on ${host}`} onClick={() => openProjectDialog(host)}><Icon name="plus" size={12} /></button>
              <button class="env-x" title="Remove environment" aria-label={`Remove environment ${host}`} onClick={() => removeEnv(host)}><Icon name="x" size={12} /></button>
            </h2>
            </Show>
            <For
              each={app.projects.filter((p) => p.host === host && !p.parent)}
              fallback={<Show when={!envHeadersHidden()}><button class="env-empty" onClick={() => openProjectDialog(host)}>No projects · open one</button></Show>}
            >
              {(p) => (
                <>
                <div
                  class="project"
                  classList={{
                    active: inFamily(p),
                    here: app.activeProject === p.id && !hasRows(p),
                    lifted: dragging() === p.id,
                    "drop-before": dropAt()?.id === p.id && !dropAt()!.after,
                    "drop-after": dropAt()?.id === p.id && dropAt()!.after && !worktreesOf(p.id).length,
                    "env-locked": envHeadersHidden() && envLocked(p.host),
                  }}
                  data-drop={p.id}
                  style={{ "--pa": p.accent }}
                  title={[
                    (app.sidebarCollapsed && !peek()) || envHeadersHidden()
                      ? `${p.name} · ${envName(p.host)}${envLocked(p.host) ? " · locked" : ""} · ${p.tabs.length} window${p.tabs.length === 1 ? "" : "s"}`
                      : "",
                    sigSummary(p),
                  ].filter(Boolean).join("\n") || undefined}
                  onPointerDown={(e) => renaming() !== p.id && dragProject(e, p)}
                  onClick={() => !dragged && !inFamily(p) && setApp("activeProject", p.id)}
                  onContextMenu={(e) => projectMenu(e, p, envHeadersHidden() ? envItems(p.host) : [])}
                >
                  {/* With headers hidden, an Environment's lock sits on the corner of each of its tiles:
                      shut while locked (a click on the row opens the PIN pad), open while unlocked (a
                      click locks it now). */}
                  <Show when={envHeadersHidden() && app.envLocks[p.host]}>
                    <Show
                      when={!envLocked(p.host)}
                      fallback={<span class="lkb" aria-label={`${envName(p.host)} is locked`}><Icon name="lock" size={12} /></span>}
                    >
                      <button
                        class="lkb open"
                        title={`${envName(p.host)} is unlocked: click to lock now`}
                        aria-label={`Lock ${envName(p.host)}`}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => (e.stopPropagation(), void lockEnv(p.host))}
                      >
                        <Icon name="lock-open" size={12} />
                      </button>
                    </Show>
                  </Show>
                  <span class="swatch"><HoldFace id={projectFace(p)}><IconFace project={p} /></HoldFace></span>
                  <Show when={badge(p)}>
                    {(b) => <span class={`sb s-${b().s}`} aria-label={`${b().n} ${SIG_TEXT[b().s]}`}>{b().n > 1 ? b().n : ""}</span>}
                  </Show>
                  <Show when={renaming() === p.id} fallback={<button type="button" class="name rowmain" aria-current={inFamily(p) || undefined} title="Double-click to rename" onDblClick={() => setRenaming(p.id)}>{p.name}</button>}>
                    <RenameInput
                      value={p.name}
                      save={(name) => renameProject(p.id, name || p.path.split(/[\\/]/).filter(Boolean).pop() || p.name)}
                      done={() => setRenaming(null)}
                    />
                  </Show>
                  <Show when={p.sample}>
                    <span class="sample" title="The tour's sample project: its agents are recordings. Close it with × when you're done.">sample</span>
                  </Show>
                  <Show when={miniBar(p).length}>
                    <span class="minibar" title={miniBar(p).map((c) => `${c.n} ${c.name}`).join(" · ")}>
                      <For each={miniBar(p)}>{(c) => <i style={{ flex: String(c.n), background: c.color }} />}</For>
                    </span>
                  </Show>
                  <Show when={!hasRows(p)}><LeftoverCount place={p.id} /></Show>
                  <span class="count">{worktreesOf(p.id).length ? "" : p.tabs.length || ""}</span>
                  <Show when={!p.sample}>
                    <button
                      class="gear"
                      title={withKey("New worktree", "new-worktree")}
                      aria-label={`New worktree of ${p.name}`}
                      onClick={(e) => (e.stopPropagation(), openNewWorktree(p))}
                    >
                      <Icon name="git-branch-plus" size={13} />
                    </button>
                  </Show>
                  <button
                    class="gear"
                    title="Appearance"
                    aria-label={`Appearance of ${p.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setApp("activeProject", p.id);
                      openAppearance(e.currentTarget, p.id);
                    }}
                  >
                    <Icon name="palette" size={12} />
                  </button>
                  <button class="x" title="Remove project" aria-label={`Remove ${p.name}`} onClick={(e) => (e.stopPropagation(), remove(p))}><Icon name="x" size={12} /></button>
                </div>
                <Show when={hasRows(p)}>
                  {/* Every checkout of the repo, the repo's own folder first: one row each, open or
                      collapsed, with the tile in the same place so nothing moves when the rail peeks.
                      A folder git no longer lists follows, dashed, until it is deleted. */}
                  <div class="wts" classList={{ "drop-after": dropAt()?.id === p.id && dropAt()!.after }} data-drop={p.id}>
                    <For each={[p, ...worktreesOf(p.id)]}>{(w) => wtRow(w)}</For>
                    <For each={staleCheckouts(p.id)}>
                      {(l) => (
                        <div class="wt stale" title={`${l.dir}\nGit doesn't list this folder as a worktree any more: the rest of a removal that couldn't finish.`}>
                          <span class="wtile"><Icon name="folder-x" size={11} /></span>
                          <span class="bn">{l.label}</span>
                          <span class="sub">not in git</span>
                          <button class="x" title="Delete this folder" aria-label={`Delete ${l.label}`} onClick={(e) => (e.stopPropagation(), void endLeftover(l))}><Icon name="x" size={12} /></button>
                        </div>
                      )}
                    </For>
                    <button class="wt new" title={withKey("New worktree", "new-worktree")} onClick={() => openNewWorktree(p)}>
                      <span class="wtile"><HoldFace id="new-worktree" when={inFamily(p)}><Icon name="git-branch-plus" size={12} /></HoldFace></span><span class="bn">New worktree</span>
                    </button>
                  </div>
                </Show>
                </>
              )}
            </For>
          </section>
        )}
      </For>
      <div class="side-actions">
        <button class="add" title={withKey("Open project", "open-project")} onClick={() => openProjectDialog()}>
          <span class="glyph"><HoldFace id="open-project">+</HoldFace></span><span class="label">Open project</span><Caps id="open-project" class="label" />
        </button>
        <button class="add env" title="Add environment" onClick={() => openEnvDialog()}>
          <span class="glyph">⇄</span><span class="label">Add environment</span>
        </button>
      </div>
      <div class="side-foot">
        {/* The rail's media ring is its own zone: over it, the list does not peek, so a click plays or pauses. */}
        <MediaDock onRing={(inside) => setHover(!inside)} />
        <button class="add" id="settingsBtn" title="Settings" aria-expanded={settingsOpen()} aria-haspopup="dialog" onClick={toggleSettings}>
          <span class="glyph"><Icon name="settings" size={15} /></span><span class="label">Settings</span>
        </button>
      </div>
    </aside>
  );
}
