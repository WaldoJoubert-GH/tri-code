// Files dropped on a terminal window type their paths into it, as in other terminals: how an agent
// is handed a PDF or a screenshot. The page never learns where a dropped File lives, so WebView2 is
// asked (src-tauri/src/filedrop.rs), which answers with a `files-dropped` event. Windows only: the
// other webviews keep the native drop handler's own behaviour.

import { listen } from "@tauri-apps/api/event";
import { createEffect, createRoot } from "solid-js";
import { documentOf, onDocuments, secondOpen } from "../../shared/screens";
import { quotePath } from "./quotepath";
import { focusSession, sendText } from "./terms";

type WebView2 = { postMessageWithAdditionalObjects?: (msg: string, objs: FileList) => void };
const webviewOf = (w: Window | null | undefined): WebView2 | undefined => (w as { chrome?: { webview?: WebView2 } } | null | undefined)?.chrome?.webview;

/** Each page's hidden frame, which drops on it are posted from: a frame's messages reach filedrop.rs and never Tauri. */
const frames = new WeakMap<Document, HTMLIFrameElement>();
const frameView = (doc: Document) => webviewOf(frames.get(doc)?.contentWindow);
function addFrame(doc: Document) {
  if (frames.has(doc)) return;
  const frame = doc.createElement("iframe");
  frame.hidden = true;
  frame.setAttribute("aria-hidden", "true");
  doc.body.append(frame);
  frames.set(doc, frame);
}

/** The terminal window under a drag that carries files, or null. */
function termUnder(e: DragEvent): string | null {
  if (!e.dataTransfer?.types.includes("Files")) return null;
  const win = (e.target as Element | null)?.closest?.<HTMLElement>('.win[data-kind="term"]');
  return win?.dataset.tab ?? null;
}

export function startFileDrop(): void {
  if (!webviewOf(window)?.postMessageWithAdditionalObjects || !("__TAURI_INTERNALS__" in window)) return;
  addFrame(document);
  createRoot(() => createEffect(() => secondOpen() && addFrame(documentOf("second"))));
  // On document, so they run before App's guard on window, which then leaves them be.
  onDocuments("dragover", (e) => {
    if (!termUnder(e)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "copy";
  });
  onDocuments("drop", (e) => {
    const tab = termUnder(e);
    if (!tab) return;
    e.preventDefault();
    frameView((e.target as Node).ownerDocument!)?.postMessageWithAdditionalObjects?.(`tcdrop:${tab}`, e.dataTransfer!.files);
  });
  void listen<{ tag: string; paths: string[] }>("files-dropped", ({ payload }) => {
    if (sendText(payload.tag, payload.paths.map(quotePath).join(" ") + " ")) focusSession(payload.tag);
  });
}
