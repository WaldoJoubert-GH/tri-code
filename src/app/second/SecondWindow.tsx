// The Second Window: another OS window that follows the active project and shows a different
// workspace of it, with its own toolbar. Chosen from design/second-window-prototype.html (variant A).
//
// It has no page of its own to speak of. This page opens it with `window.open` (second.rs gives it
// an OS window) and draws into its document, so both share one state, and a terminal's element or
// an editor's buffer simply moves. shared/screens.ts says which window is in use, and reaches both.

import "./second.css";
import { type JSX, Show, createEffect, createRoot, on } from "solid-js";
import { DelegatedEvents, delegateEvents, render } from "solid-js/web";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { activeProject, app, isRemote, keepSecondWs, setSecondWanted, spaceLabel, wsOf } from "../../shared/state/state";
import { type Screen, ScreenContext, documentOf, onRaise, screen, secondOpen, setSecond, toScreen, windowOf } from "../../shared/screens";
import { pagesCameHome, pagesSettled } from "../../modules/browser";
import { envLocked } from "../../modules/environments";
import { flash, flashMsg } from "../../shared/ui/ui";
import { WorkspaceBar } from "../WorkspaceBar";

/** In the app only: a plain browser's popup has no OS window that second.rs can place and close. */
export const secondSupported = "__TAURI_INTERNALS__" in window;

/** How long the new window's page may take to load. */
const LOAD_WAIT = 10_000;
/** How long closing waits for calls to its browser pages that are still on their way. */
const SETTLE_WAIT = 1_000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

let busy = false;
/** Ends what is drawn in the open one. */
let undraw: (() => void) | undefined;
/** What it draws. App hands it over once it is ready; until then the window doesn't open. */
let drawStage: (() => JSX.Element) | undefined;

export function toggleSecond() {
  if (secondOpen()) void closeSecond();
  else void openSecond();
}

/** The window and its root element, once its page has loaded. */
async function openWindow(): Promise<[Window, HTMLElement]> {
  // second.rs refuses while a browser page is being made, so ask again until it doesn't.
  for (const end = Date.now() + LOAD_WAIT; Date.now() < end; await sleep(50)) {
    // Unnamed: a name would find the window a reloaded page left behind, already on its way out.
    const w = window.open("/second.html", "_blank", "popup,width=1100,height=760");
    for (; w && !w.closed && Date.now() < end; await sleep(20)) {
      const root = w.document.readyState === "complete" && w.document.getElementById("second");
      if (root) return [w, root];
    }
  }
  throw new Error("its page didn't load");
}

/** Keep the window's styles and the look on <html> the same as the main window's, as they change. */
function dress(doc: Document): () => void {
  const copies = new Map<Element, Element>();
  const styles = () => {
    const from = [...document.head.querySelectorAll('style, link[rel="stylesheet"]')];
    for (const [el, copy] of copies) if (!from.includes(el)) (copy.remove(), copies.delete(el));
    let at: Element | null = null;
    for (const el of from) {
      let copy = copies.get(el);
      if (!copy) copies.set(el, (copy = doc.importNode(el, true)));
      else if (el.tagName === "STYLE" && copy.textContent !== el.textContent) copy.textContent = el.textContent;
      // In the same order, as the cascade depends on it; one already in place isn't loaded again.
      const next: ChildNode | null = at ? at.nextSibling : doc.head.firstChild;
      if (copy !== next) doc.head.insertBefore(copy, next);
      at = copy;
    }
  };
  const look = () => {
    const from = document.documentElement, to = doc.documentElement;
    for (const { name } of [...to.attributes]) if (!from.hasAttribute(name)) to.removeAttribute(name);
    for (const { name, value } of from.attributes) if (to.getAttribute(name) !== value) to.setAttribute(name, value);
  };
  styles();
  look();
  const a = new MutationObserver(styles), b = new MutationObserver(look);
  a.observe(document.head, { childList: true, subtree: true, characterData: true });
  b.observe(document.documentElement, { attributes: true });
  return () => (a.disconnect(), b.disconnect());
}

/** Stylesheets that are links load after they are added; drawn before, the canvas would measure an unstyled page. */
const styled = (doc: Document) =>
  Promise.race([
    Promise.all([...doc.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].filter((l) => !l.sheet).map((l) => new Promise((r) => { l.onload = l.onerror = r; }))),
    sleep(3000),
  ]);

/** A window that gets the focus, a key or a press is the one in use, before the press does anything. */
function watchUse(w: Window, s: Screen) {
  for (const type of ["pointerdown", "keydown"]) w.addEventListener(type, () => toScreen(s), { capture: true });
  // The OS window's own focus only: a terminal that a swap draws there takes its page's focus too.
  w.addEventListener("focus", (e) => e.target === w && toScreen(s));
}

export async function openSecond() {
  const draw = drawStage;
  if (!secondSupported || !draw || busy || secondOpen()) return;
  busy = true;
  try {
    const [w, root] = await openWindow();
    const doc = w.document;
    const undress = dress(doc);
    await styled(doc);
    delegateEvents([...DelegatedEvents], doc);
    watchUse(w, "second");
    const p = activeProject();
    if (p) keepSecondWs(p.id);
    setSecond(w);
    const dispose = render(() => <ScreenContext.Provider value="second">{draw()}</ScreenContext.Provider>, root);
    undraw = () => (dispose(), undress());
    setSecondWanted(true);
  } catch (e) {
    console.warn("the second window didn't open:", e);
    flash(`the second window didn't open: ${String(e).replace(/^Error: /, "")}`);
    void invoke("second_close").catch(() => {});
  } finally {
    busy = false;
  }
}

/** Close it. What it showed keeps running on its workspace. */
export async function closeSecond() {
  if (busy || !secondOpen()) return;
  busy = true;
  try {
    setSecondWanted(false);
    moveOverlays("main");
    // While its document is still there: this takes the terminals out of it.
    undraw?.();
    undraw = undefined;
    setSecond(undefined);
    await Promise.race([pagesSettled(), sleep(SETTLE_WAIT)]);
    pagesCameHome();
    await invoke("second_close");
  } catch (e) {
    console.warn("second_close failed:", e);
  } finally {
    busy = false;
  }
}

// ---- The menus and dialogs ----

let layer: HTMLElement | undefined;
/** The element in App that holds every menu, popover and dialog. */
export const setOverlayLayer = (el: HTMLElement) => (layer = el);

/** Draw the menus and dialogs in Screen `s` from now on. */
function moveOverlays(s: Screen) {
  const home = documentOf(s).querySelector(".app");
  if (layer && home && layer.parentElement !== home) home.appendChild(layer);
}

/** Start once the app is ready. `overlaid`: a menu or dialog is open, which keeps the layer where it is. */
export function startSecond(stage: () => JSX.Element, overlaid: () => boolean) {
  if (!secondSupported) return;
  drawStage = stage;
  onRaise((s) => void invoke("screen_focus", { screen: s }).catch((e) => console.warn("screen_focus failed:", e)));
  watchUse(window, "main");
  // The window can take the focus without its page doing so: a press on a browser page in it.
  void listen<Screen>("screen-focused", (e) => toScreen(e.payload));
  void listen("second-closing", () => void closeSecond());
  createRoot(() => {
    createEffect(() => { if (!overlaid()) moveOverlays(screen()); });
    // Another project, or the main window went to its workspace: settle on one, so it stays put.
    createEffect(on(() => { const p = secondOpen() && activeProject(); return p ? `${p.id}:${wsOf(p, "second")}` : ""; }, (k) => {
      const p = activeProject();
      if (k && p) keepSecondWs(p.id);
    }));
    createEffect(() => {
      const p = activeProject();
      if (secondOpen()) windowOf("second").document.title = p ? `${p.name} · workspace ${spaceLabel(p, wsOf(p, "second"))} · tri-code` : "tri-code";
    });
  });
  if (app.second) void openSecond();
}

/** The Second Window's toolbar. */
export function SecondBar() {
  return (
    <div class="top">
      <div class="top-l">
        <Show when={activeProject()} keyed>
          {(p) => (
            <>
              <span class="second-name" title={`${isRemote(p) ? `${p.host}:` : ""}${p.path}`}><i />{p.name}</span>
              <div class="sep" />
              <Show when={!envLocked(p.host)}><WorkspaceBar project={p} /></Show>
            </>
          )}
        </Show>
      </div>
      <Show when={screen() === "second"}><span class="flash">{flashMsg()}</span></Show>
    </div>
  );
}
