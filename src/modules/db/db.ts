// The Database Window's store (ADR 0004). A project's Connections and Saved Queries live in its
// repo's `.dev/databases.json`, written only by tri-code; a URL Connection's password stays on the
// host (Rust's db/target.rs). Each window holds one Session, kept here rather than in the
// component, so a window on another workspace keeps its connection, page and Pending Edits.
// A query's full result is held by the Session (db/mod.rs); the window has the rows it has
// scrolled to, a page at a time.

import { invoke } from "@tauri-apps/api/core";
import { save as pickSavePath } from "@tauri-apps/plugin-dialog";
import { createStore, produce, unwrap } from "solid-js/store";
import { type Project, type Tab, addTab, focusTab, newId, repoOf } from "../../shared/state/state";
import {
  type Cell, type Change, type ColType, type DbKind, type FilterOp, type Part, type Pending, type Step, type Target, addFilter, emptyPending, isOpaque, pendingCount, refFilter, rowKey, rowProblems, steps,
} from "./dbsql";
import { flash } from "../../shared/ui/ui";
import { hostAt, linkAt } from "../../shared/links";

/** `sheet` is a CSV or workbook loaded into memory: never saved, made up from the window's id. */
export type DbTarget = { env: string } | { url: string } | { file: string } | { sheet: string };

/** A saved Connection. */
export type DbConn = {
  id: string;
  name: string;
  kind: DbKind;
  target: DbTarget;
  /** An ssh project: reach the database through the host (a tunnel) or from this machine. */
  via?: "direct" | "host";
  readOnly?: boolean;
  tag?: "prod";
};

/** A query kept by name for one Connection. */
export type SavedQuery = { id: string; conn: string; name: string; text: string };

export type Column = { name: string; type: string };
/** `rows`: those loaded so far, of `total` held by the Session. `more`: the statement had more
 *  rows than the Session holds (db/mod.rs HOLD), left behind. */
export type ResultSet = { columns: Column[]; rows: Cell[][]; more: boolean; total: number; affected?: number; ms: number };
export type ObjKind = "table" | "view" | "system" | "collection";
export type Obj = { name: string; kind: ObjKind; count: number | null };
export type Group = { name: string; objects: Obj[] };
export type ColInfo = { name: string; type: string; nullable: boolean; pk: boolean; default: string | null };
export type Named = { name: string; def: string };
/** `applyNote`: said before Apply, e.g. that a MyISAM table can't roll back. */
export type Structure = { columns: ColInfo[]; key: string[]; indexes: Named[]; fks: Fk[]; refs: Ref[]; ddl: string; applyNote?: string };
/** A foreign key: `cols` here hold `to` of `group.table`. */
export type Fk = Named & { cols: string[]; group: string; table: string; to: string[] };
/** One pointing here: `cols` of `group.table` hold `to` of this table. `onDelete` as SQL says it. */
export type Ref = { group: string; table: string; cols: string[]; to: string[]; onDelete: string };
export type Page = { columns: Column[]; rows: Cell[][]; more: boolean; total: number | null };
export type Sel = { group: string; name: string; kind: ObjKind };
/** Rows of another table that point at rows staged for deletion. */
export type Pointing = { id: string; ref: Ref; count: number; more: boolean };
/** A dialog over the window (TableDialogs.tsx). */
export type Dialog =
  | { t: "filter"; col?: string }
  | { t: "cell"; at: At; col: string }
  | { t: "bulk"; ats: At[] }
  | { t: "import" }
  | { t: "newTable"; group: string }
  | { t: "column"; table: Sel; col?: string }
  | { t: "dropColumn"; table: Sel; col: string }
  | { t: "index"; table: Sel }
  | { t: "dropIndex"; table: Sel; name: string }
  | { t: "rename" | "copy" | "empty" | "drop" | "addKey"; table: Sel };
export type View = "data" | "query" | "structure";

/** One window's state. */
export type Win = {
  status: "opening" | "open" | "error";
  error?: string;
  session?: number;
  version?: string;
  tunnel?: number | null;
  groups: Group[];
  shut: string[];
  obj?: Sel;
  view: View;
  /** What the Data view shows: the picked table's rows, or the last Query Result. Run turns it
   *  to `query`; picking a table in the tree turns it back. */
  source: "table" | "query";
  structs: Record<string, Structure>;
  page?: Page;
  offset: number;
  sort?: { col: string; desc: boolean };
  filter: string;
  loading: boolean;
  pageError?: string;
  /** The selected cell: a row of the shown list (new rows first) and a column index. */
  sel: { r: number; c: number };
  /** The ticked rows, by their key in the grid (`+0` is a new row). Empty: actions take the cursor's row. */
  picked: string[];
  /** Columns left out of the grid, by `group.name`. */
  hidden: Record<string, string[]>;
  /** Pending Edits by `group.name`. */
  pending: Record<string, Pending>;
  /** What points at the rows staged for deletion, looked up after each change. */
  pointing: Pointing[];
  /** Pending Edits are being written. */
  applying?: boolean;
  /** The Pending Edit the database refused, by `stepId`. */
  refused?: string;
  dialog?: Dialog;
  /** Edits were allowed in this window on a read-only Connection. */
  unlocked?: boolean;
  query: string;
  /** The Saved Query the editor holds, if any. */
  savedId?: string;
  /** The editor's text when it was last opened or saved: it has edits while `query` differs. */
  clean?: string;
  /** Bumped when the editor's text is replaced from outside (a Saved Query opened). */
  queryRev: number;
  /** The Session's name for `results`, which their next pages are asked by. */
  run?: number;
  results?: ResultSet[];
  resTab: number;
  running: boolean;
  /** A page of a result is on its way. */
  paging: boolean;
  runError?: string;
  /** A nested value opened in the side panel. */
  doc?: { col: string; v: Cell };
  /** The statements under review, with the text shown, and what to say before they run. */
  review?: { steps: Step[]; text: string[]; note?: string };
  applyError?: string;
};

export const objKey = (s: { group: string; name: string }) => `${s.group}.${s.name}`;

// ── Connections ─────────────────────────────────────────────────────

const [conns, setConns] = createStore<Record<string, DbConn[] | undefined>>({});
const [queries, setQueries] = createStore<Record<string, SavedQuery[] | undefined>>({});

const fileOf = (p: Project) => `${repoOf(p).path.replace(/[\\/]+$/, "")}/.dev/databases.json`;
/** Where `.env` and relative SQLite paths are read from, and what a password is filed under. */
export const rootOf = (p: Project) => repoOf(p).path;

export const connsOf = (p: Project) => conns[repoOf(p).id];
export const connOf = (p: Project, id: string | undefined) =>
  !id ? undefined : id.startsWith(SHEET) ? sheetConn(p, id.slice(SHEET.length)) : connsOf(p)?.find((c) => c.id === id);

// ── spreadsheet files ───────────────────────────────────────────────
// A CSV or workbook opened from the editor ("Open in Database") is a window whose `db` is
// `sheet:<path>`. Rust loads the file into an in-memory SQLite (db/sheet.rs), so the window
// treats it as SQLite: a CSV's Apply writes the file back, a workbook is read-only. The file is read
// and written on its own host: a Linked Folder on this machine is local in an ssh project (links.ts).

const SHEET = "sheet:";
export const isSheet = (c: DbConn | undefined) => !!c && "sheet" in c.target;
export const sheetPathOf = (c: DbConn) => ("sheet" in c.target ? c.target.sheet : "");
export const isBookConn = (c: DbConn) => isSheet(c) && !/\.(csv|tsv|tab|psv)$/i.test(sheetPathOf(c));

function sheetConn(p: Project, path: string): DbConn {
  const conn: DbConn = { id: SHEET + path, name: path.split(/[\\/]/).pop() ?? path, kind: "sqlite", target: { sheet: path } };
  if (!/\.(csv|tsv|tab|psv)$/i.test(path) || linkAt(p, path)?.readOnly) conn.readOnly = true;
  return conn;
}

/** Focus the Database Window on a spreadsheet file, or open one after `after` (the editor). */
export function openSheetDb(p: Project, path: string, after?: string): string {
  const id = SHEET + path;
  const existing = p.tabs.find((t) => t.kind === "db" && t.db === id);
  const tabId = existing?.id ?? addTab(p.id, "db", { db: id, after });
  focusTab(p.id, tabId);
  return tabId;
}

type DbFile = { connections: DbConn[]; queries: SavedQuery[] };

/** Read `.dev/databases.json` again: what another window wrote is kept when this one writes. */
async function readFile(p: Project): Promise<DbFile> {
  const raw = await invoke<string | null>("dev_read", { host: p.host, path: fileOf(p) }).catch(() => null);
  let file: DbFile = { connections: [], queries: [] };
  try {
    const j = raw ? JSON.parse(raw) : {};
    file = { connections: j.connections ?? [], queries: j.queries ?? [] };
  } catch {
    flash(".dev/databases.json isn't valid JSON");
  }
  setConns(repoOf(p).id, file.connections);
  setQueries(repoOf(p).id, file.queries);
  return file;
}

async function writeFile(p: Project, file: DbFile) {
  const out: Partial<DbFile> = { connections: file.connections };
  if (file.queries.length) out.queries = file.queries;
  await invoke("dev_write", { host: p.host, path: fileOf(p), contents: JSON.stringify(out, null, 2) + "\n" });
  setConns(repoOf(p).id, file.connections);
  setQueries(repoOf(p).id, file.queries);
}

export async function loadConns(p: Project): Promise<DbConn[]> {
  return (await readFile(p)).connections;
}

/** Save a Connection. `secret` keeps (a string) or forgets (null) its password; undefined leaves it. */
export async function saveConn(p: Project, c: DbConn, secret?: string | null) {
  const file = await readFile(p);
  const i = file.connections.findIndex((x) => x.id === c.id);
  if (i >= 0) file.connections[i] = c;
  else file.connections.push(c);
  if (secret !== undefined) await invoke("db_secret_set", { host: p.host, root: rootOf(p), id: c.id, secret });
  await writeFile(p, file);
}

/** Remove a Connection, with its Saved Queries. */
export async function removeConn(p: Project, id: string) {
  const file = await readFile(p);
  await invoke("db_secret_set", { host: p.host, root: rootOf(p), id, secret: null }).catch(() => {});
  await writeFile(p, { connections: file.connections.filter((c) => c.id !== id), queries: file.queries.filter((q) => q.conn !== id) });
}

// ── Saved Queries ───────────────────────────────────────────────────

/** A Connection's Saved Queries, by name. */
export const savedOf = (p: Project, conn: string | undefined): SavedQuery[] =>
  (queries[repoOf(p).id] ?? []).filter((q) => q.conn === conn).sort((a, b) => a.name.localeCompare(b.name));
export const savedById = (p: Project, id: string | undefined) => (id ? queries[repoOf(p).id]?.find((q) => q.id === id) : undefined);

/** The editor has text not saved since it was opened. */
export const queryDirty = (w: Win | undefined) => !!w && w.clean !== undefined && w.query !== w.clean;

/** Save the editor's text: over the Saved Query it holds, or, given a name, as a new one. */
export async function saveQuery(p: Project, tabId: string, conn: string, name?: string) {
  const w = wins[tabId];
  if (!w) return;
  const file = await readFile(p);
  const i = name === undefined ? file.queries.findIndex((q) => q.id === w.savedId) : -1;
  let id: string;
  if (i >= 0) {
    file.queries[i] = { ...file.queries[i], text: w.query };
    id = file.queries[i].id;
  } else {
    if (!name?.trim()) return;
    id = newId();
    file.queries.push({ id, conn, name: name.trim(), text: w.query });
  }
  await writeFile(p, file);
  const text = w.query;
  up(tabId, (x) => { x.savedId = id; x.clean = text; });
  flash(`saved ${file.queries.find((q) => q.id === id)?.name}`);
}

export async function renameQuery(p: Project, id: string, name: string) {
  if (!name.trim()) return;
  const file = await readFile(p);
  const q = file.queries.find((x) => x.id === id);
  if (!q) return;
  q.name = name.trim();
  await writeFile(p, file);
}

export async function removeQuery(p: Project, id: string) {
  const file = await readFile(p);
  await writeFile(p, { ...file, queries: file.queries.filter((q) => q.id !== id) });
  setWins(produce((all) => { for (const w of Object.values(all)) if (w.savedId === id) w.savedId = undefined; }));
}

/** Put text in the Query view's editor: a Saved Query (`savedId`) or a new, unsaved one. */
export function openQueryText(tabId: string, text: string, savedId?: string) {
  up(tabId, (x) => Object.assign(x, { query: text, clean: text, savedId, queryRev: x.queryRev + 1, view: "query" }));
}

/** The Query view's first text, which counts as nothing to save. */
export const setStarter = (tabId: string, text: string) => up(tabId, (x) => { x.query = text; x.clean = text; });

export type EnvVar = { key: string; kind: DbKind };
export const envVars = (p: Project) => invoke<EnvVar[]>("db_env_vars", { host: p.host, root: rootOf(p) });

// ── MySQL or MariaDB ────────────────────────────────────────────────
// Both are the `mysql` kind; the server's version says which. It's remembered by Connection id
// once a window or Test has connected, so the start page's chip can say MARIADB too.

const [servers, setServers] = createStore<Record<string, string>>({});
const noteServer = (c: DbConn, version: string) => { if (c.kind === "mysql") setServers(c.id, version); };
export const isMaria = (c: DbConn) => c.kind === "mysql" && /^MariaDB\b/.test(servers[c.id] ?? "");

/** Open and close a Connection, for the form's Test button. */
export async function testConn(p: Project, c: DbConn, secret?: string): Promise<string> {
  if (secret) await invoke("db_secret_set", { host: p.host, root: rootOf(p), id: c.id, secret });
  const o = await invoke<{ session: number; version: string; tunnel: number | null }>("db_open", { host: p.host, root: rootOf(p), conn: c });
  noteServer(c, o.version);
  await invoke("db_close", { session: o.session });
  return o.tunnel ? `${o.version} · tunnel 127.0.0.1:${o.tunnel}` : o.version;
}

// ── windows ─────────────────────────────────────────────────────────

export const [wins, setWins] = createStore<Record<string, Win>>({});

const blank = (): Win => ({
  status: "opening", groups: [], shut: [], view: "data", source: "table", structs: {}, offset: 0, filter: "", loading: false,
  sel: { r: 0, c: 0 }, picked: [], hidden: {}, pointing: [], pending: {}, query: "", queryRev: 0, resTab: 0, running: false, paging: false,
});

const up = (tabId: string, fn: (w: Win) => void) => setWins(produce((all) => { if (all[tabId]) fn(all[tabId]); }));
const errText = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : JSON.stringify(e));

/** Open the window's Connection, unless it is open or opening. */
export async function openSession(p: Project, tab: Tab, force = false, unlocked = false) {
  const w = wins[tab.id];
  if (w && !force && w.status !== "error") return;
  const saved = connOf(p, tab.db);
  if (!saved) return;
  const c = unlocked ? { ...saved, readOnly: false } : saved;
  if (w?.session) await invoke("db_close", { session: w.session }).catch(() => {});
  setWins(tab.id, { ...blank(), query: w?.query ?? "", savedId: w?.savedId, clean: w?.clean, queryRev: w?.queryRev ?? 0, pending: w?.pending ?? {}, hidden: w?.hidden ?? {}, view: w?.view ?? "data", obj: w?.obj, unlocked });
  try {
    // A spreadsheet is read (and a CSV written back) where the file is, not always on the project's host.
    const host = isSheet(c) ? hostAt(p, sheetPathOf(c)) : p.host;
    const o = await invoke<{ session: number; version: string; tunnel: number | null }>("db_open", { host, root: rootOf(p), conn: c });
    noteServer(c, o.version);
    kindOf.set(tab.id, c.kind);
    up(tab.id,(x) => Object.assign(x, { status: "open", session: o.session, version: o.version, tunnel: o.tunnel }));
    await loadSchema(tab.id);
  } catch (e) {
    up(tab.id, (x) => Object.assign(x, { status: "error", error: errText(e) }));
  }
}

/** Close the window's Session (and its tunnel). */
export function closeSession(tabId: string) {
  const s = wins[tabId]?.session;
  if (s) invoke("db_close", { session: s }).catch(() => {});
  for (const m of [undoLog, redoLog, kindOf, pointingReq]) m.delete(tabId);
  clearTimeout(pointingTimer.get(tabId));
  setWins(produce((all) => { delete all[tabId]; }));
}

export async function loadSchema(tabId: string) {
  const w = wins[tabId];
  if (!w?.session) return;
  try {
    const groups = await invoke<Group[]>("db_schema", { session: w.session });
    up(tabId, (x) => { x.groups = groups; });
    const still = w.obj && groups.some((g) => g.name === w.obj!.group && g.objects.some((o) => o.name === w.obj!.name));
    // Pending Edits need their tables' keys to be shown and written.
    for (const g of groups) for (const o of g.objects) if (w.pending[objKey({ group: g.name, name: o.name })]) await ensureStruct(tabId, { group: g.name, name: o.name, kind: o.kind });
    if (still) {
      await ensureStruct(tabId, w.obj!);
      await loadPage(tabId);
      checkPointing(tabId);
    }
    else {
      const first = groups.flatMap((g) => g.objects.filter((o) => o.kind !== "system").map((o) => ({ group: g.name, name: o.name, kind: o.kind })))[0];
      if (first) await openObj(tabId, first);
    }
  } catch (e) {
    up(tabId, (x) => { x.pageError = errText(e); });
  }
}

export async function openObj(tabId: string, sel: Sel, filter = "") {
  up(tabId, (x) => Object.assign(x, { obj: sel, source: "table", sort: undefined, filter, offset: 0, sel: { r: 0, c: 0 }, picked: [], doc: undefined, page: undefined, pageError: undefined }));
  await ensureStruct(tabId, sel);
  await loadPage(tabId);
}

export async function ensureStruct(tabId: string, sel: Sel, force = false): Promise<Structure | undefined> {
  const w = wins[tabId];
  if (!w?.session) return;
  if (w.structs[objKey(sel)] && !force) return w.structs[objKey(sel)];
  try {
    const s = await invoke<Structure>("db_structure", { session: w.session, group: sel.group, name: sel.name, kind: sel.kind });
    up(tabId, (x) => { x.structs[objKey(sel)] = s; });
    return s;
  } catch (e) {
    up(tabId, (x) => { x.pageError = errText(e); });
  }
}

export const structOf = (w: Win | undefined) => (w?.obj ? w.structs[objKey(w.obj)] : undefined);
export const pendingOf = (w: Win | undefined) => (w?.obj ? w.pending[objKey(w.obj)] : undefined);

/** The latest page request by window: an older reply arriving later is dropped. */
const pageReq = new Map<string, number>();

export async function loadPage(tabId: string) {
  const w = wins[tabId];
  if (!w?.session || !w.obj) return;
  const obj = w.obj;
  const n = (pageReq.get(tabId) ?? 0) + 1;
  pageReq.set(tabId, n);
  up(tabId, (x) => { x.loading = true; });
  try {
    const page = await invoke<Page>("db_rows", {
      session: w.session,
      req: { group: obj.group, name: obj.name, offset: w.offset, filter: w.filter, sort: w.sort?.col ?? null, desc: !!w.sort?.desc, key: structOf(w)?.key ?? [] },
    });
    if (pageReq.get(tabId) !== n) return;
    up(tabId, (x) => {
      if (x.obj && objKey(x.obj) !== objKey(obj)) return;
      Object.assign(x, { page, loading: false, pageError: undefined });
      x.sel.r = Math.min(x.sel.r, Math.max(0, page.rows.length + (x.pending[objKey(obj)]?.added.length ?? 0) - 1));
    });
  } catch (e) {
    if (pageReq.get(tabId) !== n) return;
    up(tabId, (x) => Object.assign(x, { loading: false, pageError: errText(e) }));
  }
}

export function setFilter(tabId: string, filter: string) {
  up(tabId, (x) => Object.assign(x, { filter, offset: 0, picked: [] }));
  return loadPage(tabId);
}

/** Click a header: ascending, descending, then back to the key order. */
export function toggleSort(tabId: string, col: string) {
  up(tabId, (x) => {
    x.sort = x.sort?.col !== col ? { col, desc: false } : !x.sort.desc ? { col, desc: true } : undefined;
    x.offset = 0;
    x.picked = [];
  });
  return loadPage(tabId);
}

export function turnPage(tabId: string, dir: 1 | -1) {
  const w = wins[tabId];
  if (!w) return;
  const offset = Math.max(0, w.offset + dir * 500);
  if (offset === w.offset || (dir > 0 && !w.page?.more)) return;
  up(tabId, (x) => { x.offset = offset; x.sel.r = 0; x.picked = []; });
  return loadPage(tabId);
}

export const setView = (tabId: string, view: View) => up(tabId, (x) => { x.view = view; });
/** Show the picked table's rows in the Data view again, in place of the Query Result. */
export const showTable = (tabId: string) => up(tabId, (x) => { x.source = "table"; x.view = "data"; });
/** Show the Query Result in the Data view. */
export const showResult = (tabId: string) => up(tabId, (x) => { x.source = "query"; x.view = "data"; });
export const setSelCell = (tabId: string, r: number, c: number) => up(tabId, (x) => { x.sel = { r, c }; });
export const setDoc = (tabId: string, doc: Win["doc"]) => up(tabId, (x) => { x.doc = doc; });
export const setQuery = (tabId: string, q: string) => up(tabId, (x) => { x.query = q; });
export const setResTab = (tabId: string, i: number) => up(tabId, (x) => { x.resTab = i; });
export const toggleGroup = (tabId: string, g: string) => up(tabId, (x) => { x.shut = x.shut.includes(g) ? x.shut.filter((s) => s !== g) : [...x.shut, g]; });

// ── Pending Edits ───────────────────────────────────────────────────
// Staged by table and written together: the Changes tray lists every table's, and Apply runs them
// all in one transaction (dbsql.ts `steps` puts them in an order foreign keys accept).

/** A row of the grid: loaded (its index in the page) or new (its index in `added`). */
export type At = { page: number } | { added: number };

/** Undo and redo steps, by window: every table's Pending Edits before each change. */
const undoLog = new Map<string, Record<string, Pending>[]>();
const redoLog = new Map<string, Record<string, Pending>[]>();
// A store proxy can't be cloned: copy the plain object under it.
const snapshot = (w: Win): Record<string, Pending> => structuredClone(unwrap(w.pending));

/** One undoable change to any table's Pending Edits. */
function changeAll(tabId: string, fn: (of: (key: string) => Pending) => void) {
  const w = wins[tabId];
  if (!w || w.applying) return;
  undoLog.set(tabId, [...(undoLog.get(tabId) ?? []), snapshot(w)].slice(-100));
  redoLog.delete(tabId);
  up(tabId, (x) => {
    fn((key) => (x.pending[key] ??= emptyPending()));
    for (const k of Object.keys(x.pending)) if (!pendingCount(x.pending[k])) delete x.pending[k];
    x.applyError = undefined;
    x.refused = undefined;
  });
  checkPointing(tabId);
}

/** A change to the shown table's. */
function change(tabId: string, fn: (p: Pending) => void) {
  const obj = wins[tabId]?.obj;
  if (obj) changeAll(tabId, (of) => fn(of(objKey(obj))));
}

/** A row of the page as column → value. */
export const rowObj = (cols: Column[], row: Cell[]) => Object.fromEntries(cols.map((c, i) => [c.name, row[i] ?? null]));

const loadedRow = (w: Win, page: number) => rowObj(w.page!.columns, w.page!.rows[page]);

/** The row as the grid shows it, its Pending Edits laid over. */
export function rowAt(w: Win, at: At): Record<string, Cell> {
  if ("added" in at) return { ...pendingOf(w)?.added[at.added] };
  const row = loadedRow(w, at.page);
  return { ...row, ...pendingOf(w)?.edits[rowKey(structOf(w)?.key ?? [], row)]?.set };
}

/** Set cells, in one undo step. */
export function setCells(tabId: string, cells: { at: At; col: string; value: Cell }[]) {
  const w = wins[tabId];
  const key = structOf(w)?.key ?? [];
  if (!w?.page) return;
  change(tabId, (p) => {
    for (const { at, col, value } of cells) {
      if ("added" in at) {
        p.added[at.added][col] = value;
        continue;
      }
      const row = loadedRow(w, at.page);
      const k = rowKey(key, row);
      const e = (p.edits[k] ??= { row, set: {} });
      if (JSON.stringify(value) === JSON.stringify(row[col] ?? null)) delete e.set[col];
      else e.set[col] = value;
      if (!Object.keys(e.set).length) delete p.edits[k];
    }
  });
}
export const setCell = (tabId: string, at: At, col: string, value: Cell) => setCells(tabId, [{ at, col, value }]);

/** Stage new rows, on top of the grid. */
export function addRows(tabId: string, rows: Record<string, Cell>[]) {
  change(tabId, (p) => { p.added.unshift(...rows); });
  up(tabId, (x) => { x.sel.r = 0; x.picked = []; });
}
export const addRow = (tabId: string) => addRows(tabId, [{}]);

/** Stage copies of rows. The key is left to the database, and so is a value too long or binary
 *  to have been loaded: those columns are returned. */
export function duplicateRows(tabId: string, ats: At[]): string[] {
  const w = wins[tabId];
  if (!w?.page) return [];
  const key = structOf(w)?.key ?? [];
  const lost = new Set<string>();
  const rows = ats.map((at) => {
    const row: Record<string, Cell> = structuredClone(unwrap(rowAt(w, at)));
    for (const c of Object.keys(row)) {
      if (isOpaque(row[c])) lost.add(c);
      if (isOpaque(row[c]) || key.includes(c) || isMadeCol(w, c)) delete row[c];
    }
    return row;
  });
  addRows(tabId, rows);
  return [...lost];
}
const isMadeCol = (w: Win, col: string) => /^(generated |(stored|virtual) generated$)/i.test(structOf(w)?.columns.find((c) => c.name === col)?.default ?? "");

/** Stage rows for deletion, or keep them again when all of them are staged. New rows are dropped. */
export function toggleDelete(tabId: string, ats: At[]) {
  const w = wins[tabId];
  const key = structOf(w)?.key ?? [];
  if (!w?.page || !ats.length) return;
  const loaded = ats.flatMap((at) => ("page" in at ? [loadedRow(w, at.page)] : [])).map((row) => ({ row, k: rowKey(key, row) }));
  const fresh = new Set(ats.flatMap((at) => ("added" in at ? [at.added] : [])));
  const gone = pendingOf(w)?.deleted ?? {};
  const keep = !fresh.size && loaded.every(({ k }) => gone[k]);
  change(tabId, (p) => {
    p.added = p.added.filter((_, i) => !fresh.has(i));
    for (const { row, k } of loaded) {
      if (keep) delete p.deleted[k];
      else p.deleted[k] = row;
    }
  });
  up(tabId, (x) => { x.picked = []; });
}

/** Take one Pending Edit back. */
export function dropChange(tabId: string, id: string, what: Change, at: string) {
  changeAll(tabId, (of) => {
    const p = of(id);
    if (what === "add") p.added.splice(Number(at), 1);
    else if (what === "edit") delete p.edits[at];
    else delete p.deleted[at];
  });
  up(tabId, (x) => { x.picked = []; });
}

/** Take back everything staged on these rows. */
export function dropRows(tabId: string, ats: At[]) {
  const w = wins[tabId];
  if (!w?.page) return;
  const key = structOf(w)?.key ?? [];
  const fresh = new Set(ats.flatMap((at) => ("added" in at ? [at.added] : [])));
  const keys = ats.flatMap((at) => ("page" in at ? [rowKey(key, loadedRow(w, at.page))] : []));
  change(tabId, (p) => {
    p.added = p.added.filter((_, i) => !fresh.has(i));
    for (const k of keys) {
      delete p.edits[k];
      delete p.deleted[k];
    }
  });
  up(tabId, (x) => { x.picked = []; });
}

function step(tabId: string, from: typeof undoLog, to: typeof undoLog, none: string) {
  const w = wins[tabId];
  if (!w || w.applying) return;
  const before = from.get(tabId)?.pop();
  if (!before) return void flash(none);
  to.set(tabId, [...(to.get(tabId) ?? []), snapshot(w)]);
  up(tabId, (x) => { x.pending = before; x.applyError = undefined; x.refused = undefined; x.picked = []; });
  checkPointing(tabId);
}
export const undo = (tabId: string) => step(tabId, undoLog, redoLog, "nothing to undo");
export const redo = (tabId: string) => step(tabId, redoLog, undoLog, "nothing to redo");

/** Pending Edits of every table. */
export const pendingTotal = (w: Win | undefined) => Object.values(w?.pending ?? {}).reduce((n, p) => n + pendingCount(p), 0);

export function discard(tabId: string) {
  const w = wins[tabId];
  if (!pendingTotal(w)) return;
  changeAll(tabId, (of) => { for (const k of Object.keys(w.pending)) Object.assign(of(k), emptyPending()); });
  up(tabId, (x) => { x.picked = []; });
  flash("Pending Edits discarded · Undo brings them back");
}

/** The table a `group.name` id means. */
export function selOf(w: Win | undefined, id: string): Sel | undefined {
  for (const g of w?.groups ?? []) for (const o of g.objects) if (objKey({ group: g.name, name: o.name }) === id) return { group: g.name, name: o.name, kind: o.kind };
}

/** Every table's Pending Edits as statements, in the order they run. */
export function stepsOf(kind: DbKind, w: Win | undefined): Step[] {
  const parts: Part[] = Object.keys(w?.pending ?? {}).flatMap((id) => {
    const s = w!.structs[id];
    const sel = selOf(w, id);
    if (!s || !sel) return [];
    const target: Target = { kind, group: sel.group, name: sel.name };
    return [{ id, target, key: s.key, types: Object.fromEntries(s.columns.map((c) => [c.name, c.type])), pending: w!.pending[id], parents: s.fks.map((f) => objKey({ group: f.group, name: f.table })) }];
  });
  return steps(parts);
}
export const stepId = (s: { id: string; change: Change; at: string }) => `${s.id} ${s.change} ${s.at}`;

/** What the database will likely refuse: rows by table, and rows still pointing at deleted ones. */
export type Problem = { id: string; change: Change; at: string; msg: string };
export const problemsOf = (kind: DbKind, w: Win | undefined): Problem[] =>
  Object.keys(w?.pending ?? {}).flatMap((id) => rowProblems(kind, w!.structs[id]?.columns ?? [], w!.pending[id]).map((x) => ({ ...x, id })));

/** The database deletes or clears these rows by itself. */
export const settles = (r: Ref) => /^(CASCADE|SET NULL|SET DEFAULT)$/i.test(r.onDelete);

// ── rows pointing at deleted ones ───────────────────────────────────

const kindOf = new Map<string, DbKind>();
const pointingTimer = new Map<string, ReturnType<typeof setTimeout>>();
const pointingReq = new Map<string, number>();

/** Look up, shortly after the last change, what points at the rows staged for deletion. */
function checkPointing(tabId: string) {
  clearTimeout(pointingTimer.get(tabId));
  const n = (pointingReq.get(tabId) ?? 0) + 1;
  pointingReq.set(tabId, n);
  pointingTimer.set(tabId, setTimeout(async () => {
    const found: Pointing[] = [];
    try {
      for (const [id, p] of Object.entries(wins[tabId]?.pending ?? {})) {
        for (const ref of wins[tabId]?.structs[id]?.refs ?? []) {
          const hit = await pointingRows(tabId, ref, Object.values(p.deleted), 1);
          if (hit?.rows.length) found.push({ id, ref, count: hit.rows.length, more: hit.more });
        }
      }
    } catch {
      // The database still refuses what it must: this only says so sooner.
    }
    if (pointingReq.get(tabId) === n) up(tabId, (x) => { x.pointing = found; });
  }, 120));
}

/** The rows of `ref`'s table pointing at `rows` that aren't staged for deletion themselves, up to
 *  `pages` pages of them. */
async function pointingRows(tabId: string, ref: Ref, rows: Record<string, Cell>[], pages: number): Promise<{ sel: Sel; key: string[]; rows: Record<string, Cell>[]; more: boolean } | undefined> {
  const w = wins[tabId];
  const kind = kindOf.get(tabId);
  const filter = kind && refFilter(kind, ref.cols, ref.to, rows);
  if (!w?.session || !filter) return;
  const sel: Sel = { group: ref.group, name: ref.table, kind: "table" };
  const s = await ensureStruct(tabId, sel);
  if (!s) return;
  const out: Record<string, Cell>[] = [];
  for (let i = 0; ; i++) {
    const page = await invoke<Page>("db_rows", { session: w.session, req: { group: sel.group, name: sel.name, offset: i * 500, filter, sort: null, desc: false, key: s.key } });
    const gone = wins[tabId]?.pending[objKey(sel)]?.deleted ?? {};
    out.push(...page.rows.map((r) => rowObj(page.columns, r)).filter((r) => !s.key.length || !gone[rowKey(s.key, r)]));
    if (!page.more || i + 1 >= pages) return { sel, key: s.key, rows: out, more: page.more };
  }
}

/** Most rows Delete those too will stage: past it, the Query view is the tool. */
const CASCADE_MAX = 5000;

/** Stage for deletion every row pointing at the rows staged in `id`, and the rows pointing at
 *  those, as one undo step. Rows the database settles by itself are left to it. */
export async function deletePointing(tabId: string, id: string) {
  const before = wins[tabId]?.pending[id];
  if (!before) return;
  const add: Record<string, Record<string, Record<string, Cell>>> = {};
  let total = 0;
  const queue = [{ id, rows: Object.values(unwrap(before.deleted)) }];
  try {
    while (queue.length) {
      const next = queue.shift()!;
      for (const ref of wins[tabId]?.structs[next.id]?.refs ?? []) {
        if (settles(ref)) continue;
        // Many rows make a long IN list: ask in pieces.
        for (let i = 0; i < next.rows.length; i += 500) {
          const hit = await pointingRows(tabId, ref, next.rows.slice(i, i + 500), CASCADE_MAX / 500);
          if (!hit?.rows.length) continue;
          if (!hit.key.length) return void flash(`${ref.table} has no primary key: delete its rows in the Query view`);
          const to = objKey(hit.sel);
          const fresh = hit.rows.filter((r) => !add[to]?.[rowKey(hit.key, r)]);
          for (const r of fresh) (add[to] ??= {})[rowKey(hit.key, r)] = r;
          total += fresh.length;
          if (hit.more || total > CASCADE_MAX) return void flash(`more than ${CASCADE_MAX.toLocaleString()} rows point here: delete them in the Query view`);
          if (fresh.length) queue.push({ id: to, rows: fresh });
        }
      }
    }
  } catch (e) {
    return void flash(errText(e));
  }
  if (!total) return;
  changeAll(tabId, (of) => { for (const [k, rows] of Object.entries(add)) Object.assign(of(k).deleted, rows); });
  flash(`${total.toLocaleString()} more ${total === 1 ? "row" : "rows"} staged for deletion`);
}

/** Keep the rows of `id` that `p`'s rows point at. */
export async function keepPointed(tabId: string, p: Pointing) {
  const hit = await pointingRows(tabId, p.ref, Object.values(unwrap(wins[tabId]?.pending[p.id]?.deleted ?? {})), CASCADE_MAX / 500).catch(() => undefined);
  if (!hit) return;
  const used = new Set(hit.rows.map((r) => JSON.stringify(p.ref.cols.map((c) => r[c] ?? null))));
  changeAll(tabId, (of) => {
    const gone = of(p.id).deleted;
    for (const k of Object.keys(gone)) if (used.has(JSON.stringify(p.ref.to.map((c) => gone[k][c] ?? null)))) delete gone[k];
  });
}

/** Show a Pending Edit's row in the grid, looking it up by its key when it isn't on the page. */
export async function goToChange(tabId: string, id: string, what: Change, at: string) {
  const sel = selOf(wins[tabId], id);
  const kind = kindOf.get(tabId);
  if (!sel || !kind) return;
  setView(tabId, "data");
  if (wins[tabId].obj === undefined || objKey(wins[tabId].obj!) !== id || wins[tabId].source !== "table") await openObj(tabId, sel);
  const find = () => {
    const w = wins[tabId];
    const added = w.pending[id]?.added.length ?? 0;
    if (what === "add") return Number(at);
    const key = structOf(w)?.key ?? [];
    const i = w.page?.rows.findIndex((r) => rowKey(key, rowObj(w.page!.columns, r)) === at) ?? -1;
    return i < 0 ? -1 : i + added;
  };
  let r = find();
  if (r < 0) {
    const p = wins[tabId].pending[id];
    const row = p?.deleted[at] ?? p?.edits[at]?.row;
    const key = structOf(wins[tabId])?.key ?? [];
    if (!row || !key.length) return;
    await setFilter(tabId, kind === "mongo" ? JSON.stringify({ _id: row._id }) : key[0] === "rowid" ? `rowid = ${Number(row.rowid)}` : refFilter(kind, key, key, [row]) ?? "");
    r = find();
  }
  if (r < 0) return void flash("that row isn't in the table any more");
  up(tabId, (x) => { x.picked = []; x.sel = { r, c: x.sel.c }; });
}

/** Add a condition to the filter box and apply it. */
export function narrow(tabId: string, kind: DbKind, col: ColType, op: FilterOp, value: Cell) {
  return setFilter(tabId, addFilter(kind, wins[tabId]?.filter ?? "", col, op, value));
}

// ── Apply ───────────────────────────────────────────────────────────

/** Build the statements for review: Ctrl+S, and a prod Connection's Apply. */
export function review(conn: DbConn, tabId: string) {
  const w = wins[tabId];
  const list = stepsOf(conn.kind, w);
  if (!w || !list.length) return;
  const notes = Object.keys(w.pending).flatMap((id) => w.structs[id]?.applyNote ?? []);
  const text = list.map((s) => s.text);
  if (conn.kind !== "mongo") {
    text.unshift(conn.kind === "mysql" ? "START TRANSACTION;" : "BEGIN;");
    text.push("COMMIT;");
  }
  up(tabId, (x) => { x.review = { steps: list, text, note: notes.join(" ") || undefined }; });
}

export const closeReview = (tabId: string) => up(tabId, (x) => { x.review = undefined; });

/** Write every table's Pending Edits. */
export async function apply(conn: DbConn, tabId: string) {
  const w = wins[tabId];
  if (!w?.session || w.applying) return;
  const list = w.review?.steps ?? stepsOf(conn.kind, w);
  if (!list.length) return;
  const file = isSheet(conn) ? conn.name : undefined;
  up(tabId, (x) => { x.applying = true; });
  try {
    const n = await invoke<number>("db_apply", { session: w.session, ops: list.map((s) => unwrap(s.op)) });
    undoLog.delete(tabId);
    redoLog.delete(tabId);
    up(tabId, (x) => Object.assign(x, { review: undefined, pending: {}, pointing: [], picked: [], applying: false, applyError: undefined, refused: undefined }));
    flash(`applied · ${n} ${n === 1 ? "row" : "rows"} changed${file ? ` · saved ${file}` : ""}`);
    // The counts in the tree, and a CSV's rowids, which start over.
    await loadSchema(tabId);
  } catch (e) {
    const msg = errText(e);
    // "statement 3: …" (SQL) or "change 3 …" (Mongo) says which one.
    const at = Number(/^(?:statement|change) (\d+)\b/.exec(msg)?.[1] ?? 0);
    up(tabId, (x) => Object.assign(x, { review: undefined, applying: false, applyError: msg, refused: list[at - 1] && stepId(list[at - 1]) }));
    // Mongo has no transaction: the changes before it were written, and must not be again.
    if (conn.kind === "mongo" && at > 1) {
      up(tabId, (x) => {
        const done = list.slice(0, at - 1);
        // New rows from the last, so the indexes before them hold.
        for (const s of [...done].reverse()) {
          const p = x.pending[s.id];
          if (s.change === "add") p?.added.splice(Number(s.at), 1);
          else if (s.change === "edit") delete p?.edits[s.at];
          else delete p?.deleted[s.at];
        }
        for (const k of Object.keys(x.pending)) if (!pendingCount(x.pending[k])) delete x.pending[k];
        const bad = list[at - 1];
        if (bad?.change === "add") x.refused = stepId({ ...bad, at: String(Number(bad.at) - done.filter((s) => s.change === "add" && s.id === bad.id).length) });
      });
      undoLog.delete(tabId);
      redoLog.delete(tabId);
      await loadPage(tabId);
    }
  }
}

// ── table and column changes ────────────────────────────────────────

/** Run a dialog's statements (ddl.ts) and read the schema again, showing `then` if given.
 *  Throws the database's message. */
export async function changeSchema(conn: DbConn, tabId: string, sql: string[], then?: Sel) {
  const w = wins[tabId];
  if (!w?.session) throw new Error("the connection was closed");
  try {
    await invoke<number>("db_apply", { session: w.session, ops: sql.map((s) => ({ sql: s })) });
  } catch (e) {
    // MySQL commits each table change as it runs, so "Nothing was written" isn't true of it.
    throw new Error(conn.kind === "mysql" ? errText(e).replace(/ Nothing was written\.$/, sql.length > 1 ? " Statements before it stay done." : "") : errText(e));
  }
  up(tabId, (x) => {
    x.structs = {};
    x.dialog = undefined;
    x.picked = [];
    // A filter or sort may name a column that is gone.
    Object.assign(x, { filter: "", sort: undefined, offset: 0, sel: { r: 0, c: 0 } });
    if (then) Object.assign(x, { obj: then, source: "table", page: undefined });
  });
  await loadSchema(tabId);
}

export const openDialog = (tabId: string, dialog: Dialog | undefined) => up(tabId, (x) => { x.dialog = dialog; });

/** Open a read-only Connection again with writes allowed, for this window until it closes. */
export const unlock = (p: Project, tab: Tab) => openSession(p, tab, true, true);

/** Save the shown table to a file: every row the filter matches, not just the page. */
export async function exportTable(tabId: string, sel: Sel, format: "csv" | "json" | "sql") {
  const w = wins[tabId];
  if (!w?.session) return;
  const path = await pickSavePath({ title: `Export ${sel.name}`, defaultPath: `${sel.name.replace(/[\\/:*?"<>|]+/g, "-")}.${format}`, filters: [{ name: format.toUpperCase(), extensions: [format] }] });
  if (!path) return;
  const shown = w.obj && objKey(w.obj) === objKey(sel);
  try {
    const n = await invoke<number>("db_export", {
      session: w.session, format, path,
      req: { group: sel.group, name: sel.name, filter: shown ? w.filter : "", sort: (shown && w.sort?.col) || null, desc: !!(shown && w.sort?.desc), key: [] },
    });
    flash(`exported ${n.toLocaleString()} ${n === 1 ? "row" : "rows"} · ${path.split(/[\\/]/).pop()}`);
  } catch (e) {
    flash(errText(e));
  }
}

/** Tick rows, by their key in the grid. */
export const setPicked = (tabId: string, picked: string[]) => up(tabId, (x) => { x.picked = picked; });
export const toggleColumn = (tabId: string, col: string) => up(tabId, (x) => {
  if (!x.obj) return;
  const list = (x.hidden[objKey(x.obj)] ??= []);
  if (list.includes(col)) list.splice(list.indexOf(col), 1);
  else list.push(col);
  x.sel.c = 0;
});

// ── Query ───────────────────────────────────────────────────────────

/** Run `text` and show its result in the Data view (the Query view shows it too). */
export async function runQuery(tabId: string, text: string) {
  const w = wins[tabId];
  if (!w?.session || w.running || !text.trim()) return;
  up(tabId, (x) => Object.assign(x, { running: true, runError: undefined, view: "data", source: "query" }));
  try {
    const r = await invoke<{ run: number; sets: ResultSet[] }>("db_run", { session: w.session, text, scope: w.obj?.group ?? null });
    up(tabId, (x) => Object.assign(x, { run: r.run, results: r.sets, resTab: 0, running: false, paging: false }));
  } catch (e) {
    up(tabId, (x) => Object.assign(x, { running: false, runError: errText(e), run: undefined, results: undefined }));
  }
}

/** The shown result's next page, from the rows the Session holds. */
export async function moreRows(tabId: string) {
  const w = wins[tabId];
  const i = w?.resTab ?? 0;
  const set = w?.results?.[i];
  if (!w?.session || w.paging || !set || set.rows.length >= set.total) return;
  const run = w.run;
  up(tabId, (x) => { x.paging = true; });
  try {
    const rows = await invoke<Cell[][]>("db_result_rows", { session: w.session, run, set: i, offset: set.rows.length });
    up(tabId, (x) => {
      x.paging = false;
      if (x.run === run) x.results?.[i]?.rows.push(...rows);
    });
  } catch (e) {
    up(tabId, (x) => { x.paging = false; });
    flash(errText(e));
  }
}

/** Export the shown result as CSV: every row the Session holds, or the ones loaded. */
export async function exportCsv(tabId: string, which: "all" | "loaded", name: string) {
  const w = wins[tabId];
  const i = w?.resTab ?? 0;
  const set = w?.results?.[i];
  if (!w?.session || !set) return;
  const path = await pickSavePath({ title: "Export CSV", defaultPath: `${name.replace(/[\\/:*?"<>|]+/g, "-") || "query"}.csv`, filters: [{ name: "CSV", extensions: ["csv"] }] });
  if (!path) return;
  try {
    const out = await invoke<{ rows: number }>("db_csv", { session: w.session, run: w.run, set: i, rows: which === "all" ? null : set.rows.length, path });
    flash(`exported ${out.rows.toLocaleString()} ${out.rows === 1 ? "row" : "rows"} · ${path.split(/[\\/]/).pop()}`);
  } catch (e) {
    flash(errText(e));
  }
}

/** The loaded rows of the shown result, as CSV, to the clipboard. */
export async function copyCsv(tabId: string) {
  const w = wins[tabId];
  const i = w?.resTab ?? 0;
  const set = w?.results?.[i];
  if (!w?.session || !set) return;
  try {
    const out = await invoke<{ rows: number; text: string }>("db_csv", { session: w.session, run: w.run, set: i, rows: set.rows.length, path: null });
    await navigator.clipboard.writeText(out.text);
    flash(`copied ${out.rows.toLocaleString()} ${out.rows === 1 ? "row" : "rows"} as CSV`);
  } catch (e) {
    flash(errText(e));
  }
}

export function cancelQuery(tabId: string) {
  const s = wins[tabId]?.session;
  if (s) invoke("db_cancel", { session: s }).catch(() => {});
}

// ── opening windows ─────────────────────────────────────────────────

/** Focus the window of a Connection, or open one. Without an id: the most recent database
 *  window, else a new one on its start page. */
export function openDbWindow(p: Project, connId?: string): string {
  const dbTabs = p.tabs.filter((t) => t.kind === "db");
  const existing = connId ? dbTabs.find((t) => t.db === connId) : dbTabs[dbTabs.length - 1];
  const id = existing?.id ?? addTab(p.id, "db", { db: connId });
  focusTab(p.id, id);
  return id;
}

/** The window title: the Connection's name and server. */
export function dbTitle(p: Project, tab: Tab): string {
  const c = connOf(p, tab.db);
  if (!c) return "connections";
  const w = wins[tab.id];
  return [c.name, w?.version, w?.tunnel ? `via ${p.host}` : ""].filter(Boolean).join(" · ");
}

export const isProd = (p: Project, tab: Tab) => connOf(p, tab.db)?.tag === "prod";
