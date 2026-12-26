// Where files dropped on the page live on this machine. A page never learns that from a dropped
// File, so WebView2 is asked (src-tauri/src/filedrop.rs), which answers with a `files-dropped`
// event. Windows only: the other webviews keep the native drop handler's own behaviour.

import { listen } from "@tauri-apps/api/event";
import { createEffect, createRoot } from "solid-js";
import { documentOf, secondOpen } from "./screens";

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

/** Whether this webview can say where dropped files live. */
export const canReadDrops = () => !!webviewOf(window)?.postMessageWithAdditionalObjects && "__TAURI_INTERNALS__" in window;

/** Drops waiting for their paths, by the tag they were posted with. */
const waiting = new Map<string, (paths: string[]) => void>();
let drops = 0;

/** Called once at launch: the frames, and the answers. */
export function startDropReader(): void {
  if (!canReadDrops()) return;
  addFrame(document);
  createRoot(() => createEffect(() => secondOpen() && addFrame(documentOf("second"))));
  void listen<{ tag: string; paths: string[] }>("files-dropped", ({ payload }) => {
    waiting.get(payload.tag)?.(payload.paths);
    waiting.delete(payload.tag);
  });
}

/** Whether a drag carries files whose paths can be read. */
export const carriesFiles = (e: DragEvent) => canReadDrops() && !!e.dataTransfer?.types.includes("Files");

/** Give the paths of the files and folders dropped with `e` to `got`. Call it from the drop event itself. */
export function readDrop(e: DragEvent, got: (paths: string[]) => void): void {
  const tag = `drop-${++drops}`;
  waiting.set(tag, got);
  frameView((e.target as Node).ownerDocument!)?.postMessageWithAdditionalObjects?.(`tcdrop:${tag}`, e.dataTransfer!.files);
}
