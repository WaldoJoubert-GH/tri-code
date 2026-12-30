// A browser window's pages as tabs: along its title bar, or down its side (Side Tabs), and the Page
// Groups in both. The side list is drawn like the sidebar: a page on its own is a project row, a group's
// pages are the smaller rows under it, and the shown page wears the bold border. Folded it is a strip
// of tiles that opens over the page on hover. A webview paints above all HTML, so while it is open the
// page is covered by its picture (`cover`, Canvas.tsx). Chosen from design/vertical-tabs.html (variant D).

import { type JSX, For, Match, Show, Switch, batch, createEffect, createSignal, on, onCleanup, onMount } from "solid-js";
import {
  type DraggedPages, type Page, type PageGroup, type Project, type Tab, GROUP_COLORS, addPage, app, editPageGroup, groupName, groupPages, groupPagesTogether, isPageGroup,
  movePage, movePageGroup, newPageGroup, nextGroupColor, pageGroup, pageProfile, pageRows, pageSeen, projectById, removePage, setPageInGroup, setSidePane,
  setTabsFolded, showPage, ungroupPages, detachPages, draggedPages, mergePages, ownerOf, pagesCanJoin, takeTo, wsOf,
} from "../../shared/state/state";
import { type Screen, pointerIn, useScreen, viewOf } from "../../shared/screens";
import { Icon } from "../../shared/ui/lucide";
import { type CtxItem, ctxMenuOpen, openCtxMenu } from "../../shared/ui/ctxmenu";
import { Popover } from "../../shared/ui/Popover";
import { SideResizer, useSideWidth } from "../../shared/ui/SideSplit";
import { hostHue, monogram } from "../../shared/ui/favicons";
import { isEnter } from "../../shared/ui/enterkey";
import { browserInfo, closePage, consoleErrors, pagePicture, setBrowsersSuspended } from "./browsers";
import { moveDownloads } from "./downloads";
import { profileColor } from "./profiles";
import { type Drop, type DropRow, dropGroup, dropOnto, dropPage } from "./tabdrop";

/** The folded strip, the column's default and least width, and the window too narrow for more than the strip. */
const STRIP = 48, COLUMN = 220, COLUMN_MIN = 160, NARROW = 520;
/** As the sidebar's: rest on the strip this long to open it, and leave it this long to fold it. */
const OPEN_MS = 180, FOLD_MS = 260;
const DRAG_FROM = 4;
/** Hold a dragged tab on another this long and dropping it there groups the two; passing over only reorders. */
const GROUP_MS = 350;
/** Px a dragged tab leaves its list by before it is on its way out of the window. */
const LEAVE = 16;

const stripOnly = (tab: Tab, room: number) => room < NARROW || !!tab.tabsFolded;
/** The width Side Tabs take from the page, in a window `room` wide. */
export const sideTabsWidth = (tab: Tab, room: number) => (tab.tabsAt !== "side" ? 0 : stripOnly(tab, room) ? STRIP : tab.side ?? COLUMN);

const groupColor = (g: PageGroup) => `var(--tg-${g.color})`;

/** A browser page's site icon: a spinner while it loads, the site's icon, or else the host's
 *  letter (a globe for a new tab). `children` sit on its corner (the console error dot). */
export function TabIcon(props: { pageId: string; url: string; children?: JSX.Element }) {
  const info = () => browserInfo[props.pageId];
  const addr = () => info()?.url || props.url;
  /** The icon that failed to load; a different one is tried again. */
  const [broken, setBroken] = createSignal("");
  return (
    <span class="tfav">
      <Switch
        fallback={
          <Show when={monogram(addr())} fallback={<Icon name="globe" size={13} />}>
            <i class="mono" style={{ "--mh": hostHue(addr()) }}>{monogram(addr())}</i>
          </Show>
        }
      >
        <Match when={info()?.loading}><i class="spin" /></Match>
        <Match when={info()?.icon && info()!.icon !== broken() && info()!.icon}>
          {(icon) => <img src={icon()} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => setBroken(icon())} />}
        </Match>
      </Switch>
      {props.children}
    </span>
  );
}

// ---- a group's name and colour ----

type Edit = { projectId: string; tabId: string; groupId: string; doc: Document };
const [editing, setEditing] = createSignal<Edit | null>(null);
/** The popover is HTML, so native browser webviews under it hide while it is open (see App). */
export const groupEditOpen = () => editing() !== null;
export const closeGroupEdit = () => setEditing(null);

/** A new page in a group, which unfolds to show it. */
function newIn(projectId: string, tabId: string, groupId: string) {
  editPageGroup(projectId, tabId, groupId, { folded: false });
  addPage(projectId, tabId, "", { group: groupId, show: true });
}

/** Mount once (in App). Closes on an outside pointerdown; Escape is handled in hotkeys.ts. */
export function GroupPopover() {
  return (
    <Show when={editing()} keyed>
      {(e) => {
        const tab = () => projectById(e.projectId)?.tabs.find((t) => t.id === e.tabId);
        const all = () => groupPages(tab()!, e.groupId).length === tab()!.pages?.length;
        const closeAll = () => {
          for (const pg of groupPages(tab()!, e.groupId).map((p) => p.id)) {
            removePage(e.projectId, e.tabId, pg);
            closePage(pg);
          }
        };
        const act = (fn: () => void) => () => (closeGroupEdit(), fn());
        return (
          <Show when={tab()?.groups?.find((g) => g.id === e.groupId)} keyed>
            {(g) => (
              <Popover
                class="pop grppop" role="dialog" label="Tab group" onClose={closeGroupEdit}
                anchor={() => e.doc.querySelector(`[data-tab="${e.tabId}"] [data-head="${e.groupId}"]`)}
              >
                <input
                  class="fname" value={g.name} placeholder="Name this group" aria-label="Group name" spellcheck={false}
                  ref={(el) => requestAnimationFrame(() => { el.focus(); el.select(); })}
                  onInput={(ev) => editPageGroup(e.projectId, e.tabId, g.id, { name: ev.currentTarget.value })}
                  onKeyDown={(ev) => isEnter(ev) && closeGroupEdit()}
                />
                <div class="grpcols" role="radiogroup" aria-label="Colour">
                  <For each={GROUP_COLORS}>
                    {(c) => (
                      <button
                        type="button" role="radio" aria-checked={g.color === c} aria-label={c} title={c[0].toUpperCase() + c.slice(1)}
                        style={{ "--gc": `var(--tg-${c})` }} onClick={() => editPageGroup(e.projectId, e.tabId, g.id, { color: c })}
                      >
                        <Show when={g.color === c}><Icon name="check" size={12} /></Show>
                      </button>
                    )}
                  </For>
                </div>
                <div class="grpacts">
                  <button type="button" onClick={act(() => newIn(e.projectId, e.tabId, g.id))}><Icon name="plus" />New tab in group</button>
                  <button type="button" onClick={act(() => ungroupPages(e.projectId, e.tabId, g.id))}><Icon name="ungroup" />Ungroup</button>
                  <button type="button" disabled={all()} title={all() ? "These are all the window's tabs" : undefined} onClick={act(closeAll)}><Icon name="x" />Close group</button>
                </div>
              </Popover>
            )}
          </Show>
        );
      }}
    </Show>
  );
}

// ---- dragging, in a window's list and between windows ----

/** Each window's list of pages now drawn. */
type List = { el: HTMLElement; tab: Tab; side: boolean };
const lists = new Map<string, List>();

/** Where the dragged tabs would go: the window, and the spot in its list when it is over that. */
type Aim = { tabId: string; at?: Drop; pos?: number };
const [aim, setAim] = createSignal<Aim | null>(null);
/** The page the dragged one is held on, to make a group with. */
const [onto, setOnto] = createSignal<string | null>(null);
/** Dragged tabs would go last in this window, whose title bar they are over. */
export const tabDropOn = (tabId: string) => aim()?.tabId === tabId && !aim()!.at;

function measure({ el, side }: List): DropRow[] {
  return [...el.querySelectorAll<HTMLElement>("[data-page], [data-head], [data-new]")].map((r) => {
    const q = r.getBoundingClientRect(), { page, head, new: last, group } = r.dataset;
    return { kind: page ? "page" : head ? "head" : "new", id: (page ?? head ?? last)!, group: group || undefined, a: side ? q.top : q.left, b: side ? q.bottom : q.right };
  });
}

/**
 * One drag of a page or a group from window `tab`, on Screen `on`: say where the pointer is with `own`
 * (over its own list), `other` or `free`, then `drop` or `end` it. Canvas uses it too, for a window with one
 * page: that `floats` under the pointer, so what is beneath it counts.
 */
export function tabDrag(tab: Tab, what: DraggedPages, on: Screen, floats = false) {
  let over: string | undefined, holdTimer: number | undefined, scrollTimer: number | undefined;
  /** Where outside any tabs it is, for a window of its own. */
  let out: { ws?: number; after?: string } | undefined;
  const holdOn = (page: string | undefined) => {
    if (page === over) return;
    over = page;
    clearTimeout(holdTimer);
    setOnto(null);
    if (page) holdTimer = window.setTimeout(() => setOnto(page), GROUP_MS);
  };
  /** The topmost window under the pointer that isn't this one, and the element there. */
  const under = (e: PointerEvent) => {
    const p = pointerIn(e, on), winOf = (x: Element) => x.closest<HTMLElement>(".win");
    const el = p.document.elementsFromPoint(p.x, p.y).find((x) => winOf(x) && !(floats && winOf(x)!.dataset.tab === tab.id));
    const win = el && winOf(el);
    return { ...p, el, win: win?.dataset.tab === tab.id ? undefined : win };
  };
  const none = () => {
    clearInterval(scrollTimer);
    holdOn(undefined);
    setAim(null);
    out = undefined;
  };
  const aimAt = (list: List, at: number) => {
    const { el, side } = list, rows = measure(list), box = el.getBoundingClientRect();
    clearInterval(scrollTimer);
    out = undefined;
    holdOn("page" in what ? dropOnto(rows, at, what.page) : undefined);
    const spot = "page" in what ? dropPage(list.tab, rows, at) : dropGroup(list.tab, rows, at), r = rows[spot.row];
    if (r) setAim({ tabId: list.tab.id, at: spot, pos: (spot.end ? r.b : r.a) - (side ? box.top - el.scrollTop : box.left - el.scrollLeft) });
    // Near an end of a long list, it scrolls on by itself.
    const [a, b] = side ? [box.top, box.bottom] : [box.left, box.right], d = at < a + 24 ? -6 : at > b - 24 ? 6 : 0;
    if (!d) return;
    scrollTimer = window.setInterval(() => {
      const was = side ? el.scrollTop : el.scrollLeft;
      el.scrollBy(side ? { top: d } : { left: d });
      if (el.isConnected && (side ? el.scrollTop : el.scrollLeft) !== was) aimAt(list, at);
      else clearInterval(scrollTimer);
    }, 16);
  };
  return {
    /** Over its own list or close by it. */
    own(e: PointerEvent): boolean {
      const list = lists.get(tab.id), q = list?.el.closest(".bar, .ptin")?.getBoundingClientRect();
      if (!list || !q || e.clientX < q.left - LEAVE || e.clientX > q.right + LEAVE || e.clientY < q.top - LEAVE || e.clientY > q.bottom + LEAVE) return false;
      aimAt(list, list.side ? e.clientY : e.clientX);
      return true;
    },
    /** Over another browser window's title bar or Side Tabs: "into" it, or "no" when its project can't have the pages. */
    other(e: PointerEvent): "into" | "no" | undefined {
      const p = under(e), id = p.win?.dataset.tab, part = p.el?.closest(".bar, .ptcol");
      const from = ownerOf(tab.id), to = id ? ownerOf(id) : undefined;
      if (!id || !from || !to || !part || p.win!.dataset.kind !== "browser") return;
      if (!pagesCanJoin(from, to, tab, what)) return none(), "no";
      const list = lists.get(id);
      if (list && list.side === part.matches(".ptcol")) aimAt(list, list.side ? p.y : p.x);
      else {
        none();
        setAim({ tabId: id });
      }
      return "into";
    },
    /** Anywhere else: a window of its own, after the one it is over or on the other Screen. */
    free(e: PointerEvent) {
      const p = under(e), from = ownerOf(tab.id);
      none();
      if (from) out = p.screen === on ? { after: p.win?.dataset.tab } : { ws: wsOf(from, p.screen) };
    },
    /** Whether the pages can have a window of their own: not when they are all their window has. */
    alone: () => draggedPages(tab, what).length === tab.pages?.length,
    /** Put them where they are aimed. */
    drop() {
      const a = aim(), held = onto(), to = out, ids = draggedPages(tab, what).map((pg) => pg.id), from = ownerOf(tab.id);
      this.end();
      if (!from || !ids.length) return;
      if (!a) {
        if (to) batch(() => {
          const made = detachPages(from.id, tab.id, what, to.after);
          if (!made) return;
          moveDownloads(ids, tab.id, made);
          if (to.ws !== undefined) takeTo(from.id, made, to.ws);
        });
        return;
      }
      const target = ownerOf(a.tabId), doc = lists.get(a.tabId)?.el.ownerDocument;
      if (!target) return;
      const made = batch(() => {
        if (a.tabId !== tab.id) {
          if (!mergePages(tab.id, what, a.tabId, a.at)) return;
          moveDownloads(ids, tab.id, a.tabId);
        } else if (!held && a.at) {
          if ("page" in what) movePage(target.id, tab.id, what.page, a.at);
          else movePageGroup(target.id, tab.id, what.group, a.at);
        }
        return held && "page" in what ? groupPagesTogether(target.id, a.tabId, held, what.page) : undefined;
      });
      if (made && doc) setEditing({ projectId: target.id, tabId: a.tabId, groupId: made, doc });
    },
    end: none,
  };
}

/** What follows the pointer while tabs are dragged outside their list: the window they would become, with a
 *  picture of the page, or only their name while they can't have one or are over another window's tabs. */
function dragGhost(name: string, icon: Element | null, color: string | undefined, picture: Promise<string | undefined>) {
  const el = document.createElement("div"), bar = document.createElement("div"), body = document.createElement("div");
  const b = document.createElement("b"), note = document.createElement("span");
  el.className = "tabghost";
  el.setAttribute("aria-hidden", "true");
  bar.className = "tgbar";
  body.className = "tgbody";
  b.textContent = name;
  if (color) el.style.setProperty("--gc", color);
  if (icon) {
    bar.append(icon.cloneNode(true));
    body.append(icon.cloneNode(true));
  }
  bar.append(b, note);
  el.append(bar, body);
  void picture.then((src) => {
    if (!src) return;
    const img = document.createElement("img");
    img.alt = "";
    img.src = src;
    body.replaceChildren(img);
  });
  return {
    at(e: PointerEvent, on: Screen, text: string, asWindow: boolean) {
      const p = pointerIn(e, on);
      if (el.parentNode !== p.document.body) p.document.body.append(el);
      note.textContent = text;
      el.classList.toggle("window", asWindow);
      // A window is held by its title bar, as a real one is; a name sits beside the pointer.
      el.style.translate = asWindow ? `${Math.round(p.x) - 40}px ${Math.round(p.y) - 14}px` : `${Math.round(p.x) + 12}px ${Math.round(p.y) + 14}px`;
    },
    hide: () => el.remove(),
  };
}
// ---- the list ----

type ListProps = {
  project: Project;
  tab: Tab;
  /** The shown page. */
  shown: string;
  title: (pg: Page) => string;
  /** Each page tab carries its Browser Profile's colour (Page Profiles). */
  dots: boolean;
  onClose: (pageId: string) => void;
};

/** The pages and groups of a window, in either direction. */
function PageList(props: ListProps & { side?: boolean; class?: string; onDragging?: (on: boolean) => void }) {
  let list!: HTMLDivElement;
  const screen = useScreen();
  const pid = () => props.project.id;
  const wid = () => props.tab.id;
  const tabEl = (id: string) => list.querySelector<HTMLElement>(`[data-page="${id}"] [role="tab"]`);
  const editGroup = (groupId: string) => setEditing({ projectId: pid(), tabId: wid(), groupId, doc: list.ownerDocument });

  // The bold border slides only on a switch, as the sidebar's does.
  const [gliding, setGliding] = createSignal(false);
  let glideTimer: number | undefined;
  createEffect(on(() => props.shown, () => {
    clearTimeout(glideTimer);
    setGliding(true);
    glideTimer = window.setTimeout(() => setGliding(false), 300);
  }, { defer: true }));
  onCleanup(() => clearTimeout(glideTimer));
  createEffect(on(() => props.shown, (id) => {
    requestAnimationFrame(() => list.isConnected && tabEl(id)?.scrollIntoView({ block: "nearest", inline: "nearest" }));
  }));

  // ---- dragging ----
  onMount(() => {
    const id = wid(), mine: List = { el: list, tab: props.tab, side: !!props.side };
    lists.set(id, mine);
    onCleanup(() => lists.get(id) === mine && lists.delete(id));
  });
  const [lifted, setLifted] = createSignal<string | null>(null);
  /** A drag just ended: the click that follows it is not a pick. */
  let dragged = false;
  let stopDrag: (() => void) | undefined;
  onCleanup(() => stopDrag?.());

  /** Press on a tab or a group's header: past a few pixels it is a drag, and Escape takes it back. Off the
   *  list, the tabs get a window of their own, or go to the browser window whose tabs they are over. */
  const startDrag = (e: PointerEvent, what: DraggedPages) => {
    if (e.button !== 0) return;
    const el = e.currentTarget as HTMLElement, view = viewOf(el), from = { x: e.clientX, y: e.clientY };
    const drag = tabDrag(props.tab, what, screen), onDragging = props.onDragging;
    let on = false, away = false, ghost: ReturnType<typeof dragGhost> | undefined;
    const name = () => {
      if ("page" in what) return props.title(props.tab.pages!.find((pg) => pg.id === what.page)!);
      return groupName(props.tab, props.tab.groups!.find((g) => g.id === what.group)!);
    };
    /** Taken as the drag starts: once the tabs are out, the page is hidden. A page not on screen has none. */
    let picture: Promise<string | undefined> = Promise.resolve(undefined);
    const takePicture = () => {
      if (!draggedPages(props.tab, what).some((pg) => pg.id === props.shown)) return;
      // Under the open strip the page is hidden already, with its picture in place.
      const there = el.closest(".win")?.querySelector<HTMLImageElement>("img.pagepic")?.src;
      picture = there ? Promise.resolve(there) : pagePicture(props.shown);
    };
    const makeGhost = () => {
      const g = "group" in what ? props.tab.groups?.find((x) => x.id === what.group) : undefined;
      return dragGhost(name(), el.querySelector(g ? ".ptile svg" : ".tfav"), g && groupColor(g), picture);
    };
    /** Webviews lie over all HTML: they hide while the tabs are outside their list. */
    const setAway = (to: boolean) => {
      if (away !== to) setBrowsersSuspended((away = to));
      if (!to) ghost?.hide();
    };
    const move = (ev: PointerEvent) => {
      if (!on) {
        if (Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < DRAG_FROM) return;
        on = true;
        el.setPointerCapture(ev.pointerId);
        setLifted("page" in what ? what.page : what.group);
        takePicture();
        onDragging?.(true);
        view.document.body.classList.add("dragging-project");
      }
      const to = drag.other(ev);
      if (!to && drag.own(ev)) return setAway(false);
      if (!to) drag.free(ev);
      setAway(true);
      const text = to === "into" ? "Move here" : to === "no" ? "Can't move to a project on another host" : drag.alone() ? "Drop on another window's tabs" : "New window";
      (ghost ??= makeGhost()).at(ev, screen, text, !to && !drag.alone());
    };
    const finish = (keep: boolean) => {
      stopDrag = undefined;
      view.removeEventListener("pointermove", move);
      view.removeEventListener("pointerup", up);
      view.removeEventListener("pointercancel", cancel);
      view.removeEventListener("keydown", key, true);
      if (!on) return;
      setLifted(null);
      view.document.body.classList.remove("dragging-project");
      dragged = true;
      setTimeout(() => (dragged = false));
      if (keep) drag.drop();
      else drag.end();
      // After the drop, so a moved page's webview comes back where it is now.
      setAway(false);
      onDragging?.(false);
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !on) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      finish(false);
    };
    stopDrag?.();
    stopDrag = cancel;
    view.addEventListener("pointermove", move);
    view.addEventListener("pointerup", up);
    view.addEventListener("pointercancel", cancel);
    view.addEventListener("keydown", key, true);
  };
  /** Where dragged tabs would land in this list. */
  const drop = () => {
    const a = aim();
    return a?.tabId === wid() && a.at && !onto() ? { at: a.at, pos: a.pos! } : null;
  };
  // ---- keys and menus ----
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !(e.target as Element).matches('[role="tab"]')) return;
    const seen = (props.tab.pages ?? []).filter((p) => pageSeen(props.tab, p)), n = seen.length;
    const at = (e.target as Element).closest<HTMLElement>("[data-page]")!.dataset.page!, i = seen.findIndex((p) => p.id === at);
    if (e.key === "Delete") {
      e.preventDefault();
      props.onClose(at);
      requestAnimationFrame(() => list.isConnected && tabEl(props.shown)?.focus());
      return;
    }
    const to = { [props.side ? "ArrowDown" : "ArrowRight"]: (i + 1) % n, [props.side ? "ArrowUp" : "ArrowLeft"]: (i - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    showPage(pid(), wid(), seen[to].id);
    tabEl(seen[to].id)?.focus();
  };

  const moveOut = (page: string) => batch(() => {
    const from = wid(), made = detachPages(pid(), from, { page });
    if (made) moveDownloads([page], from, made);
  });

  const pageMenu = (pg: Page): CtxItem[] => {
    const mine = pageGroup(props.tab, pg);
    return [
      { label: "Add to new group", run: () => editGroup(newPageGroup(pid(), wid(), pg.id)) },
      ...(props.tab.groups ?? []).filter((g) => g.id !== mine?.id).map((g) => ({
        label: `Move to ${groupName(props.tab, g)}`, run: () => setPageInGroup(pid(), wid(), pg.id, g.id),
      })),
      ...(mine ? [{ label: "Remove from group", run: () => setPageInGroup(pid(), wid(), pg.id, undefined) }] : []),
      ...((props.tab.pages?.length ?? 0) > 1 ? [{ label: "Move to new window", run: () => moveOut(pg.id) }] : []),
      "sep",
      { label: "Close tab", run: () => props.onClose(pg.id) },
    ];
  };

  const PageTab = (p: { page: Page }) => {
    const on = () => p.page.id === props.shown;
    const name = () => props.title(p.page);
    const profile = () => pageProfile(props.project, props.tab, p.page);
    const errors = () => (app.settings.debugMenu && !on() ? consoleErrors[p.page.id]?.length ?? 0 : 0);
    return (
      <div
        class="ptab" role="presentation" data-page={p.page.id} data-group={p.page.group ?? ""}
        classList={{ on: on(), lifted: lifted() === p.page.id, onto: onto() === p.page.id }}
        style={onto() === p.page.id ? { "--gc": `var(--tg-${nextGroupColor(props.tab)})` } : {}}
        onPointerDown={(e) => !(e.target as Element).closest(".ptx") && startDrag(e, { page: p.page.id })}
        onMouseDown={(e) => e.button === 1 && e.preventDefault()}
        onAuxClick={(e) => e.button === 1 && props.onClose(p.page.id)}
        onContextMenu={(e) => openCtxMenu(e, pageMenu(p.page))}
      >
        <button
          type="button" class="pt-main" role="tab" aria-selected={on()} tabindex={on() ? 0 : -1} aria-label={name()}
          title={[name(), browserInfo[p.page.id]?.url || p.page.url, props.dots && profile().name].filter(Boolean).join("\n")}
          onClick={() => !dragged && showPage(pid(), wid(), p.page.id)}
        >
          <span class="ptile">
            <TabIcon pageId={p.page.id} url={p.page.url}>
              <Show when={errors()}><i class="perr" title={`${errors()} console errors`} /></Show>
            </TabIcon>
          </span>
          <Show when={props.dots}><i class="pdot" style={{ "--pc": profileColor(profile()) }} /></Show>
          <span class="ptn">{name()}</span>
        </button>
        <button type="button" class="ptx" tabindex={-1} title="Close tab" aria-label={`Close ${name()}`} onClick={() => props.onClose(p.page.id)}><Icon name="x" size={12} /></button>
      </div>
    );
  };

  const Group = (p: { group: PageGroup }) => {
    const g = p.group;
    const name = () => groupName(props.tab, g);
    const seen = () => groupPages(props.tab, g.id).filter((pg) => pageSeen(props.tab, pg));
    const menu = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      editGroup(g.id);
    };
    return (
      <div class="pgrp" role="presentation" classList={{ lifted: lifted() === g.id, bare: !seen().length }} style={{ "--gc": groupColor(g) }}>
        <div class="phead" role="presentation" data-head={g.id} data-group={g.id} onContextMenu={menu} onPointerDown={(e) => !(e.target as Element).closest(".ptx") && startDrag(e, { group: g.id })}>
          <button
            type="button" class="pt-main" aria-expanded={!g.folded} aria-label={`Group ${name()}`}
            title={`${name()}\nClick to ${g.folded ? "unfold" : "fold"} · right-click to rename or recolour`}
            onClick={() => !dragged && editPageGroup(pid(), wid(), g.id, { folded: !g.folded })}
          >
            <span class="ptile"><Icon name={props.side ? (g.folded ? "folder" : "folder-open") : g.folded ? "chevron-right" : "chevron-down"} size={props.side ? 16 : 11} /></span>
            <span class="ptn">{name()}</span>
            <Show when={g.folded && g.name.trim()}><span class="ptc">{groupPages(props.tab, g.id).length}</span></Show>
          </button>
          <Show when={props.side}>
            <button type="button" class="ptx" title="Group options" aria-label={`Options for group ${name()}`} onClick={menu}><Icon name="ellipsis" size={14} /></button>
          </Show>
        </div>
        <For each={seen()}>{(pg) => <PageTab page={pg} />}</For>
        <Show when={props.side && !g.folded}>
          <button type="button" class="ptnew" data-new={g.id} data-group={g.id} title="New tab in this group" aria-label={`New tab in ${name()}`} onClick={() => newIn(pid(), wid(), g.id)}>
            <span class="ptile"><Icon name="plus" size={12} /></span><span class="ptn">New tab</span>
          </button>
        </Show>
      </div>
    );
  };

  return (
    <div
      class={props.class} classList={{ gliding: gliding() }} ref={list} role="tablist" aria-label="Pages"
      aria-orientation={props.side ? "vertical" : "horizontal"} onKeyDown={onKeyDown}
    >
      <For each={pageRows(props.tab)}>{(row) => (isPageGroup(row) ? <Group group={row} /> : <PageTab page={row} />)}</For>
      <Show when={drop()}>
        {(d) => {
          const into = () => props.tab.groups?.find((g) => g.id === d().at.group);
          return <i class="pdrop" style={{ [props.side ? "top" : "left"]: `${d().pos - 1}px`, ...(into() ? { background: groupColor(into()!) } : {}) }} />;
        }}
      </Show>
    </div>
  );
}

/** The tabs in the title bar. */
export const TopTabs = (props: ListProps) => <PageList {...props} class="ptabs" />;

/** The tabs down the side: a column beside the page, or a strip of tiles that opens over it on hover. */
export function SideTabs(props: ListProps & { room: number; onNew: () => void; cover: (on: boolean) => Promise<void> }) {
  let col!: HTMLDivElement;
  const width = useSideWidth(() => props.tab.side);
  const narrow = () => props.room < NARROW;
  const strip = () => stripOnly(props.tab, props.room);
  const [open, setOpen] = createSignal(false);
  const [dragging, setDragging] = createSignal(false);
  let over = false;
  /** Just folded, or a page just picked: it stays folded until the pointer has left. */
  let hold = false;
  let want = false;
  let timer: number | undefined;

  const float = async (to: boolean) => {
    clearTimeout(timer);
    if (want === to) return;
    want = to;
    if (!to) {
      setOpen(false);
      return void props.cover(false);
    }
    // The page's picture is in place before the list lies over it.
    await props.cover(true);
    if (want) setOpen(true);
  };
  /** A menu or popover opened from the list, or a drag, holds it as it is. */
  const held = () => dragging() || ctxMenuOpen() || editing()?.tabId === props.tab.id;
  const enter = () => {
    over = true;
    clearTimeout(timer);
    if (strip() && !hold && !held()) timer = window.setTimeout(() => over && strip() && !held() && void float(true), OPEN_MS);
  };
  const leave = () => {
    over = hold = false;
    clearTimeout(timer);
    timer = window.setTimeout(() => !over && !held() && void float(false), FOLD_MS);
  };
  createEffect(on(held, (h) => !h && !over && void float(false), { defer: true }));
  createEffect(on(strip, (s) => !s && void float(false), { defer: true }));
  // Another page: fold, so it is seen rather than the picture of the last one.
  createEffect(on(() => props.shown, () => {
    if (!want) return;
    hold = over;
    void float(false);
  }, { defer: true }));
  onCleanup(() => void float(false));

  const face = () => (!strip() ? ["chevrons-left", "Fold to icons"] : open() ? ["pin", "Keep tabs open"] : ["chevrons-right", "Pin tabs open"]);
  const toggle = () => {
    const folding = !strip();
    hold = folding && over;
    setTabsFolded(props.project.id, props.tab.id, folding);
  };

  return (
    <>
      <div
        class="ptcol" classList={{ strip: strip(), open: open() }} ref={col}
        style={{ "--col": `${width.width() ?? COLUMN}px`, "--room": `${props.room}px` }}
        onPointerEnter={enter} onPointerLeave={leave}
      >
        <div class="ptin">
          <div class="pthd">
            <span>Tabs</span>
            <Show when={!narrow()}>
              <button type="button" class="collapse" title={face()[1]} aria-label={face()[1]} aria-expanded={!strip() || open()} onClick={toggle}><Icon name={face()[0]} size={14} /></button>
            </Show>
          </div>
          <PageList {...props} side class="ptlist" onDragging={setDragging} />
          <button type="button" class="add ptadd" title="New tab" aria-label="New tab" onClick={() => props.onNew()}>
            <span class="glyph"><Icon name="plus" size={14} /></span><span class="label">New tab</span>
          </button>
        </div>
      </div>
      <Show when={!strip()}>
        <SideResizer
          pane={() => col} min={COLUMN_MIN} rest={Math.max(props.room * 0.4, props.room - 400)} label="Resize the tabs"
          onLive={width.setLive}
          onSave={(w) => setSidePane(props.project.id, props.tab.id, { side: w })}
          onHide={() => setTabsFolded(props.project.id, props.tab.id, true)}
        />
      </Show>
    </>
  );
}
