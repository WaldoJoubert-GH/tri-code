// The app's OS windows, called Screens here: the main one and the Second Window (app/second). Both
// are drawn by this one page, so state is shared, but each has a `document` and a `window` of its
// own. Code that listens for keys and presses anywhere, or asks what has focus, goes through here
// rather than the global `document`, which is only ever the main window's.

import { createContext, createSignal, useContext } from "solid-js";

export type Screen = "main" | "second";

const [current, setCurrent] = createSignal<Screen>("main");
const [secondWin, setSecondWin] = createSignal<Window | undefined>();

/** The Second Window is open. */
export const secondOpen = () => !!secondWin();
/** The Screen in use: the one focused last. Hotkeys, Commands and new windows act on its workspace. */
export const screen = (): Screen => (secondOpen() ? current() : "main");

/** The Screen a component is drawn on. */
export const ScreenContext = createContext<Screen>("main");
export const useScreen = () => useContext(ScreenContext);

let raise: (s: Screen) => void = () => {};
/** app/second hands over how an OS window is brought to the front, at load. */
export function onRaise(fn: (s: Screen) => void) {
  raise = fn;
}

/** Make `s` the Screen in use. `front` also brings its OS window forward, while the app has the focus. */
export function toScreen(s: Screen, front = false) {
  if (s === screen()) return;
  setCurrent(s);
  if (front && appFocused()) raise(s);
}

/** The window and document of a Screen, by default the one in use. */
export const windowOf = (s: Screen = screen()): Window => (s === "second" && secondWin()) || window;
export const documentOf = (s: Screen = screen()): Document => windowOf(s).document;
/** What has the keyboard in the Screen in use. */
export const activeElement = () => documentOf().activeElement;
/** One of the app's windows is focused (not a browser page in it: that is its own webview). */
export const appFocused = () => document.hasFocus() || !!secondWin()?.document.hasFocus();

/** The window an element is in. Frames and size observers have to come from it: the main window's
 *  stop while it is minimised, with the Second Window still on screen. */
export const viewOf = (el: Node): Window & typeof globalThis => (el.ownerDocument?.defaultView ?? window) as Window & typeof globalThis;

/** The other Screen under a pointer that is being dragged from `from`, if it is over one. A captured
 *  pointer keeps reporting to the window it started in, so this goes by where it is on the desktop. */
export function screenOfPointer(e: PointerEvent, from: Screen): { screen: Screen; document: Document } | undefined {
  if (!secondOpen()) return;
  const own = windowOf(from);
  if (e.clientX >= 0 && e.clientY >= 0 && e.clientX < own.innerWidth && e.clientY < own.innerHeight) return;
  const to: Screen = from === "main" ? "second" : "main";
  const w = windowOf(to);
  // Wayland tells no window where it is: both say 0,0, and there is no knowing what is under the pointer.
  if (w.screenX === own.screenX && w.screenY === own.screenY) return;
  const x = e.screenX - w.screenX, y = e.screenY - w.screenY;
  if (x >= 0 && y >= 0 && x < w.outerWidth && y < w.outerHeight) return { screen: to, document: w.document };
}

/** Where a dragged pointer is, in the document of the Screen it is over: `from`'s, or the other one's. */
export function pointerIn(e: PointerEvent, from: Screen): { screen: Screen; document: Document; x: number; y: number } {
  const over = screenOfPointer(e, from);
  if (!over) return { screen: from, document: documentOf(from), x: e.clientX, y: e.clientY };
  // The OS window's frame: the same at the sides and the bottom, the rest is above the page.
  const w = windowOf(over.screen), edge = (w.outerWidth - w.innerWidth) / 2;
  return { ...over, x: e.screenX - w.screenX - edge, y: e.screenY - w.screenY - (w.outerHeight - w.innerHeight - edge) };
}

/** `instanceof`, for elements of either document. */
export const isField = (el: Element | null | undefined): el is HTMLInputElement | HTMLTextAreaElement =>
  !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA");

type Listener = { on: "window" | "document"; type: string; fn: EventListener; opts?: AddEventListenerOptions | boolean };
const listeners = new Set<Listener>();
const targetOf = (w: Window, l: Listener): EventTarget => (l.on === "window" ? w : w.document);

function listen(l: Listener): () => void {
  listeners.add(l);
  targetOf(window, l).addEventListener(l.type, l.fn, l.opts);
  const w = secondWin();
  if (w) targetOf(w, l).addEventListener(l.type, l.fn, l.opts);
  return () => {
    listeners.delete(l);
    targetOf(window, l).removeEventListener(l.type, l.fn, l.opts);
    const w = secondWin();
    if (w) targetOf(w, l).removeEventListener(l.type, l.fn, l.opts);
  };
}

/** `window.addEventListener` on every Screen, the Second Window's too when it opens later. Returns how to stop. */
export const onWindows = <K extends keyof WindowEventMap>(type: K, fn: (e: WindowEventMap[K]) => void, opts?: AddEventListenerOptions | boolean) =>
  listen({ on: "window", type, fn: fn as EventListener, opts });
/** `document.addEventListener` on every Screen. Returns how to stop. */
export const onDocuments = <K extends keyof DocumentEventMap>(type: K, fn: (e: DocumentEventMap[K]) => void, opts?: AddEventListenerOptions | boolean) =>
  listen({ on: "document", type, fn: fn as EventListener, opts });

/** app/second: the Second Window's page is ready, or (undefined) about to go. */
export function setSecond(w: Window | undefined) {
  const was = secondWin();
  if (was) for (const l of listeners) targetOf(was, l).removeEventListener(l.type, l.fn, l.opts);
  if (w) for (const l of listeners) targetOf(w, l).addEventListener(l.type, l.fn, l.opts);
  if (!w) setCurrent("main");
  setSecondWin(w);
}
