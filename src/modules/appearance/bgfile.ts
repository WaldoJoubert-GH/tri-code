// Uploaded backgrounds: an image, a GIF or a video, loaded as blob: URLs, and when a moving one plays.
//
// Not data URLs: Chromium drops a `background` declaration whose data URL runs to megabytes, so photos never showed.
// A moving one also gets a still, one of its frames: shown while it is paused, on its tile, and under a
// Backdrop Effect, which redraws every pixel and is too slow to run on each frame.

import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { createEffect, createSignal, onCleanup } from "solid-js";
import { createStore, produce } from "solid-js/store";
import { onWindows } from "../../shared/screens";
import { type BgPlay, type Project, app, onProjectDropped, setAppearance } from "../../shared/state/state";
import { flash } from "../../shared/ui/ui";
import { animatedImage } from "./animated";

export type LoadedBg = { url: string; video: boolean; still?: string };

/** By project id. Images load at startup; a video only while its project shows. */
const [bgFiles, setBgFiles] = createStore<Record<string, LoadedBg>>({});
export { bgFiles };

/** A moving file has a still. */
export const moves = (f: LoadedBg | undefined) => !!f?.still;
/** What to show where nothing should move. */
export const stillUrl = (f: LoadedBg) => f.still ?? f.url;

const revoke = (f: LoadedBg | undefined) => {
  if (!f) return;
  URL.revokeObjectURL(f.url);
  if (f.still) URL.revokeObjectURL(f.still);
};

/** Bumped when a project's file changes, so a load that began before doesn't put the old one back. */
const version = new Map<string, number>();
const bump = (id: string) => version.set(id, (version.get(id) ?? 0) + 1);

function put(id: string, file: LoadedBg) {
  const old = bgFiles[id] && { ...bgFiles[id] };
  bump(id);
  setBgFiles(id, { still: undefined, ...file });
  revoke(old);
}

function forget(id: string) {
  const old = bgFiles[id] && { ...bgFiles[id] };
  bump(id);
  setBgFiles(produce((s) => { delete s[id]; }));
  revoke(old);
}

onProjectDropped((p) => {
  invoke("bg_delete", { projectId: p.id }).catch((e) => console.error("bg_delete failed:", e));
  forget(p.id);
});

/** The widest a still is kept. */
const STILL_MAX = 2560;

function toStill(from: CanvasImageSource, w: number, h: number): Promise<string> {
  const k = Math.min(1, STILL_MAX / Math.max(w, h)), canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * k));
  canvas.height = Math.max(1, Math.round(h * k));
  canvas.getContext("2d")!.drawImage(from, 0, 0, canvas.width, canvas.height);
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(URL.createObjectURL(b)) : rej(new Error("no picture"))), "image/webp", 0.9));
}

/** A frame of a video, a second in: many fade in from black. Rejects when the webview can't play it. */
async function videoStill(url: string): Promise<string> {
  const v = document.createElement("video");
  v.muted = true;
  v.preload = "auto";
  const wait = (type: string) =>
    new Promise<void>((res, rej) => {
      const timer = setTimeout(() => rej(new Error("it didn't load")), 15_000);
      v.addEventListener(type, () => (clearTimeout(timer), res()), { once: true });
      v.addEventListener("error", () => (clearTimeout(timer), rej(new Error("this system can't play it"))), { once: true });
    });
  try {
    const loaded = wait("loadeddata");
    v.src = url;
    await loaded;
    // An audio track alone, or a codec it has no picture for.
    if (!v.videoWidth) throw new Error("this system can't play it");
    const seeked = wait("seeked");
    v.currentTime = Number.isFinite(v.duration) ? Math.min(1, v.duration / 2) : 0;
    await seeked;
    return await toStill(v, v.videoWidth, v.videoHeight);
  } finally {
    v.removeAttribute("src");
    v.load();
  }
}

async function imageStill(url: string): Promise<string> {
  const im = new Image();
  im.src = url;
  await im.decode();
  return toStill(im, im.naturalWidth, im.naturalHeight);
}

async function prepare(blob: Blob): Promise<LoadedBg> {
  const url = URL.createObjectURL(blob), video = blob.type.startsWith("video/");
  try {
    if (video) return { url, video, still: await videoStill(url) };
    // An APNG's animation chunk can sit after a colour profile, so read well past the header.
    const moving = animatedImage(new Uint8Array(await blob.slice(0, 1 << 20).arrayBuffer()));
    return { url, video, still: moving ? await imageStill(url) : undefined };
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
}

/** Show the data URL stored on disk (a Backup's) as a project's background. */
export async function setBgImage(projectId: string, dataUrl: string) {
  put(projectId, await prepare(await (await fetch(dataUrl)).blob()));
}

const loading = new Set<string>();
/** Load a project's stored background, unless it is loaded. */
export async function loadBg(p: Project) {
  const { id } = p, mime = p.bgFile?.video;
  if (bgFiles[id] || loading.has(id)) return;
  loading.add(id);
  const at = version.get(id);
  try {
    let blob: Blob;
    if (mime) blob = new Blob([await invoke<ArrayBuffer>("bg_video", { projectId: id })], { type: mime });
    else {
      const dataUrl = await invoke<string | null>("bg_load", { projectId: id });
      if (!dataUrl) return;
      blob = await (await fetch(dataUrl)).blob();
    }
    const file = await prepare(blob);
    if (version.get(id) === at) put(id, file);
    else revoke(file);
  } catch (e) {
    console.error("loading the background failed:", e);
  } finally {
    loading.delete(id);
  }
}

/** Let go of other projects' videos: each can be hundreds of megabytes. */
export function dropOtherVideos(id: string) {
  for (const [other, f] of Object.entries(bgFiles)) if (other !== id && f.video) forget(other);
}

/**
 * Pick a file and make it the project's background: an image, a GIF, a video, or a Wallpaper Engine video
 * wallpaper by its project.json (bg.rs). One that won't play is refused before it replaces the one there.
 */
export async function uploadBg(p: Project) {
  const path = await open({
    title: "Background",
    multiple: false,
    directory: false,
    filters: [{ name: "Images, videos, Wallpaper Engine project.json", extensions: ["png", "apng", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "svg", "mp4", "m4v", "webm", "json"] }],
  });
  if (typeof path !== "string") return;
  try {
    const picked = await invoke<{ path: string; name: string; mime: string }>("bg_pick", { path });
    const bytes = await invoke<ArrayBuffer>("read_media", { host: "local", path: picked.path });
    const file = await prepare(new Blob([bytes], { type: picked.mime }));
    try {
      await invoke("bg_import", { projectId: p.id, path });
    } catch (e) {
      revoke(file);
      throw e;
    }
    put(p.id, file);
    setAppearance(p.id, { bg: "image", bgFile: { name: picked.name, ...(file.video ? { video: picked.mime } : {}) }, dim: p.dim || 30 });
  } catch (e) {
    flash(`couldn't use that background: ${e instanceof Error ? e.message : e}`);
  }
}

// ---- playing ----

const reducedQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
const [systemReduced, setSystemReduced] = createSignal(reducedQuery.matches);
reducedQuery.addEventListener("change", (e) => setSystemReduced(e.matches));

/** When a project's moving background plays: its own choice, else in front, or never with Motion reduced. */
export const playOf = (p: Project): BgPlay =>
  p.bgPlay ?? ((app.settings.motion ? app.settings.motion === "reduce" : systemReduced()) ? "still" : "front");

/** Whether to play now, while `watch()`. In front is asked of the OS each second: focus moving from a
 *  browser window to another app tells this page nothing. */
export function usePlaying(play: () => BgPlay | undefined): () => boolean {
  const [front, setFront] = createSignal(true);
  createEffect(() => {
    if (play() !== "front") return;
    let live = true;
    const ask = () => invoke<boolean>("app_front").then((f) => live && setFront(f), () => {});
    void ask();
    const timer = setInterval(ask, 1000), stop = onWindows("focus", () => void ask());
    onCleanup(() => ((live = false), clearInterval(timer), stop()));
  });
  return () => play() === "always" || (play() === "front" && front());
}
