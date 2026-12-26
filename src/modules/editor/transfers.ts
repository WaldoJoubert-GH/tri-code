// Downloads and uploads between this machine and an ssh Environment, from the file tree's right-click
// menu and files dropped on it. The system's own dialogs pick the files; what is running shows in the
// strip under the tree (TransferStrip.tsx). Each is one ssh call (src-tauri/src/transfer.rs). Chosen
// from design/remote-transfer-prototype.html (variant A).

import { Channel, invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { createSignal } from "solid-js";
import { createStore, produce } from "solid-js/store";
import { type Project, envName, projectById } from "../../shared/state/state";
import { hostAt } from "../../shared/links";
import { flash } from "../../shared/ui/ui";
import { fileMarks } from "../git";
import { type FsList, dirState, refreshDir } from "./files";
import { holdsIgnored, localJoin, numbered } from "./transfernames";

export type Transfer = {
  id: string;
  projectId: string;
  host: string;
  up: boolean;
  name: string;
  dir: boolean;
  /** Its path on the host, and on this machine. */
  path: string;
  local: string;
  /** Replace what is at the target, or merge into a folder there. */
  clobber: boolean;
  /** A folder's download brings what git ignores too. */
  everything: boolean;
  status: "wait" | "run" | "done" | "fail";
  done: number;
  total: number;
  error?: string;
  /** Links and names this machine can't hold, left out of a folder. */
  skipped?: number;
};

const [transfers, setTransfers] = createStore<Transfer[]>([]);
/** A project's transfers, newest first. */
export const transfersOf = (p: Project) => transfers.filter((t) => t.projectId === p.id);

/** At once, over all hosts: each is an ssh connection, and sshd turns away a burst of new ones. */
const MAX = 3;
/** What a cancelled one fails with (transfer.rs). */
const CANCELLED = "cancelled";
let ids = 0;

const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
const baseOf = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? path;
const joinRemote = (dir: string, name: string) => (dir.endsWith("/") ? dir + name : `${dir}/${name}`);

const patch = (id: string, p: Partial<Transfer>) => setTransfers((t) => t.id === id, p);
const drop = (id: string) => setTransfers((l) => l.filter((t) => t.id !== id));

function add(t: Pick<Transfer, "projectId" | "host" | "up" | "name" | "dir" | "path" | "local" | "clobber"> & { everything?: boolean; total?: number }) {
  setTransfers(produce((l) => void l.unshift({ everything: false, total: 0, ...t, id: `x${++ids}-${Date.now()}`, status: "wait", done: 0 })));
  pump();
}

/** Start waiting transfers, oldest first, while there is room. */
function pump() {
  let room = MAX - transfers.filter((t) => t.status === "run").length;
  for (const t of transfers.filter((t) => t.status === "wait").reverse()) {
    if (room-- <= 0) return;
    void run({ ...t });
  }
}

async function run(t: Transfer) {
  patch(t.id, { status: "run", done: 0, error: undefined });
  const onProgress = new Channel<{ done: number; total: number }>();
  onProgress.onmessage = (p) => patch(t.id, p);
  try {
    const { skipped } = t.up
      ? await invoke<{ skipped: number }>("transfer_upload", { id: t.id, host: t.host, from: t.local, path: t.path, clobber: t.clobber, onProgress })
      : await invoke<{ skipped: number }>("transfer_download", { id: t.id, host: t.host, path: t.path, dir: t.dir, to: t.local, clobber: t.clobber, everything: t.everything, onProgress });
    patch(t.id, { status: "done", skipped });
    const p = projectById(t.projectId);
    if (t.up && p) {
      refreshDir(p, parentOf(t.path));
      if (dirState(p, t.path)?.list) refreshDir(p, t.path);
    }
  } catch (e) {
    if (String(e) === CANCELLED) drop(t.id);
    else patch(t.id, { status: "fail", error: String(e) });
  }
  pump();
}

/** Stop a running transfer, or take one that isn't running off the list. */
export function dismissTransfer(t: Transfer) {
  if (t.status === "run") void invoke("transfer_cancel", { id: t.id });
  else drop(t.id);
}
export function retryTransfer(t: Transfer) {
  patch(t.id, { status: "wait", error: undefined });
  pump();
}
/** Take a project's finished and failed transfers off the list. */
export const clearTransfers = (p: Project) =>
  setTransfers((l) => l.filter((t) => t.projectId !== p.id || t.status === "run" || t.status === "wait"));

// ---- what is asked first (TransferAsk.tsx) -----------------------------------------------------

export type Choice = { id: string; label: string; primary?: true };
export type Question = { title: string; text: string; choices: Choice[]; /** Others like it: "Same for the other N". */ more?: number };
type Asked = Question & { answer: (id: string | null, all: boolean) => void };

const [asked, setAsked] = createSignal<Asked | null>(null);
export { asked };
export const transferAskOpen = () => asked() !== null;
export const closeTransferAsk = () => asked()?.answer(null, false);

/** One question at a time: a second drop waits for the first one's answers. */
let turn: Promise<unknown> = Promise.resolve();
function inTurn<T>(f: () => Promise<T>): Promise<T> {
  const next = turn.then(f, f);
  turn = next.catch(() => {});
  return next;
}
const choose = (q: Question) =>
  new Promise<{ id: string | null; all: boolean }>((res) => setAsked({ ...q, answer: (id, all) => (setAsked(null), res({ id, all })) }));

/** What to do about something of the same name at the target. A folder merges into a folder; a file and a folder can't replace each other. */
const clashQuestion = (name: string, dir: boolean, thereDir: boolean, where: string, more: number): Question => ({
  title: `${name} already exists`,
  text: dir && thereDir
    ? `There is a folder of that name in ${where}. Merging replaces files of the same name and keeps the rest.`
    : dir !== thereDir
      ? `There is a ${thereDir ? "folder" : "file"} of that name in ${where}.`
      : `There is a file of that name in ${where}. Replacing it can't be undone.`,
  choices: [
    { id: "skip", label: "Skip" },
    { id: "keep", label: "Keep both", ...(dir !== thereDir ? { primary: true as const } : {}) },
    ...(dir === thereDir ? [{ id: "replace", label: dir ? "Merge" : "Replace", primary: true as const }] : []),
  ],
  more,
});

// ---- starting them -----------------------------------------------------------------------------

type LocalItem = { path: string; name: string; dir: boolean; size: number };

/** Whether `path` is on an ssh Environment, so its row can be downloaded and uploaded to. */
export const canTransfer = (p: Project, path: string) => !["", "local"].includes(hostAt(p, path));

export async function download(p: Project, path: string, dir: boolean): Promise<void> {
  const host = hostAt(p, path), name = baseOf(path);
  const base = { projectId: p.id, host, up: false, dir, path };
  try {
    if (!dir) {
      // The system's dialog asks before replacing a file itself.
      const local = await save({ title: `Download ${name}`, defaultPath: name });
      if (local) add({ ...base, name: baseOf(local), local, clobber: true });
      return;
    }
    const into = await open({ directory: true, title: `Download ${name} into` });
    if (!into) return;
    await inTurn(async () => {
      let everything = false, as = name, clobber = false;
      if (holdsIgnored(fileMarks(p).ignored, path)) {
        const { id } = await choose({
          title: `${name} holds files git ignores`,
          text: "Dependencies and build output, usually. Leaving them out makes the download smaller.",
          choices: [{ id: "all", label: "Download everything" }, { id: "out", label: "Leave them out", primary: true }],
        });
        if (!id) return;
        everything = id === "all";
      }
      const { entries } = await invoke<FsList>("list_files", { host: "local", path: into });
      // Windows and macOS tell names apart without case.
      const there = entries.find((e) => e.name.toLowerCase() === name.toLowerCase());
      if (there) {
        const { id } = await choose(clashQuestion(name, true, there.dir, into, 0));
        if (!id || id === "skip") return;
        if (id === "keep") as = numbered(name, new Set(entries.map((e) => e.name)), true);
        else clobber = true;
      }
      add({ ...base, name: as, local: localJoin(into, as), clobber, everything });
    });
  } catch (e) {
    flash(`download failed: ${e}`);
  }
}

/** Pick files, or folders, on this machine and upload them into `dir`. */
export async function pickUpload(p: Project, dir: string, folders: boolean): Promise<void> {
  const title = `Upload to ${baseOf(dir)} on ${envName(hostAt(p, dir))}`;
  try {
    const got = await open({ multiple: true, directory: folders, title });
    if (got?.length) await uploadPaths(p, dir, got);
  } catch (e) {
    flash(`upload failed: ${e}`);
  }
}

/** Upload files and folders of this machine into `dir`, asking about names already there. */
export async function uploadPaths(p: Project, dir: string, paths: string[]): Promise<void> {
  const host = hostAt(p, dir);
  try {
    await inTurn(async () => {
      const [items, list] = await Promise.all([
        invoke<LocalItem[]>("transfer_items", { paths }),
        invoke<FsList>("list_files", { host, path: dir }),
      ]);
      if (!items.length) return flash("nothing there to upload");
      const there = new Map(list.entries.map((e) => [e.name, e.dir]));
      const taken = new Set(there.keys());
      const clashes = items.filter((i) => there.has(i.name)).length;
      let left = clashes, always: string | null = null;
      for (const i of items) {
        let name = i.name, clobber = false;
        if (there.has(i.name)) {
          left--;
          const q = clashQuestion(i.name, i.dir, there.get(i.name)!, dir, left);
          // "Same for the others" holds where it can: a file can't replace a folder.
          let id: string | null = always && q.choices.some((c) => c.id === always) ? always : null;
          if (!id) {
            const a = await choose(q);
            if (!a.id) return; // closed: what isn't settled yet isn't uploaded
            id = a.id;
            if (a.all) always = id;
          }
          if (id === "skip") continue;
          if (id === "keep") name = numbered(i.name, taken, i.dir);
          else clobber = true;
        }
        taken.add(name);
        add({ projectId: p.id, host, up: true, name, dir: i.dir, path: joinRemote(dir, name), local: i.path, clobber, total: i.size });
      }
    });
  } catch (e) {
    flash(`upload failed: ${e}`);
  }
}
