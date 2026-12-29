import "./canvas.css";
import { type JSX, For, Match, Show, Switch, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import {
  lifted, wsOf, type Page, type Project, type Tab, activePage, addPage, agentOf, app, focusTab, isRemote, isTerminal, live, removePage,
  canvasTabs, minimiseTab, removeTab, repoOf, restoreTab, isShared, ownerOf, setRatio, showPage, space, spaceLabel, swapTabs, tabIcon, tabName, pageProfile, toggleMono, visibleTabs,
} from "../shared/state/state";
import {
  ProfileAvatar, profileColor, profilesInUse, toggleProfileMenu, browserInfo, nativeBrowsers, closeBrowser, closePage,
  browserBack, browserForward, browserReload, navigateBrowser, answerPassword, openExternalIn,
  passwordPrompts, pickElement, placeBrowser, screenshotPage, profilesSupported, setBrowsersSuspended, consoleErrors,
  debugPortOf, debugSupport, profilesKey, browserKeys, focusApp, focusPage, DebugButton, ExtensionButtons, extensionsSupported, fwdOfPage, heldBy, RemoteStart,
  TunnelBar, TunnelChip, TunnelHeld, FavBar, StartPage, closeFavEdit, favEditFor, starPage, DownloadBar, DownloadButton,
  forgetDownloads, AddressField, HistoryView, historyProfile, pagePicture,
} from "../modules/browser";
import { type Screen, screen, screenOfPointer, useScreen, viewOf } from "../shared/screens";
import { sendWindow } from "./send";
import { type Rect, neighbour, ratioAt, tile } from "./layout";
import { clock, flash, showToast } from "../shared/ui/ui";
import { hintKeys, withKey } from "../shared/keys/keymap";
import { Caps, HintCaps } from "../shared/keys/Keys";
import { hintsShown } from "../shared/keys/hints";
import { Icon } from "../shared/ui/lucide";
import { WinName } from "./winname";
import { closeSession, ensureSession, focusSession, mountSession, unmountSession } from "../modules/terminal";
import { runsInSandbox, sandboxOf } from "../modules/sandbox";
import { IssuesPanel, dev, panelTitle } from "../modules/issues";
import { Editor, dirtyCount, dropEditor } from "../modules/editor";

import { GitPanel, gitOf } from "../modules/git";
import { AgentsPanel } from "../modules/agents";
import { DbPanel } from "../modules/db";
import { DockerPanel, closeDockerWindow } from "../modules/docker";
import { MonitorPanel } from "../modules/monitor";
import { NewsPanel } from "../modules/news";
import { WhatsAppPanel, unreadChats } from "../modules/whatsapp";
import { CalcPanel } from "../modules/calc";
import { WorkflowPanel } from "../modules/workflows";
import { closeSession as closeDbSession, dbTitle, isProd } from "../modules/db";
import { SIG_TEXT, sigOf } from "../modules/signals";
import { askOf } from "../shared/sigs";
import { hostHue, monogram } from "../shared/ui/favicons";
import { ago } from "../shared/text/ago";

/** Loads shorter than this (HMR, cache) show no line at all, so they don't flicker. Matches .loadbar's delay. */
const LOAD_SHOW_MS = 150;

/**
 * A thin line on the edge above a browser page while it loads. The webview only reports
 * started / finished, so the line creeps toward ~88% and fills then fades when the page is done.
 */
function LoadBar(props: { loading: boolean }) {
  const [run, setRun] = createSignal(0); // 0 hides it; bumped per load so each gets a fresh line
  let el: HTMLDivElement | undefined;
  let started = 0;
  let timer = 0;
  createEffect(on(() => props.loading, (loading) => {
    clearTimeout(timer);
    if (loading) {
      started = performance.now();
      return setRun((n) => n + 1);
    }
    if (!el || !run()) return;
    if (performance.now() - started < LOAD_SHOW_MS) return setRun(0);
    // Freeze the line where the trickle got to, then let it fill and fade.
    el.style.width = getComputedStyle(el).width;
    el.classList.add("done");
    void el.offsetWidth;
    el.style.width = "";
    timer = window.setTimeout(() => setRun(0), 450);
  }));
  onCleanup(() => clearTimeout(timer));
  return <Show when={run()} keyed>{(_n) => <div class="loadbar" ref={el} />}</Show>;
}

const BAR = 28;
const NAV = 32;
const FAVS = 26;
const px = (n: number) => `${Math.round(n)}px`;

/** Each Screen's last measured viewport size, for the keyboard helpers that run outside the component. */
const last: Record<Screen, { w: number; h: number }> = { main: { w: 0, h: 0 }, second: { w: 0, h: 0 } };

/** Tiling of a project's workspace on a Screen at a given viewport size. Minimised tabs are left out. */
function layoutOf(p: Project, { w, h }: { w: number; h: number }, on: Screen = screen()) {
  const tabs = canvasTabs(p, wsOf(p, on));
  const sp = space(p, wsOf(p, on));
  const mono = tabs.findIndex((t) => t.id === sp.mono);
  const focus = tabs.findIndex((t) => t.id === sp.focus);
  const t = tile(tabs.length, sp.layout, sp.ratio, w, h, app.gap, mono, focus, app.settings.monoGutter);
  return { tabs, rects: t.rects, split: t.split, mono, focus };
}

type DragState = { id: string; dx: number; dy: number; dropId: string | null; ws: number | null };

export default function Canvas(props: { project: Project }) {
  /** The OS window this canvas is in, and the workspace and tiling it shows there. */
  const mine = useScreen();
  const ws = () => wsOf(props.project, mine);
  const sp = () => space(props.project, ws());
  let viewport!: HTMLDivElement;
  let splitEl!: HTMLDivElement;
  let ro: ResizeObserver | undefined;
  let settleRaf = 0;
  let sizeTimer: number | undefined;

  const [size, setSize] = createSignal({ w: 0, h: 0 });
  /** False for one frame after a resize, so the window snaps instead of animating. */
  const [settled, setSettled] = createSignal(true);
  const [drag, setDrag] = createSignal<DragState | null>(null);
  const [splitOn, setSplitOn] = createSignal(false);
  /** Tab whose size readout is showing. */
  const [sized, setSized] = createSignal<string | null>(null);

  const tiling = createMemo(() => layoutOf(props.project, size(), mine));
  const rectById = createMemo(() => {
    const t = tiling();
    const m = new Map<string, Rect>();
    t.tabs.forEach((tab, i) => m.set(tab.id, t.rects[i]));
    return m;
  });
  const anyDrag = createMemo(() => drag() !== null);
  const animOn = () => settled() && drag() === null && !splitOn();
  const splitRect = () => (tiling().mono >= 0 ? undefined : tiling().split);

  /** During a hold, the windows the focused one can jump to, each with the keys that reach it. */
  const holdTargets = createMemo(() => {
    const out: Record<string, { focus: string[]; swap: string[] }> = {};
    if (!hintsShown() || screen() !== mine || sp().mono) return out;
    const t = tiling();
    const i = t.tabs.findIndex((tab) => tab.id === sp().focus);
    if (i < 0) return out;
    for (const [d, dx, dy] of [["left", -1, 0], ["up", 0, -1], ["down", 0, 1], ["right", 1, 0]] as const) {
      const to = t.tabs[neighbour(t.rects, i, dx, dy)];
      if (!to || !hintKeys(`focus-${d}`).length) continue;
      const target = (out[to.id] ??= { focus: [], swap: [] });
      target.focus.push(`focus-${d}`);
      if (hintKeys(`swap-${d}`).length) target.swap.push(`swap-${d}`);
    }
    return out;
  });
  /** A stack window can become the main one; it has no button of its own to carry the key. */
  const canMain = () => sp().layout === "master" && tiling().tabs[0]?.id !== sp().focus && hintKeys("main").length > 0;

  const local = (x: number, y: number) => {
    const r = viewport.getBoundingClientRect();
    return { x: x - r.left, y: y - r.top };
  };

  const showSizing = (id: string) => {
    setSized(id);
    clearTimeout(sizeTimer);
    sizeTimer = window.setTimeout(() => setSized(null), 700);
  };

  onMount(() => {
    const view = viewOf(viewport);
    ro = new view.ResizeObserver(([entry]) => {
      const { width: w, height: h } = entry.contentRect;
      last[mine] = { w, h };
      setSize({ w, h });
      setSettled(false);
      view.cancelAnimationFrame(settleRaf);
      settleRaf = view.requestAnimationFrame(() => setSettled(true));
    });
    ro.observe(viewport);
  });
  onCleanup(() => {
    ro?.disconnect();
    viewOf(viewport).cancelAnimationFrame(settleRaf);
    clearTimeout(sizeTimer);
  });

  const startSplit = (e: PointerEvent) => {
    e.preventDefault();
    splitEl.setPointerCapture(e.pointerId);
    setSplitOn(true);
    const pid = props.project.id;
    const move = (ev: PointerEvent) => {
      const q = local(ev.clientX, ev.clientY);
      setRatio(pid, ratioAt(q.x, size().w, app.gap), mine);
      const first = tiling().tabs[0];
      if (first) showSizing(first.id);
    };
    const up = () => {
      splitEl.removeEventListener("pointermove", move);
      splitEl.removeEventListener("pointerup", up);
      splitEl.removeEventListener("pointercancel", up);
      setSplitOn(false);
    };
    splitEl.addEventListener("pointermove", move);
    splitEl.addEventListener("pointerup", up);
    splitEl.addEventListener("pointercancel", up);
  };

  /** One window. Keyed by the tab object, so it survives reordering. */
  const Win = (wp: { tab: Tab }) => {
    const tab = wp.tab;
    const id = tab.id;
    /** The project it belongs to: on a Shared Workspace, not always the active one. Kept once the window
     *  is gone, for what still lets go of it then. */
    const owner = createMemo<Project>((was) => ownerOf(id) ?? was, props.project);
    const isBrowser = tab.kind === "browser";
    const isIssues = tab.kind === "issues";
    const isEditor = tab.kind === "editor";
    const isGit = tab.kind === "git";
    const isAgents = tab.kind === "agents";
    const isDb = tab.kind === "db";
    const isDocker = tab.kind === "docker";
    const isMonitor = tab.kind === "monitor";
    const isNews = tab.kind === "news";
    const isWhatsApp = tab.kind === "whatsapp";
    const isCalc = tab.kind === "calc";
    const isWorkflow = tab.kind === "workflow";
    const isPanel = isIssues || isEditor || isGit || isAgents || isDb || isDocker || isMonitor || isNews || isCalc || isWorkflow || isWhatsApp;

    let barEl!: HTMLDivElement;
    let termEl!: HTMLDivElement;
    let pageEl!: HTMLDivElement;
    let inputEl!: HTMLInputElement;
    let placeRaf = 0;
    let pageRo: ResizeObserver | undefined;

    const rect = () => rectById().get(id) ?? { x: 0, y: 0, w: 0, h: 0 };
    const focused = createMemo(() => sp().focus === id);
    const mono = createMemo(() => sp().mono === id);
    /** Another window is maximized over this one (it keeps its tiled rect underneath). */
    const buried = createMemo(() => { const m = sp().mono; return !!m && m !== id; });
    // Mono (carousel) gives every window a rect: the focused one centered, its neighbours
    // in the gutters, the rest zero-sized. Zero-sized windows are hidden; the neighbours dim.
    const hidden = createMemo(() => { const r = rect(); return r.w <= 0 || r.h <= 0; });
    const peek = createMemo(() => sp().layout === "mono" && !focused() && !hidden());
    const dragging = createMemo(() => drag()?.id === id);
    const dropping = createMemo(() => drag()?.dropId === id);
    const z = () => (dragging() ? 7 : mono() ? 4 : focused() ? 3 : 2);
    const geom = () => {
      const r = rect();
      const d = drag();
      const dx = d?.id === id ? d.dx : 0;
      const dy = d?.id === id ? d.dy : 0;
      return { left: r.x + dx, top: r.y + dy };
    };
    /** A web app set to "app" hides the address and favourites bars; ⋯ shows them for this window. */
    const [showAddr, setShowAddr] = createSignal(false);
    const appBar = () => isBrowser && agentOf(tab)?.bar === "app";
    const bare = () => appBar() && !showAddr();
    const tipText = () => {
      const r = rect();
      if (bare()) return <>{Math.round(r.w)} × {Math.max(0, Math.round(r.h - BAR))} <span>px</span></>;
      if (isBrowser) {
        const favs = owner().favs.length ? FAVS : 0;
        return <>{Math.round(r.w)} × {Math.max(0, Math.round(r.h - BAR - NAV - favs))} <span>px</span></>;
      }
      if (isPanel) {
        return <>{Math.round(r.w)} × {Math.max(0, Math.round(r.h - BAR))} <span>px</span></>;
      }
      const cols = Math.max(0, Math.floor((r.w - 22) / 7.8));
      const rows = Math.max(0, Math.floor((r.h - 28 - 14) / 17));
      return <>{cols} × {rows} <span>cols × rows</span></>;
    };

    const title = () =>
      isBrowser ? (browserInfo[pageId()]?.title ?? "")
      : isIssues ? panelTitle(repoOf(owner()))
      : isEditor ? (tab.path ? `${tab.path.split("/").pop()}${dirtyCount(id) ? ` · ${dirtyCount(id)} modified` : ""}` : owner().name)
      : isGit ? `${owner().name} · ${gitOf(owner().id).status?.branch ?? ""}`
      : isAgents ? "the + menu, for every project"
      : isDb ? dbTitle(owner(), tab)
      : isWhatsApp ? (unreadChats() ? `${unreadChats()} unread` : "")
      : (live[id]?.title ?? "");

    /** Browser windows: the shown page. Back, reload, the address and the star act on it. */
    const page = () => activePage(tab);
    const pageId = () => page()?.id ?? "";
    /** Browser windows: the shown page's Browser Profile (the window's, unless Page Profiles let it pick its own). */
    const profile = () => pageProfile(owner(), tab, page());
    /** Page Profiles are on and worth showing: each page tab carries its profile's colour. */
    const pageDots = () => tab.profileScope === "page" && nativeBrowsers && profilesInUse();
    const url = () => browserInfo[pageId()]?.url ?? page()?.url ?? "";
    const pageTitle = (pg: Page) => browserInfo[pg.id]?.title || (pg.url ? pg.url.replace(/^https?:\/\//, "") : "New tab");
    /** The shown page's load line: on the nav row, or on the title bar when the nav row is hidden. */
    const loadBar = () => (
      <Show when={pageId()} keyed>
        {(pid) => <LoadBar loading={browserInfo[pid]?.loading ?? false} />}
      </Show>
    );
    /** Close one page; closing the last one closes the window. */
    const closeTabPage = (pg: string) => {
      if ((tab.pages?.length ?? 0) < 2) return requestClose(id);
      removePage(owner().id, id, pg);
      closePage(pg);
    };
    const newPage = () => addPage(owner().id, id, "", { show: true });

    const blank = () => !url() || url() === "about:blank";
    /** The shown page's address, for the address field. */
    const address = () => (blank() ? "" : url());
    const isFav = () => !blank() && owner().favs.some((f) => f.url === url());
    /**
     * A blank browser shows the start page (favourite tiles), so its webview stays hidden until it has an address.
     * Native webviews draw above all HTML, so one under a maximized window is hidden too.
     */
    /** The History view is open in place of the page. */
    const [hist, setHist] = createSignal(false);
    /** While the address field's list is open the page's webview hides and its picture shows instead. */
    const [covering, setCovering] = createSignal(false);
    const [picture, setPicture] = createSignal<string>();
    let coverRun = 0;
    /** How long the picture stays after the list closes, so the webview is back before it goes. */
    const PICTURE_LINGER = 200;
    const coverPage = async (on: boolean) => {
      const run = ++coverRun;
      if (!on) {
        setCovering(false);
        setTimeout(() => run === coverRun && setPicture(undefined), PICTURE_LINGER);
        return;
      }
      if (blank() || held() || hist() || !nativeBrowsers) return setCovering(true);
      const src = await pagePicture(pageId());
      if (src) {
        const img = new Image();
        img.src = src;
        await img.decode().catch(() => {});
      }
      if (run !== coverRun) return;
      setPicture(src);
      setCovering(true);
    };
    /** Remote projects: the page's tunnel is opening or failed, so the window shows that instead of the webview. */
    const held = () => (blank() ? undefined : heldBy(pageId()));
    const here = () => !!page()?.here;
    const place = () => placeBrowser(owner(), tab, mine, blank() || buried() || held() || covering() || hist() ? null : pageEl.getBoundingClientRect());
    /** Keep the native webview on the placeholder while the window animates into place. */
    const follow = (ms = 250) => {
      const view = viewOf(pageEl);
      view.cancelAnimationFrame(placeRaf);
      const end = performance.now() + ms;
      const step = () => {
        place();
        if (performance.now() < end) placeRaf = view.requestAnimationFrame(step);
      };
      step();
    };

    onMount(() => {
      if (isBrowser) {
        pageRo = new (viewOf(pageEl).ResizeObserver)(() => place());
        pageRo.observe(pageEl);
        follow();
      } else if (!isPanel) {
        ensureSession(owner(), tab);
        mountSession(id, termEl);
      }
    });
    onCleanup(() => {
      pageRo?.disconnect();
      if (pageEl) viewOf(pageEl).cancelAnimationFrame(placeRaf);
      if (isBrowser) placeBrowser(owner(), tab, mine, null);
      else if (!isPanel) unmountSession(id, termEl);
    });

    if (isBrowser) {
      createEffect(on([rect, anyDrag, blank, pageId, buried, () => profilesKey(owner(), tab), () => !!held(), () => fwdOfPage(pageId())?.state, covering, hist], () => follow(), { defer: true }));
      createEffect(on(pageId, () => { setHist(false); setPicture(undefined); }, { defer: true }));
      // A blank page has nothing to do but take an address.
      createEffect(() => {
        if (focused() && blank() && !bare()) requestAnimationFrame(() => inputEl.focus());
      });
    } else if (!isPanel) {
      createEffect(() => {
        // after mount, so the session element is attached and visible when it takes focus
        if (focused()) requestAnimationFrame(() => focusSession(id));
      });
    }

    const doMax = () => {
      const wasMax = mono();
      toggleMono(owner().id, id);
      flash(wasMax ? "restore" : "maximize");
      showSizing(id);
    };

    /** This window is focused and the modifier is being held: its bar draws the keys. */
    const hinting = () => focused() && hintsShown() && screen() === mine;
    /** A control only trades its glyph for a key when that action still has one. */
    const hinted = (act: string) => hinting() && hintKeys(act).length > 0;
    const target = () => holdTargets()[id];
    /** A native webview's page draws above HTML, so a browser window takes its key in its title bar. */
    const targetInBar = isBrowser && nativeBrowsers;

    let starEl!: HTMLButtonElement;
    const star = () => {
      const s = favEditFor();
      if (s?.anchor === starEl) closeFavEdit();
      else starPage(owner().id, pageId(), url(), starEl);
    };
    const open = (u: string, here?: boolean) => {
      setHist(false);
      navigateBrowser(pageId(), u, here);
    };
    const toggleHist = () => {
      setHist(!hist());
      if (hist()) focusTab(owner().id, id);
    };

    /** The Browser keys (hotkeys.ts runs them), pressed in the window's bar or in its page (`inPage`, which has the keyboard). */
    const browserKey = (act: string, inPage: boolean) => {
      const pages = tab.pages ?? [];
      const step = (d: number) => {
        if (pages.length < 2) return;
        const i = pages.findIndex((pg) => pg.id === pageId());
        const next = pages[(i + d + pages.length) % pages.length].id;
        showPage(owner().id, id, next);
        // The page that was shown hides: the shown one takes the keyboard once it is placed.
        if (inPage) requestAnimationFrame(() => focusPage(next));
      };
      switch (act) {
        case "address":
          if (bare()) setShowAddr(true);
          if (inPage) focusApp();
          requestAnimationFrame(() => {
            inputEl.focus();
            inputEl.select();
          });
          break;
        case "page-new":
          // A blank page focuses its address itself.
          if (inPage) focusApp();
          newPage();
          break;
        case "page-close": {
          const last = pages.length < 2;
          closeTabPage(pageId());
          if (!inPage) break;
          if (last) focusApp();
          else requestAnimationFrame(() => focusPage(pageId()));
          break;
        }
        case "page-next":
        case "page-prev":
          step(act === "page-next" ? 1 : -1);
          break;
        case "reload":
          browserReload(pageId());
          break;
        case "favourite":
          if (blank()) break;
          if (inPage) focusApp();
          star();
          break;
        case "history":
          if (inPage) focusApp();
          toggleHist();
          break;
      }
    };
    if (isBrowser) {
      browserKeys.set(id, browserKey);
      onCleanup(() => browserKeys.delete(id));
    }

    const startDrag = (e: PointerEvent) => {
      if (e.button !== 0 || (e.target as Element).closest("button, .ptab, .win-name, .win-name-edit")) return;
      if (!rectById().get(id)) return;
      e.preventDefault();
      const pid = owner().id;
      const start = local(e.clientX, e.clientY);
      barEl.setPointerCapture(e.pointerId);
      focusTab(pid, id);
      setBrowsersSuspended(true);

      let dropId: string | null = null;
      /** The workspace it would be sent to: a workspace button's, or the one on the other Screen. */
      let to: number | null = null;
      let btn: HTMLElement | null = null;
      setDrag({ id, dx: 0, dy: 0, dropId: null, ws: null });

      const move = (ev: PointerEvent) => {
        const q = local(ev.clientX, ev.clientY);
        const t = tiling();
        // The window under the pointer is the swap target.
        const hit = t.tabs.find((x, i) => {
          const r = t.rects[i];
          return x.id !== id && q.x > r.x && q.x < r.x + r.w && q.y > r.y && q.y < r.y + r.h;
        });
        // A workspace button under the pointer is the send target.
        const el = barEl.ownerDocument.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>("#spaces [data-ws]") ?? null;
        // Or the other Screen's canvas, once the pointer is over that window.
        const over = screenOfPointer(ev, mine);
        const target = over ? over.document.querySelector<HTMLElement>(".stage") : el && Number(el.dataset.ws) !== ws() ? el : null;
        if (target !== btn) {
          btn?.classList.remove("target");
          btn = target;
          btn?.classList.add("target");
        }
        to = over ? wsOf(props.project, over.screen) : target ? Number(target.dataset.ws) : null;
        dropId = over ? null : hit?.id ?? null;
        setDrag({ id, dx: q.x - start.x, dy: q.y - start.y, dropId, ws: to });
      };

      const up = () => {
        barEl.removeEventListener("pointermove", move);
        barEl.removeEventListener("pointerup", up);
        barEl.removeEventListener("pointercancel", up);
        btn?.classList.remove("target");
        setBrowsersSuspended(false);
        setDrag(null);
        if (to !== null) {
          sendWindow(owner(), tab, to);
        } else if (dropId !== null) {
          const other = tiling().tabs.find((x) => x.id === dropId);
          swapTabs(pid, id, dropId);
          flash(`swap with ${other?.kind ?? "window"}`);
        }
      };

      barEl.addEventListener("pointermove", move);
      barEl.addEventListener("pointerup", up);
      barEl.addEventListener("pointercancel", up);
    };

    return (
      <div
        class="win"
        data-tab={id}
        data-kind={tab.kind}
        classList={{
          focused: focused(),
          "sig-blocked": sigOf(tab) === "blocked",
          "sig-error": sigOf(tab) === "error",
          "sig-done": sigOf(tab) === "done",
          floating: dragging(),
          drop: dropping(),
          sizing: sized() === id,
          hidden: hidden(),
          peek: peek(),
          profiled: isBrowser && nativeBrowsers && profilesInUse(),
          prod: isDb && isProd(owner(), tab),
        }}
        style={{
          ...(isBrowser ? { "--pc": profileColor(profile()) } : {}),
          left: px(geom().left),
          top: px(geom().top),
          width: px(rect().w),
          height: px(rect().h),
          "z-index": z(),
        }}
        onPointerDown={() => focusTab(owner().id, id)}
      >
        <div
          class="bar"
          ref={barEl}
          onPointerDown={startDrag}
          onDblClick={(e) => {
            if (!(e.target as Element).closest("button, .ptab, .win-name, .win-name-edit")) doMax();
          }}
        >
          <Icon
            name={tabIcon(tab)}
            class={`mark ${
              isBrowser ? "web"
              : isIssues ? `plane${dev[repoOf(owner()).id]?.syncing ? " syncing" : ""}`
              : isEditor ? "editor"
              : isGit ? "git"
              : isAgents ? "agents"
              : isDb ? "db"
              : isDocker ? "docker"
              : isMonitor ? "monitor"
              : isNews ? "news"
              : isWhatsApp ? "whatsapp"
              : isCalc ? "calc"
              : isWorkflow ? "workflow"
              : (live[id]?.status ?? "connecting")
            }`}
          />
          <WinName project={owner()} tab={tab} />
          <Show when={isShared(tab.space)}><span class="from" title={`From ${owner().name}: its folder, favourites and profile`}>{owner().name}</span></Show>
          <Show when={sigOf(tab) === "blocked" && askOf(tab)} fallback={<Show when={live[id]?.agent}>
            {(a) => (
              <span class="ast" classList={{ [`s-${a().state}`]: true, seen: sigOf(tab) !== a().state }} title={a().msg}>
                <span class={`sg s-${a().state}`} />
                {SIG_TEXT[a().state]}
                {a().state === "working" ? "" : ` · ${ago(a().at, "narrow", clock())}`}
              </span>
            )}
          </Show>}>
            {(a) => <span class="ast s-blocked" title={a().msg}><span class="sg s-blocked" />{SIG_TEXT.blocked} · {ago(a().at, "narrow", clock())}</span>}
          </Show>
          <Show when={isBrowser && (tab.pages?.length ?? 0) > 1} fallback={<>{isBrowser && page() && <TabIcon pageId={pageId()} url={page()!.url} />}<span class="ttl">{title()}</span></>}>
            <div class="ptabs" role="tablist">
              <For each={tab.pages}>
                {(pg) => (
                  <div
                    class="ptab"
                    role="tab"
                    classList={{ on: pg.id === pageId() }}
                    aria-selected={pg.id === pageId()}
                    title={`${browserInfo[pg.id]?.url || pg.url}${pageDots() ? ` · ${pageProfile(owner(), tab, pg).name}` : ""}`}
                    onClick={() => showPage(owner().id, id, pg.id)}
                    onMouseDown={(e) => e.button === 1 && e.preventDefault()}
                    onAuxClick={(e) => e.button === 1 && closeTabPage(pg.id)}
                  >
                    <Show when={pageDots()}>
                      <i class="pdot" style={{ "--pc": profileColor(pageProfile(owner(), tab, pg)) }} />
                    </Show>
                    <TabIcon pageId={pg.id} url={pg.url}>
                      <Show when={(consoleErrors[pg.id]?.length ?? 0) > 0 && app.settings.debugMenu && pg.id !== pageId()}>
                        <i class="perr" title={`${consoleErrors[pg.id]!.length} console errors`} />
                      </Show>
                    </TabIcon>
                    <span>{pageTitle(pg)}</span>
                    <button title="Close tab" onClick={(e) => { e.stopPropagation(); closeTabPage(pg.id); }}><Icon name="x" size={12} /></button>
                  </div>
                )}
              </For>
            </div>
          </Show>
          <Show when={isBrowser}>
            <button class="newtab" title="New tab" onClick={newPage}><Icon name="plus" size={14} /></button>
          </Show>
          <Show when={appBar()}>
            <button title={showAddr() ? "Hide the address bar" : "Show the address bar"} onClick={() => setShowAddr(!showAddr())}>
              <Icon name={showAddr() ? "chevron-up" : "ellipsis"} size={13} />
            </button>
          </Show>
          <Show when={hinting() && canMain() && rect().w >= 360}>
            <span class="dh" aria-hidden="true"><HintCaps id="main" />main</span>
          </Show>
          <Show when={targetInBar && target()}>
            {(t) => <span class="dh" aria-hidden="true"><For each={t().focus}>{(k) => <HintCaps id={k} />}</For>focus</span>}
          </Show>
          {/* A Sandboxed Worktree's terminal: its agent runs in the sandbox; a shell's claude would. */}
          <Show when={tab.kind === "term" && sandboxOf(owner())}>
            <span
              class="sbx-win"
              classList={{ on: runsInSandbox(owner(), tab.cmd ?? "") }}
              title={
                runsInSandbox(owner(), tab.cmd ?? "")
                  ? `Sandboxed: this agent runs in ${sandboxOf(owner())}, a VM that sees only this worktree`
                  : `This runs ${isRemote(owner()) ? `on ${owner().host}` : "here"}; claude typed in it runs in sandbox ${sandboxOf(owner())}`
              }
            >
              <Icon name="shield" size={12} />
            </span>
          </Show>
          <button
            class="ctl mn"
            classList={{ hk: hinted("minimise") }}
            title={withKey("Minimise", "minimise")}
            onClick={() => minimiseTab(owner().id, id)}
          >
            <span class="g"><Icon name="minus" size={13} /></span>
            <Show when={hinting()}><HintCaps id="minimise" /></Show>
          </button>
          <button
            class="ctl"
            classList={{ hk: hinted("maximize") }}
            title={withKey("Maximize", "maximize")}
            onClick={doMax}
          >
            <span class="g"><Icon name="square" size={11} /></span>
            <Show when={hinting()}><HintCaps id="maximize" /></Show>
          </button>
          <button
            class="ctl"
            classList={{ hk: hinted("close") }}
            title={withKey("Close", "close")}
            onClick={() => requestClose(id)}
          >
            <span class="g"><Icon name="x" size={13} /></span>
            <Show when={hinting()}><HintCaps id="close" /></Show>
          </button>
          <Show when={bare()}>{loadBar()}</Show>
        </div>
        {isBrowser ? (
          <>
            <div class="nav" hidden={bare()}>
              <button title="Back" onClick={() => (hist() ? setHist(false) : browserBack(pageId()))}><Icon name="arrow-left" size={14} /></button>
              <button title="Forward" onClick={() => { setHist(false); browserForward(pageId()); }}><Icon name="arrow-right" size={14} /></button>
              <button title="Reload" onClick={() => { setHist(false); browserReload(pageId()); }}><Icon name="rotate-cw" size={14} /></button>
              <span class="addr" classList={{ tunnelled: isRemote(owner()) && !blank() && (here() || !!fwdOfPage(pageId())) }}>
                <TunnelChip project={owner()} pageId={pageId()} here={here() && !blank()} openExternal={() => openExternalIn(owner(), url(), here())} />
                <AddressField
                  project={owner()}
                  pageId={pageId()}
                  url={address()}
                  profileId={historyProfile(profile()).id}
                  room={rect().h - BAR - NAV - 14}
                  ref={(el) => (inputEl = el)}
                  onGo={open}
                  onOpen={(on) => void coverPage(on)}
                />
                <button
                  class="star"
                  ref={starEl}
                  aria-pressed={isFav()}
                  disabled={blank()}
                  title={withKey(isFav() ? "Edit favourite" : "Favourite this page", "favourite")}
                  onClick={star}
                >
                  <Icon name="star" size={14} class={isFav() ? "fill" : ""} />
                </button>
              </span>
              <button title={withKey("History", "history")} aria-label="History" aria-pressed={hist()} onClick={toggleHist}><Icon name="history" size={14} /></button>
              <Show when={nativeBrowsers && !blank() && !hist()}>
                <button title="Select element for the agent" onClick={() => pickElement(owner(), pageId())}>
                  <Icon name="crosshair" size={14} />
                </button>
                <button title="Screenshot the page and draw on it, for the agent" onClick={() => screenshotPage(owner(), pageId())}>
                  <Icon name="camera" size={14} />
                </button>
              </Show>
              <Show when={extensionsSupported()}>
                <ExtensionButtons projectId={owner().id} tabId={id} pageId={pageId()} profile={profile()} />
              </Show>
              <Show when={nativeBrowsers && app.settings.debugMenu && debugSupport().devtools}>
                <DebugButton projectId={owner().id} tabId={id} pageId={pageId()} port={debugPortOf(profile())} />
              </Show>
              <Show when={nativeBrowsers && profilesSupported()}>
                <button
                  class="avbtn"
                  aria-haspopup="menu"
                  title={`Profile: ${profile().name}${tab.profileScope === "page" ? " · this page" : ""} · cookies, sign-ins and autofill are this profile's`}
                  onClick={(e) => toggleProfileMenu(owner().id, id, e.currentTarget)}
                >
                  <ProfileAvatar profile={profile()} />
                </button>
              </Show>
              <Show when={nativeBrowsers}>
                <DownloadButton tabId={id} />
              </Show>
              <button title="Open in system browser" onClick={() => openExternalIn(owner(), url(), here())}><Icon name="external-link" size={14} /></button>
              <Show when={!bare()}>{loadBar()}</Show>
            </div>
            <Show when={passwordPrompts[pageId()]}>
              {(p) => (
                <div class="pwbar" role="alert">
                  <Icon name="key-round" size={14} />
                  <span>
                    {p().update ? "Update the saved password for " : "Save the password for "}
                    <b>{p().user || "this sign-in"}</b> on {p().origin.replace(/^https?:\/\//, "")} in {profile().name}?
                  </span>
                  <button class="primary" onClick={() => answerPassword(pageId(), true)}>{p().update ? "Update" : "Save"}</button>
                  <button onClick={() => answerPassword(pageId(), false)}>Not now</button>
                </div>
              )}
            </Show>
            <Show when={fwdOfPage(pageId())}>{(f) => <TunnelBar fwd={f()} />}</Show>
            <DownloadBar tabId={id} />
            <Show when={!bare()}>
              <FavBar projectId={owner().id} favs={owner().favs} url={url()} onOpen={open} />
            </Show>
            <div class="page" ref={pageEl}>
              <Show when={picture()}>{(src) => <img class="pagepic" classList={{ dim: covering() }} src={src()} alt="" />}</Show>
              <Show when={hist()}>
                <HistoryView project={owner()} profileId={historyProfile(profile()).id} profileName={historyProfile(profile()).name} onOpen={open} onClose={() => setHist(false)} />
              </Show>
              <Show when={blank() && !hist()}>
                <StartPage favs={owner().favs} onOpen={open} />
                <RemoteStart project={owner()} onOpen={open} />
              </Show>
              <Show when={!hist() && held()}>
                {(f) => <TunnelHeld project={owner()} fwd={f()} url={url()} onHere={() => navigateBrowser(pageId(), url(), true)} />}
              </Show>
              {/* Framed mode (Linux with TRICODE_FRAMED_BROWSERS=1): the page is framed here instead. */}
              <Show when={!nativeBrowsers && url() && !held() && !hist() ? `${pageId()}|${browserInfo[pageId()]?.rev ?? 0}|${browserInfo[pageId()]?.src ?? url()}` : false} keyed>
                {(k) => <iframe class="frame" src={k.split("|").slice(2).join("|")} title={url()} />}
              </Show>
            </div>
          </>
        ) : isIssues ? (
          <IssuesPanel project={repoOf(owner())} home={owner()} tab={tab} focused={focused()} />
        ) : isEditor ? (
          <Editor project={owner()} tab={tab} focused={focused()} />
        ) : isGit ? (
          <GitPanel project={owner()} tab={tab} focused={focused()} />
        ) : isAgents ? (
          <AgentsPanel project={owner()} />
        ) : isDb ? (
          <DbPanel project={owner()} tab={tab} focused={focused()} />
        ) : isDocker ? (
          <DockerPanel project={owner()} tab={tab} focused={focused()} />
        ) : isMonitor ? (
          <MonitorPanel project={owner()} tab={tab} focused={focused()} />
        ) : isNews ? (
          <NewsPanel project={owner()} tab={tab} focused={focused()} />
        ) : isWhatsApp ? (
          <WhatsAppPanel project={owner()} tab={tab} focused={focused()} />
        ) : isCalc ? (
          <CalcPanel project={owner()} tab={tab} focused={focused()} />
        ) : isWorkflow ? (
          <WorkflowPanel project={owner()} tab={tab} focused={focused()} />
        ) : (
          <div class="body" ref={termEl} />
        )}
        <Show when={!targetInBar && target()}>
          {(t) => (
            <div class="holdtarget" aria-hidden="true">
              <span class="big"><For each={t().focus}>{(k) => <HintCaps id={k} big />}</For></span>
              <Show when={rect().h >= 170 && rect().w >= 150}>
                <span class="to">Focus {tabName(tab)}</span>
                <Show when={t().swap.length}><small><For each={t().swap}>{(k) => <HintCaps id={k} />}</For> to swap</small></Show>
              </Show>
            </div>
          )}
        </Show>
        <div class="tip">{tipText()}</div>
      </div>
    );
  };

  return (
    <div class="viewport" classList={{ gap0: app.gap === 0, shared: isShared(ws()) }} ref={viewport}>
      <div class="world" classList={{ anim: animOn() }}>
        <For each={tiling().tabs.filter((t) => !lifted().has(t.id))}>{(tab) => <Win tab={tab} />}</For>
        <Show when={splitRect()}>
          {(s) => (
            <div
              class="split"
              classList={{ active: splitOn() }}
              ref={splitEl}
              style={{ left: px(s().x), top: px(s().y), width: px(s().w), height: px(s().h) }}
              onPointerDown={startSplit}
            />
          )}
        </Show>
      </div>
      <Show when={tiling().tabs.length === 0}>
        <Show
          when={visibleTabs(props.project, ws()).length}
          fallback={
            <div class="empty">
              <Show when={isShared(ws())} fallback={<b>Workspace {spaceLabel(props.project, ws())} of {props.project.name} is empty</b>}>
                <b>Shared workspace {spaceLabel(props.project, ws())} is empty</b>
                <div>What you put here stays when you switch project</div>
              </Show>
              <div><Caps id="term-like" /> opens a shell here</div>
              <div><Caps id={`move-${ws() + 1}`} /> from another workspace brings its focused window here</div>
            </div>
          }
        >
          {(n) => (
            <div class="empty">
              <b>{n() === 1 ? "The window here is" : `All ${n()} windows here are`} minimised</b>
              <div>Click a dimmed tab in the toolbar to bring one back</div>
              <div><Caps id="restore-last" /> brings back the last one</div>
            </div>
          )}
        </Show>
      </Show>
    </div>
  );
}

/** Move focus to the nearest window in direction (dx, dy). Returns false if there is none. */
export function focusDir(project: Project, dx: number, dy: number): boolean {
  const { tabs, rects } = layoutOf(project, last[screen()]);
  const i = tabs.findIndex((t) => t.id === space(project).focus);
  const n = neighbour(rects, i, dx, dy);
  if (n < 0 || n >= tabs.length) return false;
  focusTab(project.id, tabs[n].id);
  return true;
}

/** Swap the focused window with its neighbour in direction (dx, dy). Returns false if there is none. */
export function swapDir(project: Project, dx: number, dy: number): boolean {
  const { tabs, rects } = layoutOf(project, last[screen()]);
  const i = tabs.findIndex((t) => t.id === space(project).focus);
  if (i < 0) return false;
  const n = neighbour(rects, i, dx, dy);
  if (n < 0 || n >= tabs.length) return false;
  swapTabs(project.id, tabs[i].id, tabs[n].id);
  flash(`swap with ${tabName(tabs[n])}`);
  return true;
}

/** Close a tab with a 5s undo toast; its session is only ended when the toast expires. */
export function requestClose(tabId: string): void {
  const p = ownerOf(tabId);
  const index = p ? p.tabs.findIndex((t) => t.id === tabId) : -1;
  if (!p || index < 0) return;
  const tab: Tab = { ...p.tabs[index], pages: p.tabs[index].pages?.map((pg) => ({ ...pg })) };
  // Read the title first: removeTab drops the live entry.
  const title =
    tab.kind === "browser" ? browserInfo[activePage(tab)?.id ?? ""]?.title
    : tab.kind === "editor" ? tab.path ?? p.name
    : tab.kind === "git" ? `${p.name} git`
    : isTerminal(tab) ? live[tabId]?.title
    : undefined;
  removeTab(p.id, tabId);
  showToast(
    {
      msg: `Closed ${tabName(tab)}${title ? " · " + title : ""}.`,
      undo: () => restoreTab(p.id, tab, index),
    },
    () => (tab.kind === "browser" ? (closeBrowser(tab), forgetDownloads(tabId)) : isTerminal(tab) ? closeSession(tabId) : tab.kind === "editor" ? dropEditor(tabId) : tab.kind === "db" ? closeDbSession(tabId) : tab.kind === "docker" ? closeDockerWindow(tabId) : undefined),
  );
}

/** A browser page's site icon: a spinner while it loads, the site's icon, or else the host's
 *  letter (a globe for a new tab). `children` sit on its corner (the console error dot). */
function TabIcon(props: { pageId: string; url: string; children?: JSX.Element }) {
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
