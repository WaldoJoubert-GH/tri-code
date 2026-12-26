// The Database Window (ADR 0004, design/database-window.html): one Connection per window. A
// schema tree on the left; Data (a paged grid beside the Changes tray), Query and Structure on
// the right. Without a Connection the window shows the project's Connections and the form.

import { activeElement, onWindows, viewOf } from "../../shared/screens";
import { For, Index, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, type JSX } from "solid-js";
import { open as pickFile } from "@tauri-apps/plugin-dialog";
import { EditorState, Compartment } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine, drawSelection } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { syntaxHighlighting, bracketMatching } from "@codemirror/language";
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { MariaSQL, MySQL, PostgreSQL, SQLite, sql } from "@codemirror/lang-sql";
import { json } from "@codemirror/lang-json";
import { type Project, type Tab, isRemote, newId, setTabDb } from "../../shared/state/state";
import {
  type At, type DbConn, type DbTarget, type EnvVar, type Fk, type Obj, type ResultSet, type SavedQuery, type Sel, type Win, addRow, addRows, apply, cancelQuery, closeReview, connOf, connsOf, copyCsv, dropRows,
  duplicateRows, envVars, exportCsv, exportTable, narrow, objKey, openDialog, pendingTotal, redo, setCells, setPicked, toggleColumn, unlock, isBookConn, isMaria, isSheet, loadConns, loadPage, loadSchema, moreRows, openObj, openQueryText, openSession, pendingOf, queryDirty, removeConn,
  removeQuery, renameQuery, review, rowObj, runQuery, saveConn, saveQuery, savedById, savedOf, setCell, setDoc, setStarter, sheetPathOf,
  setFilter, setQuery, setResTab, setSelCell, setView, showResult, showTable, structOf, testConn, toggleDelete, toggleGroup, toggleSort, turnPage, undo, wins,
} from "./db";
import { type CtxItem, openCtxMenu } from "../../shared/ui/ctxmenu";
import { type Cell, type DbKind, cellText, editText, isNested, isOpaque, parseInput, pendingCount, refFilter, rowKey, rowsAs, writes } from "./dbsql";
import { ChangesTray } from "./ChangesTray";
import { Dialogs } from "./TableDialogs";
import { Icon } from "../../shared/ui/lucide";
import { highlight, theme } from "../../shared/codemirror/cm";
import { ask, flash } from "../../shared/ui/ui";
import { useWindowModal } from "../../shared/ui/windowModal";
import { placeNear } from "../../shared/ui/Popover";
import "./db.css";
import { Key, KeyText } from "../../shared/keys/Keys";
import { ctrlName } from "../../shared/keys/modkey";
import { isEnter } from "../../shared/ui/enterkey";

const KIND_LABEL: Record<DbKind, string> = { postgres: "PG", mysql: "MYSQL", sqlite: "SQLITE", mongo: "MONGO" };
const KIND_NAME: Record<DbKind, string> = { postgres: "PostgreSQL", mysql: "MySQL", sqlite: "SQLite", mongo: "MongoDB" };
const KINDS: DbKind[] = ["postgres", "mysql", "sqlite", "mongo"];
const OBJ_ICON: Record<Obj["kind"], string> = { table: "table-2", view: "eye", system: "table-2", collection: "braces" };

const targetText = (t: DbTarget) => ("env" in t ? `.env ${t.env}` : "url" in t ? t.url.replace(/:[^:@/]*@/, ":•••@") : "sheet" in t ? t.sheet : t.file);
/** Why a Connection opens read-only. */
const roWhy = (c: DbConn) =>
  isBookConn(c) ? "Workbooks open read-only" : isSheet(c) ? "In a read-only Linked Folder" : "Read-only Connection";

/** The kind chip: a spreadsheet file shows CSV or its extension, not the SQLite it is loaded into;
 *  a MySQL Connection shows MARIADB once its server said so. */
const kindChip = (c: DbConn) => {
  if (isMaria(c)) return { cls: "mariadb", label: "MARIADB" };
  if (!isSheet(c)) return { cls: c.kind, label: KIND_LABEL[c.kind] };
  const ext = sheetPathOf(c).split(".").pop()?.toUpperCase() ?? "";
  return isBookConn(c) ? { cls: "xlsx", label: ext } : { cls: "csv", label: ext === "TSV" || ext === "TAB" ? "TSV" : "CSV" };
};
/** A name for the Query view: quoted when SQL needs it, with backticks on MySQL. */
const sqlName = (n: string, kind?: DbKind) =>
  /^[A-Za-z_][A-Za-z0-9_]*$/.test(n) ? n : kind === "mysql" ? `\`${n.replace(/`/g, "``")}\`` : `"${n.replace(/"/g, '""')}"`;

/** One choice of a few, as native radio buttons that look like a segmented control: arrow keys
 *  move between them, and the fieldset's legend names the group. */
function Seg<T extends string>(props: { label: string; name: string; value: T; options: readonly (readonly [T, JSX.Element])[]; onChange: (v: T) => void }): JSX.Element {
  return (
    <fieldset class="db-field db-fs">
      <legend>{props.label}</legend>
      <div class="db-seg">
        <For each={props.options}>
          {([v, text]) => (
            <label><input type="radio" name={props.name} value={v} checked={props.value === v} onChange={() => props.onChange(v)} />{text}</label>
          )}
        </For>
      </div>
    </fieldset>
  );
}
const fmtCount = (n: number | null) => (n == null ? "" : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n.toLocaleString());

export default function DbPanel(props: { project: Project; tab: Tab; focused: boolean }): JSX.Element {
  const p = () => props.project;
  const id = props.tab.id;
  const conn = () => connOf(p(), props.tab.db);
  const w = () => wins[id];
  const [form, setForm] = createSignal<DbConn | "new" | null>(null);

  onMount(() => {
    if (!connsOf(p())) loadConns(p());
  });
  // Open the Session once the Connection is known (and again when it changes).
  createEffect(on(() => [props.tab.db, conn()?.id, JSON.stringify(conn() ?? null)] as const, ([db, cid]) => {
    if (db && cid) openSession(p(), props.tab, !!wins[id] && wins[id].status === "error");
  }));

  return (
    <div class="dbwin" classList={{ prod: conn()?.tag === "prod" }}>
      <Show when={form()} fallback={
        <Show when={props.tab.db ? conn() : undefined} fallback={<StartPage project={p()} tab={props.tab} missing={!!props.tab.db && !!connsOf(p())} onNew={() => setForm("new")} onEdit={(c) => setForm(c)} />}>
          {(c) => <Main project={p()} tab={props.tab} conn={w()?.unlocked ? { ...c(), readOnly: false } : c()} win={w()} focused={props.focused} onEdit={() => setForm(c())} />}
        </Show>
      }>
        {(f) => (
          <ConnForm
            project={p()}
            conn={f() === "new" ? undefined : (f() as DbConn)}
            onDone={(saved) => {
              setForm(null);
              if (saved) {
                setTabDb(p().id, id, saved.id);
                openSession(p(), { ...props.tab, db: saved.id }, true);
              }
            }}
            onRemove={async (c) => {
              if (!(await ask(`Remove the Connection ${c.name}? Its password on ${p().host} is forgotten too.`))) return;
              await removeConn(p(), c.id);
              setForm(null);
              setTabDb(p().id, id, undefined);
            }}
          />
        )}
      </Show>
    </div>
  );
}

// ── start page ──────────────────────────────────────────────────────

function StartPage(props: { project: Project; tab: Tab; missing: boolean; onNew: () => void; onEdit: (c: DbConn) => void }): JSX.Element {
  const list = () => connsOf(props.project) ?? [];
  return (
    <div class="db-start">
      <div class="db-start-in">
        <h3>Databases of {props.project.name}</h3>
        <Show when={props.missing}>
          <div class="db-err">This window's Connection is gone from .dev/databases.json. Pick another.</div>
        </Show>
        <For each={list()} fallback={<p class="muted">No Connections yet. They're saved in <code>.dev/databases.json</code>; passwords stay on {props.project.host === "local" ? "this machine" : props.project.host}.</p>}>
          {(c) => (
            <div class="db-conn-row" title={`Open ${c.name}`} onClick={() => setTabDb(props.project.id, props.tab.id, c.id)}>
              <Icon name="database" size={15} />
              <button type="button" class="db-grow rowmain">
                <b>{c.name}</b> <span class="muted mono">{targetText(c.target)}</span>
              </button>
              <Show when={c.readOnly}><span class="db-pill ro">read-only</span></Show>
              <Show when={c.tag === "prod"}><span class="db-pill prod">prod</span></Show>
              <span class={`db-kind ${kindChip(c).cls}`}>{kindChip(c).label}</span>
              <button class="db-ib" title="Edit" onClick={(e) => { e.stopPropagation(); props.onEdit(c); }}><Icon name="settings" size={13} /></button>
            </div>
          )}
        </For>
        <button class="db-btn db-pri" onClick={props.onNew}><Icon name="plus" size={13} />New connection</button>
      </div>
    </div>
  );
}

// ── connection form ─────────────────────────────────────────────────

const URL_HINT: Record<DbKind, string> = {
  postgres: "postgres://app@db.internal:5432/app",
  mysql: "mysql://app@db.internal:3306/app",
  sqlite: "",
  mongo: "mongodb://app@mongo.internal:27017/analytics",
};

function ConnForm(props: { project: Project; conn?: DbConn; onDone: (c?: DbConn) => void; onRemove: (c: DbConn) => void }): JSX.Element {
  const remote = () => isRemote(props.project);
  const c0 = props.conn;
  const [name, setName] = createSignal(c0?.name ?? "");
  const [kind, setKind] = createSignal<DbKind>(c0?.kind ?? "postgres");
  const [src, setSrc] = createSignal<"env" | "url" | "file">(c0 ? (Object.keys(c0.target)[0] as "env") : "env");
  const [env, setEnv] = createSignal(c0 && "env" in c0.target ? c0.target.env : "");
  const [url, setUrl] = createSignal(c0 && "url" in c0.target ? c0.target.url : "");
  const [file, setFile] = createSignal(c0 && "file" in c0.target ? c0.target.file : "");
  const [pw, setPw] = createSignal("");
  const [via, setVia] = createSignal<"direct" | "host">(c0?.via ?? (remote() ? "host" : "direct"));
  const [ro, setRo] = createSignal(!!c0?.readOnly);
  const [prod, setProd] = createSignal(c0?.tag === "prod");
  const [vars, setVars] = createSignal<EnvVar[]>([]);
  const [test, setTest] = createSignal<{ ok: boolean; msg: string } | null>(null);
  const [busy, setBusy] = createSignal(false);
  const id = c0?.id ?? newId();

  onMount(() => {
    envVars(props.project).then((v) => {
      setVars(v);
      if (!c0 && v[0]) {
        setEnv(v[0].key);
        setKind(v[0].kind);
        if (v[0].kind === "sqlite" && remote()) setSrc("env");
      }
    }).catch(() => {});
  });
  // SQLite is a file; the other two are a URL (from .env or typed).
  createEffect(on(kind, (k) => {
    if (k === "sqlite" && src() === "url") setSrc("file");
    if (k !== "sqlite" && src() === "file") setSrc("env");
  }, { defer: true }));

  // A test result belongs to what was tested.
  createEffect(on([kind, src, env, url, file, via], () => setTest(null), { defer: true }));
  const sqliteRemote = () => kind() === "sqlite" && remote();
  const build = (): DbConn | null => {
    const target: DbTarget | null = src() === "env" ? (env().trim() ? { env: env().trim() } : null) : src() === "url" ? (url().trim() ? { url: url().trim() } : null) : file().trim() ? { file: file().trim() } : null;
    if (!target) return null;
    return {
      id, kind: kind(), target,
      name: name().trim() || ("env" in target ? target.env.toLowerCase() : "url" in target ? target.url.split("/").pop()?.split("?")[0] || kind() : target.file.split(/[\\/]/).pop() ?? kind()),
      ...(remote() && kind() !== "sqlite" ? { via: via() } : {}),
      ...(ro() ? { readOnly: true } : {}),
      ...(prod() ? { tag: "prod" as const } : {}),
    };
  };
  const secret = () => (src() === "url" && pw() ? pw() : src() === "url" ? undefined : null);

  const doTest = async () => {
    const c = build();
    if (!c) return void setTest({ ok: false, msg: "fill in where it points first" });
    setBusy(true);
    setTest({ ok: true, msg: remote() && c.via === "host" ? `connecting through ${props.project.host}…` : "connecting…" });
    try {
      setTest({ ok: true, msg: `✓ ${await testConn(props.project, c, pw() || undefined)}` });
    } catch (e) {
      setTest({ ok: false, msg: String(e) });
    }
    setBusy(false);
  };
  const doSave = async () => {
    const c = build();
    if (!c) return void setTest({ ok: false, msg: "fill in where it points first" });
    setBusy(true);
    try {
      await saveConn(props.project, c, secret());
      props.onDone(c);
    } catch (e) {
      setTest({ ok: false, msg: String(e) });
    }
    setBusy(false);
  };

  return (
    <div class="db-start">
      <form class="db-form" onSubmit={(e) => { e.preventDefault(); doSave(); }} onKeyDown={(e) => e.key === "Escape" && props.onDone()}>
        <div class="db-form-h">
          <Icon name="database" size={15} />
          <b class="db-grow">{c0 ? `Edit ${c0.name}` : "New connection"}</b>
          <span class="muted">{props.project.name} · {props.project.host}</span>
        </div>
        <label class="db-field"><span>Name</span><input value={name()} placeholder="app" onInput={(e) => setName(e.currentTarget.value)} autofocus /></label>
        <Seg label="Kind" name={`dbkind-${id}`} value={kind()} onChange={setKind} options={KINDS.map((k) => [k, KIND_NAME[k]] as const)} />
        <Show when={kind() === "mysql"}>
          <div class="db-hint">MySQL or MariaDB: the server's version says which.</div>
        </Show>
        <Show when={sqliteRemote()}>
          <div class="db-hint warn">SQLite on an ssh host isn't supported yet: the file lives on {props.project.host}.</div>
        </Show>
        <Seg
          label="Target" name={`dbsrc-${id}`} value={src()} onChange={setSrc}
          options={[["env", "From .env"], kind() === "sqlite" ? ["file", "File"] : ["url", "URL"]] as const}
        />
        <Show when={src() === "env"}>
          <label class="db-field"><span>Variable</span>
            <input list={`dbenv-${id}`} value={env()} placeholder="DATABASE_URL" onInput={(e) => setEnv(e.currentTarget.value)} />
            <datalist id={`dbenv-${id}`}><For each={vars()}>{(v) => <option value={v.key}>{KIND_NAME[v.kind]}</option>}</For></datalist>
          </label>
          <div class="db-hint">Read from <code>.env</code> or <code>.env.local</code> on the project's host each time it connects. Nothing is stored.</div>
        </Show>
        <Show when={src() === "url"}>
          <label class="db-field"><span>URL</span><input class="mono" value={url()} placeholder={URL_HINT[kind()]} onInput={(e) => setUrl(e.currentTarget.value)} /></label>
          <label class="db-field"><span>Password</span><input type="password" value={pw()} placeholder={c0 && "url" in c0.target ? "unchanged" : ""} onInput={(e) => setPw(e.currentTarget.value)} /></label>
          <div class="db-hint">Kept out of <code>.dev/</code>, in <code>~/.tri-code/secrets/databases.json</code> on {remote() ? props.project.host : "this machine"}.</div>
        </Show>
        <Show when={src() === "file"}>
          <div class="db-field"><span>File</span>
            <div class="db-row">
              <input class="mono db-grow" value={file()} placeholder="./data/dev.db" onInput={(e) => setFile(e.currentTarget.value)} />
              <Show when={!remote()}>
                <button type="button" class="db-btn" onClick={async () => {
                  const f = await pickFile({ multiple: false, defaultPath: props.project.path, filters: [{ name: "SQLite", extensions: ["db", "sqlite", "sqlite3", "db3"] }, { name: "All files", extensions: ["*"] }] });
                  if (typeof f === "string") setFile(f);
                }}>Browse…</button>
              </Show>
            </div>
          </div>
        </Show>
        <Show when={remote() && kind() !== "sqlite"}>
          <Seg
            label="Connect" name={`dbvia-${id}`} value={via()} onChange={setVia}
            options={[["host", <>Through {props.project.host}</>], ["direct", "Direct"]] as const}
          />
          <div class="db-hint">
            {via() === "host"
              ? <>An ssh tunnel through <b>{props.project.host}</b>, with its key and options, closed with the window.{kind() === "mongo" ? " Uses directConnection=true." : ""}</>
              : <>From this machine: for cloud databases (Neon, Supabase, PlanetScale, Atlas <code>mongodb+srv://</code>).</>}
          </div>
        </Show>
        <div class="db-field"><span>Safety</span>
          <div class="db-row">
            <label class="db-check"><input type="checkbox" checked={ro()} onChange={(e) => setRo(e.currentTarget.checked)} /> Read-only</label>
            <label class="db-check"><input type="checkbox" checked={prod()} onChange={(e) => setProd(e.currentTarget.checked)} /> Tag as prod</label>
          </div>
        </div>
        <div class="db-field"><span />
          <div class="db-row">
            <button type="button" class="db-btn" disabled={busy() || sqliteRemote()} onClick={doTest}><Icon name="plug" size={13} />Test</button>
            <span class="db-test mono" classList={{ bad: test()?.ok === false }}>{test()?.msg}</span>
          </div>
        </div>
        <div class="db-form-f">
          <Show when={c0}>{(c) => <button type="button" class="db-btn db-ghost" onClick={() => props.onRemove(c())}>Remove</button>}</Show>
          <span class="db-grow muted">Saved to <code>.dev/databases.json</code></span>
          <button type="button" class="db-btn" onClick={() => props.onDone()}>Cancel</button>
          <button type="submit" class="db-btn db-pri" disabled={busy() || sqliteRemote()}>{c0 ? "Save" : "Save & open"}</button>
        </div>
      </form>
    </div>
  );
}

// ── the window ──────────────────────────────────────────────────────

function Main(props: { project: Project; tab: Tab; conn: DbConn; win: Win | undefined; focused: boolean; onEdit: () => void }): JSX.Element {
  const id = props.tab.id;
  const w = () => props.win;
  const [q, setQ] = createSignal("");
  const groups = createMemo(() => {
    const f = q().toLowerCase();
    return (w()?.groups ?? []).map((g) => ({ ...g, objects: g.objects.filter((o) => o.name.toLowerCase().includes(f)) })).filter((g) => g.objects.length);
  });
  const onKey = (e: KeyboardEvent) => {
    if (!props.focused) return;
    if (dbViewKey(id, e)) e.preventDefault();
    // Esc cancels a running query from the Data view too (the editor has its own binding).
    else if (e.key === "Escape" && w()?.running && w()?.view === "data" && !e.defaultPrevented) {
      e.preventDefault();
      cancelQuery(id);
    }
  };
  onCleanup(onWindows("keydown", onKey));
  /** A table's menu, from its ⋯ button or a right-click. */
  const tableMenu = (e: MouseEvent, t: Sel) => {
    const lock = schemaLock(props.conn);
    const open = async (then?: () => void) => { await openObj(id, t); then?.(); };
    // The dialogs read the table's structure, so it is opened first.
    const dialog = (kind: "rename" | "copy" | "empty" | "drop") => () => void open(() => openDialog(id, { t: kind, table: t }));
    const items: CtxItem[] = [
      { label: "Open", run: () => void open() },
      { label: "Structure", run: () => void open(() => setView(id, "structure")) },
      { label: "Copy name", run: () => copy(t.name) },
      { label: "Export as CSV…", run: () => void exportTable(id, t, "csv") },
      { label: "Export as JSON…", run: () => void exportTable(id, t, "json") },
    ];
    if (props.conn.kind !== "mongo") items.push({ label: "Export as SQL…", run: () => void exportTable(id, t, "sql") });
    if (t.kind === "table" && lock !== "none") items.push(
      "sep",
      { label: "Rename…", disabled: !!lock, run: dialog("rename") },
      { label: "Duplicate…", disabled: !!lock, run: dialog("copy") },
      "sep",
      { label: "Empty table…", disabled: !!lock, run: dialog("empty") },
      { label: "Drop table…", disabled: !!lock, run: dialog("drop") },
    );
    openCtxMenu(e, items);
  };
  /** The Data view shows the Query Result, not the table's rows. */
  const resultShown = () => w()?.view === "data" && w()?.source === "query";
  const objLabel = () => (w()?.obj ? (homeGroup(props.conn, w()) !== undefined && w()!.obj!.group !== homeGroup(props.conn, w()) ? `${w()!.obj!.group}.` : "") + w()!.obj!.name : "");

  return (
    <Show when={w()?.status !== "error"} fallback={
      <div class="db-start">
        <div class="db-start-in">
          <h3>Couldn't open {props.conn.name}</h3>
          <pre class="db-err">{w()?.error}</pre>
          <div class="db-row">
            <button class="db-btn db-pri" onClick={() => openSession(props.project, props.tab, true)}><Icon name="refresh-cw" size={13} />Retry</button>
            <Show when={!isSheet(props.conn)}><button class="db-btn" onClick={props.onEdit}><Icon name="settings" size={13} />Edit connection</button></Show>
            <button class="db-btn db-ghost" onClick={() => setTabDb(props.project.id, id, undefined)}>Other connections</button>
          </div>
        </div>
      </div>
    }>
      <div class="db-main">
        <div class="db-tree">
          <div class="db-tree-h">
            <div class="db-search"><Icon name="search" size={12} /><input placeholder={props.conn.kind === "mongo" ? "Filter collections" : "Filter tables"} value={q()} onInput={(e) => setQ(e.currentTarget.value)} /></div>
            <button class="db-ib" title={isSheet(props.conn) ? "Read the file again if it changed" : "Reload the schema"} onClick={() => loadSchema(id)}><Icon name="refresh-cw" size={13} /></button>
          </div>
          <div class="db-tree-b">
            <Show when={w()?.status === "opening"}><div class="db-dim"><Icon name="loader" size={13} class="spin" /> connecting{props.conn.via === "host" && isRemote(props.project) ? ` through ${props.project.host}` : ""}…</div></Show>
            <SavedTree project={props.project} tabId={id} conn={props.conn} win={w()} filter={q()} />
            <For each={groups()}>
              {(g) => (
                <>
                  <div class="db-grp-row">
                  <button type="button" class="db-grp" classList={{ shut: w()?.shut.includes(g.name) }} aria-expanded={!w()?.shut.includes(g.name)} onClick={() => toggleGroup(id, g.name)}>
                    <Icon name="chevron-down" size={12} class="chev" />
                    {isSheet(props.conn) ? (isBookConn(props.conn) ? "sheets · " : "file · ") + props.conn.name : <>{props.conn.kind === "mongo" || props.conn.kind === "mysql" ? "database · " : props.conn.kind === "postgres" ? "schema · " : ""}{g.name}</>}
                    <span class="db-grow" /><span class="db-c">{g.objects.length}</span>
                  </button>
                  <Show when={schemaLock(props.conn) === null}>
                    <button class="db-ib db-grp-add" title={`New table in ${g.name}`} onClick={() => openDialog(id, { t: "newTable", group: g.name })}><Icon name="plus" size={12} /></button>
                  </Show>
                  </div>
                  <Show when={!w()?.shut.includes(g.name)}>
                    <For each={g.objects}>
                      {(o) => (
                        <div
                          class="db-obj"
                          classList={{ on: w()?.obj?.group === g.name && w()?.obj?.name === o.name, sys: o.kind === "system", view: o.kind === "view" }}
                          onClick={() => openObj(id, { group: g.name, name: o.name, kind: o.kind })}
                          onContextMenu={(e) => tableMenu(e, { group: g.name, name: o.name, kind: o.kind })}
                        >
                          <Icon name={OBJ_ICON[o.kind]} size={13} />
                          <span class="n">{o.name}</span>
                          <Show when={pendingCount(w()?.pending[`${g.name}.${o.name}`])}><span class="db-dirty" title="Pending Edits" /></Show>
                          <span class="db-c">{o.kind === "view" ? "view" : fmtCount(o.count)}</span>
                          <button class="db-ib db-more-b" title={`${o.name}: more`} onClick={(e) => tableMenu(e, { group: g.name, name: o.name, kind: o.kind })}><Icon name="ellipsis" size={13} /></button>
                        </div>
                      )}
                    </For>
                  </Show>
                </>
              )}
            </For>
          </div>
          <div class="db-tree-f">
            <span class="live" classList={{ on: w()?.status === "open" }} />
            <span class="db-grow">{w()?.version ?? "…"}{w()?.tunnel ? ` · tunnel :${w()!.tunnel}` : ""}</span>
            <Show when={props.conn.readOnly}><span class="db-pill ro" title={roWhy(props.conn)}><Icon name="lock" size={10} />read-only</span></Show>
            <Show when={props.conn.tag === "prod"}><span class="db-pill prod">prod</span></Show>
            <Show when={!isSheet(props.conn)}><button class="db-ib" title="Edit connection" onClick={props.onEdit}><Icon name="settings" size={13} /></button></Show>
            <button class="db-ib" title="Other connections" onClick={() => setTabDb(props.project.id, id, undefined)}><Icon name="list" size={13} /></button>
          </div>
        </div>
        <div class="db-pane">
          <div class="db-ph">
            <span class={`db-kind ${kindChip(props.conn).cls}`} title={isSheet(props.conn) ? sheetPathOf(props.conn) : undefined}>{kindChip(props.conn).label}</span>
            <span class="db-obname">{resultShown() ? savedById(props.project, w()?.savedId)?.name ?? "Query result" : objLabel()}</span>
            <div class="db-views">
              <For each={[["data", "Data", "1"], ["query", "Query", "2"], ["structure", "Structure", "3"]] as const}>
                {([v, label, k]) => <button classList={{ on: w()?.view === v }} onClick={() => setView(id, v)}>{label} <Key k={k} /></button>}
              </For>
            </div>
            <span class="db-grow" />
            <Show when={w()?.view === "data" && !resultShown()}><DataTools tabId={id} conn={props.conn} win={w()} /></Show>
          </div>
          <Show when={w()?.view === "data" && !resultShown()}><DataView project={props.project} tab={props.tab} conn={props.conn} win={w()} focused={props.focused} /></Show>
          <Show when={resultShown()}><ResultPane project={props.project} tabId={id} win={w()} inData tableLabel={objLabel()} /></Show>
          <Show when={w()?.view === "query"}><QueryView project={props.project} tabId={id} conn={props.conn} win={w()} focused={props.focused} /></Show>
          <Show when={w()?.view === "structure"}><StructureView tabId={id} conn={props.conn} win={w()} /></Show>
        </div>
        <Show when={w()?.review}>{(r) => <Review tabId={id} conn={props.conn} review={r()} />}</Show>
        <Show when={w()?.dialog} keyed>{(d) => <Dialogs tabId={id} conn={props.conn} win={w()!} dialog={d} />}</Show>
      </div>
    </Show>
  );
}

const copy = (text: string, said = "copied") => { navigator.clipboard?.writeText(text); flash(said); };

/** Why tables and columns can't be changed: `none` where the window has no such thing (MongoDB, a
 *  spreadsheet), a reason to show, or null when they can. */
function schemaLock(conn: DbConn): string | null {
  if (conn.kind === "mongo" || isSheet(conn)) return "none";
  return conn.readOnly ? roWhy(conn) : null;
}

const SAVED_GROUP = "\u0000saved";

/** Run `text`, asking first when it writes to a Connection tagged prod. */
async function runChecked(tabId: string, conn: DbConn, text: string) {
  if (conn.tag === "prod" && writes(conn.kind, text) && !(await ask(`${conn.name} is tagged prod, and this changes data.\n\nRun it?`))) return;
  await runQuery(tabId, text);
}

/** The Connection's Saved Queries, above its tables. A click opens one in the Query view (asking
 *  first if the editor has unsaved text); right-click renames or deletes. */
function SavedTree(props: { project: Project; tabId: string; conn: DbConn; win: Win | undefined; filter: string }): JSX.Element {
  const all = () => savedOf(props.project, props.conn.id);
  const list = () => all().filter((s) => s.name.toLowerCase().includes(props.filter.toLowerCase()));
  const shut = () => !!props.win?.shut.includes(SAVED_GROUP);
  const [renaming, setRenaming] = createSignal<string | null>(null);

  /** Put `text` in the editor, unless it holds unsaved text the user keeps. */
  const replace = async (text: string, savedId?: string): Promise<boolean> => {
    const w = props.win;
    if (queryDirty(w)) {
      const cur = savedById(props.project, w?.savedId);
      if (!(await ask(cur ? `Your changes to ${cur.name} aren't saved. Drop them?` : "The query in the editor isn't saved. Drop it?"))) return false;
    }
    openQueryText(props.tabId, text, savedId);
    return true;
  };
  /** Open a Saved Query and run it, landing on its rows in Data. The open one shows its rows again. */
  const open = async (s: SavedQuery) => {
    const w = props.win;
    if (w?.savedId === s.id && (w.results || w.running)) return showResult(props.tabId);
    if (w?.savedId === s.id || (await replace(s.text, s.id))) await runChecked(props.tabId, props.conn, s.text);
  };
  const newQuery = () => {
    const o = props.win?.obj;
    void replace(STARTER[props.conn.kind](o ? (props.conn.kind === "mongo" ? o.name : sqlName(o.name, props.conn.kind)) : undefined));
  };
  const menu = (e: MouseEvent, s: SavedQuery) =>
    openCtxMenu(e, [
      { label: "Run", run: () => void open(s) },
      { label: "Edit", run: () => void (props.win?.savedId === s.id ? setView(props.tabId, "query") : replace(s.text, s.id)) },
      { label: "Rename", run: () => setRenaming(s.id) },
      "sep",
      { label: "Delete", run: async () => { if (await ask(`Delete the Saved Query ${s.name}?`)) await removeQuery(props.project, s.id); } },
    ]);

  return (
    <Show when={!props.filter || list().length}>
      <div class="db-grp" classList={{ shut: shut() }} onClick={() => toggleGroup(props.tabId, SAVED_GROUP)}>
        <button type="button" class="rowmain db-grp-lbl" aria-expanded={!shut()}>
          <Icon name="chevron-down" size={12} class="chev" />
          Saved queries
        </button>
        <span class="db-grow" /><span class="db-c">{all().length || ""}</span>
        <button class="db-ib db-grp-add" title="New query" onClick={(e) => { e.stopPropagation(); newQuery(); }}><Icon name="plus" size={12} /></button>
      </div>
      <Show when={!shut()}>
        <Show when={all().length} fallback={<div class="db-obj-hint">{ctrlName}+S in Query saves one here</div>}>
          <For each={list()}>
            {(s) => (
              <div
                class="db-obj db-saved"
                classList={{ on: props.win?.savedId === s.id && (props.win?.view === "query" || props.win?.source === "query") }}
                title={s.text}
                onClick={() => renaming() !== s.id && void open(s)}
                onDblClick={() => setRenaming(s.id)}
                onContextMenu={(e) => menu(e, s)}
              >
                <Icon name="file-code" size={13} />
                <Show when={renaming() === s.id} fallback={<span class="n">{s.name}</span>}>
                  <NameBox initial={s.name} placeholder="Name, then Enter" onDone={(name) => { setRenaming(null); if (name && name !== s.name) void renameQuery(props.project, s.id, name); }} />
                </Show>
                <Show when={props.win?.savedId === s.id && queryDirty(props.win)}><span class="db-dirty" title="Unsaved changes" /></Show>
              </div>
            )}
          </For>
        </Show>
      </Show>
    </Show>
  );
}

/** The group a bare table name means in SQL: `public` on Postgres, the URL's database on MySQL
 *  (the backend lists it first). Tables elsewhere are written `group.name`. */
function homeGroup(conn: DbConn, win: Win | undefined): string | undefined {
  if (conn.kind === "postgres") return "public";
  if (conn.kind === "mysql") return win?.groups[0]?.name;
  return undefined;
}

/** Why the shown table can't be edited, or nothing. */
function lockReason(conn: DbConn, win: Win | undefined): string | null {
  if (conn.readOnly) return roWhy(conn);
  const o = win?.obj;
  if (!o) return "";
  if (o.kind === "view") return "Views can't be edited";
  if (o.kind === "system") return "System table";
  const s = structOf(win);
  if (s && !s.key.length) return "No primary key";
  if (s && win?.page && !s.key.every((k) => win.page!.columns.some((c) => c.name === k))) return "No primary key";
  return s ? null : "";
}

function DataTools(props: { tabId: string; conn: DbConn; win: Win | undefined }): JSX.Element {
  const id = props.tabId;
  const locked = () => lockReason(props.conn, props.win) !== null;
  const hidden = () => (props.win?.obj ? props.win.hidden[objKey(props.win.obj)] ?? [] : []);
  const exportMenu = (e: MouseEvent) => {
    const o = props.win?.obj;
    if (!o) return;
    const which = props.win?.filter ? "Filtered rows" : "Every row";
    openCtxMenu(e, (["csv", "json", ...(props.conn.kind === "mongo" ? [] : ["sql" as const])] as const).map((f) => ({ label: `${which} as ${f === "sql" ? "SQL INSERTs" : f.toUpperCase()}…`, run: () => void exportTable(id, o, f) })));
  };
  const columnsMenu = (e: MouseEvent) => {
    const cols = props.win?.page?.columns ?? [];
    openCtxMenu(e, cols.map((c) => {
      const off = hidden().includes(c.name);
      return { label: `${off ? "Show" : "Hide"} ${c.name}`, disabled: !off && cols.length - hidden().length < 2, run: () => toggleColumn(id, c.name) };
    }));
  };
  return (
    <div class="db-row">
      <button class="db-btn" disabled={locked()} onClick={() => addRow(id)} title="New row (n)">
        <Icon name="plus" size={13} />{props.conn.kind === "mongo" ? "Document" : "Row"}
      </button>
      <button class="db-ib" disabled={locked()} title="Import CSV" onClick={() => openDialog(id, { t: "import" })}><Icon name="upload" size={13} /></button>
      <button class="db-ib" title="Export" onClick={exportMenu}><Icon name="download" size={13} /></button>
      <button class="db-ib" classList={{ on: !!hidden().length }} title={hidden().length ? `Columns (${hidden().length} hidden)` : "Columns"} onClick={columnsMenu}><Icon name="columns-3" size={13} /></button>
      <button class="db-ib" title="Reload (r)" onClick={() => loadPage(id)}><Icon name="refresh-cw" size={13} /></button>
    </div>
  );
}

// ── Data ────────────────────────────────────────────────────────────

/** One row of the grid: a new row, or a loaded one with its Pending Edits laid over. */
type GridRow = { added?: number; page?: number; values: Record<string, Cell>; key: string; deleted: boolean; changed: Set<string> };

/** Whether each window shows its Changes tray, and as SQL: kept while the app runs. */
const [trayOff, setTrayOff] = createSignal(false);
const [traySql, setTraySql] = createSignal(false);

function DataView(props: { project: Project; tab: Tab; conn: DbConn; win: Win | undefined; focused: boolean }): JSX.Element {
  const id = props.tab.id;
  const w = () => props.win;
  const allCols = () => w()?.page?.columns ?? [];
  const cols = createMemo(() => {
    const o = w()?.obj;
    const hidden = (o && w()?.hidden[objKey(o)]) ?? [];
    return allCols().filter((c) => !hidden.includes(c.name));
  });
  const struct = () => structOf(w());
  const info = (name: string) => struct()?.columns.find((c) => c.name === name);
  const key = () => struct()?.key ?? [];
  const lock = () => lockReason(props.conn, w());
  const [editing, setEditing] = createSignal<{ r: number; c: number } | null>(null);
  const [filterText, setFilterText] = createSignal(w()?.filter ?? "");
  createEffect(on(() => [w()?.obj?.name, w()?.filter], () => setFilterText(w()?.filter ?? "")));
  let gridEl!: HTMLDivElement;
  let filterEl!: HTMLInputElement;
  /** Where a Shift range starts. */
  let anchor = 0;

  const rows = createMemo<GridRow[]>(() => {
    const page = w()?.page;
    const pend = pendingOf(w());
    if (!page) return [];
    const added = (pend?.added ?? []).map((v, i) => ({ added: i, values: v, key: `+${i}`, deleted: false, changed: new Set(Object.keys(v)) }));
    const loaded = page.rows.map((r, i) => {
      const values = rowObj(page.columns, r);
      const k = rowKey(key(), values);
      const set = pend?.edits[k]?.set ?? {};
      return { page: i, values: { ...values, ...set }, key: key().length ? k : `#${i}`, deleted: !!pend?.deleted[k], changed: new Set(Object.keys(set)) };
    });
    return [...added, ...loaded];
  });
  const picked = createMemo(() => new Set(w()?.picked ?? []));
  /** What an action is on: the ticked rows, else the one the cursor is in. */
  const target = () => {
    const list = rows().filter((r) => picked().has(r.key));
    const cur = rows()[sel().r];
    return list.length ? list : cur ? [cur] : [];
  };

  const at = (r: GridRow): At => (r.added !== undefined ? { added: r.added } : { page: r.page! });
  const sel = () => w()?.sel ?? { r: 0, c: 0 };
  const cellEl = (r: number, c: number) => gridEl?.querySelector<HTMLElement>(`td[data-r="${r}"][data-c="${c}"]`);
  const reveal = () => requestAnimationFrame(() => cellEl(sel().r, sel().c)?.scrollIntoView({ block: "nearest", inline: "nearest" }));
  // The tray's Go to row moves the cursor from outside.
  createEffect(on(() => w()?.sel, reveal, { defer: true }));

  const canEdit = (r: GridRow, col: string): string | null => {
    if (lock() !== null) return lock() || "loading";
    if (r.deleted) return "this row is staged for deletion";
    if (r.added === undefined && (col === "rowid" || (props.conn.kind === "mongo" && col === "_id"))) return "this column finds the row and can't change";
    if (isOpaque(r.values[col] ?? null)) return "this value is cut or binary";
    return null;
  };
  /** Say why the table can't be edited. True when it can't. */
  const refuse = () => {
    if (lock() === null) return false;
    flash(lock() || "loading");
    return true;
  };
  const startEdit = () => {
    const r = rows()[sel().r];
    const col = cols()[sel().c]?.name;
    if (!r || !col) return;
    const why = canEdit(r, col);
    if (why) return void flash(why);
    setEditing({ r: sel().r, c: sel().c });
  };
  const valueOf = (r: GridRow, col: string, text: string) => {
    const ci = info(col);
    return parseInput(props.conn.kind, text, r.values[col] ?? null, ci?.type ?? allCols().find((c) => c.name === col)?.type ?? "", ci?.nullable ?? true);
  };
  const commit = (text: string) => {
    const e = editing();
    setEditing(null);
    if (!e) return;
    const r = rows()[e.r];
    const col = cols()[e.c];
    if (!r || !col) return;
    if (text !== editText(r.values[col.name] ?? null)) setCell(id, at(r), col.name, valueOf(r, col.name, text));
    gridEl?.focus();
  };
  const move = (dr: number, dc: number, extend = false) => {
    const from = sel().r;
    const r = Math.max(0, Math.min(rows().length - 1, from + dr));
    const c = Math.max(0, Math.min(cols().length - 1, sel().c + dc));
    if (extend) {
      if (!picked().size) anchor = from;
      range(r);
    }
    setSelCell(id, r, c);
  };
  const range = (to: number) => setPicked(id, rows().slice(Math.min(anchor, to), Math.max(anchor, to) + 1).map((r) => r.key));
  const tick = (i: number) => {
    const k = rows()[i]?.key;
    if (k === undefined) return;
    setPicked(id, picked().has(k) ? [...picked()].filter((x) => x !== k) : [...picked(), k]);
    anchor = i;
  };
  const tickAll = () => setPicked(id, rows().length && rows().every((r) => picked().has(r.key)) ? [] : rows().map((r) => r.key));
  /** A click on a row's number, or on a cell with Ctrl or Shift held. */
  const pickAt = (e: MouseEvent, i: number) => {
    if (e.shiftKey) {
      if (!picked().size) anchor = sel().r;
      range(i);
    } else tick(i);
    setSelCell(id, i, sel().c);
  };

  const remove = (list = target()) => { if (!refuse() && list.length) toggleDelete(id, list.map(at)); };
  const duplicate = () => {
    if (refuse() || !target().length) return;
    const lost = duplicateRows(id, target().map(at));
    if (lost.length) flash(`left out ${lost.join(", ")}: too long or binary to copy`);
  };
  const setNull = () => {
    const r = rows()[sel().r];
    const col = cols()[sel().c]?.name;
    if (r && col) setCell(id, at(r), col, null);
  };
  const copyRows = (format: "csv" | "tsv" | "json" | "sql", list = target()) => {
    const names = cols().map((c) => c.name).filter((c) => c !== "rowid");
    if (format === "sql" && list.some((r) => names.some((c) => isOpaque(r.values[c] ?? null)))) return void flash("a value is cut or binary: export the table instead");
    const o = w()!.obj!;
    copy(rowsAs(format, { kind: props.conn.kind, group: o.group, name: o.name }, names, list.map((r) => r.values)), `copied ${list.length} ${list.length === 1 ? "row" : "rows"}`);
  };
  /** Tab-separated text, as spreadsheets copy it: over the cells from the cursor on, then new rows. */
  const paste = (text: string) => {
    if (refuse()) return;
    const lines = text.replace(/\r?\n$/, "").split(/\r?\n/).map((l) => l.split("\t"));
    const cells: Parameters<typeof setCells>[1] = [];
    const fresh: Record<string, Cell>[] = [];
    let skipped = 0;
    lines.forEach((line, i) => {
      const r = rows()[sel().r + i];
      const row: Record<string, Cell> = {};
      line.forEach((t, j) => {
        const col = cols()[sel().c + j]?.name;
        if (!col) return;
        if (!r) row[col] = parseInput(props.conn.kind, t, null, info(col)?.type ?? "", info(col)?.nullable ?? true);
        else if (canEdit(r, col)) skipped++;
        else cells.push({ at: at(r), col, value: valueOf(r, col, t) });
      });
      if (!r) fresh.push(row);
    });
    if (cells.length) setCells(id, cells);
    if (fresh.length) addRows(id, fresh);
    flash(`pasted ${lines.length} ${lines.length === 1 ? "row" : "rows"}${fresh.length ? `, ${fresh.length} new` : ""}${skipped ? ` · ${skipped} cells can't change` : ""}`);
  };

  const fkOf = (col: string): Fk | undefined => struct()?.fks.find((f) => f.cols.length === 1 && f.cols[0] === col);
  const openFk = (f: Fk, r: GridRow) => {
    const filter = refFilter(props.conn.kind, f.to, f.cols, [r.values]);
    if (filter) void openObj(id, { group: f.group, name: f.table, kind: "table" }, filter);
  };

  const onKey = (e: KeyboardEvent) => {
    if (!props.focused || w()?.view !== "data" || w()?.review || w()?.dialog || editing() || e.defaultPrevented) return;
    const t = e.target as HTMLElement | null;
    const typing = !!t?.closest("input:not([type=checkbox]), textarea, select, .cm-editor");
    const mod = e.ctrlKey || e.metaKey;
    const k0 = e.key.toLowerCase();
    if (mod && !e.altKey && k0 === "s") {
      e.preventDefault();
      if (pendingTotal(w())) review(props.conn, id);
      else flash("no Pending Edits");
      return;
    }
    if (typing || e.altKey) return;
    if (mod) {
      const mods: Record<string, () => void> = {
        z: () => (e.shiftKey ? redo(id) : undo(id)),
        y: () => redo(id),
        a: tickAll,
        c: () => {
          const r = rows()[sel().r];
          const col = cols()[sel().c]?.name;
          if (picked().size) copyRows("tsv");
          else if (r && col) copy(editText(r.values[col] ?? null));
        },
      };
      // Text picked out with the mouse is copied as usual.
      if (mods[k0] && !(k0 === "c" && gridEl && viewOf(gridEl).getSelection()?.toString())) { e.preventDefault(); mods[k0](); }
      return;
    }
    // A focused button keeps its own keys.
    if (t?.closest("button, summary, a") && (e.key === "Enter" || e.key === " ")) return;
    const keys: Record<string, () => void> = {
      ArrowUp: () => move(-1, 0, e.shiftKey), ArrowDown: () => move(1, 0, e.shiftKey), ArrowLeft: () => move(0, -1), ArrowRight: () => move(0, 1),
      Home: () => move(0, -1e6), End: () => move(0, 1e6), PageUp: () => move(-20, 0, e.shiftKey), PageDown: () => move(20, 0, e.shiftKey),
      Enter: startEdit, F2: startEdit, F4: openLong,
      Delete: () => remove(),
      n: () => { if (!refuse()) addRow(id); },
      d: duplicate,
      r: () => loadPage(id),
      "/": () => filterEl?.focus(),
      "]": () => turnPage(id, 1),
      "[": () => turnPage(id, -1),
      " ": () => (isNested(rows()[sel().r]?.values[cols()[sel().c]?.name ?? ""] ?? null) ? openNested() : tick(sel().r)),
    };
    if (e.key === "Escape" && picked().size) { e.preventDefault(); return setPicked(id, []); }
    const k = keys[e.key];
    if (k) { e.preventDefault(); k(); }
  };
  onCleanup(onWindows("keydown", onKey));
  createEffect(() => {
    if (props.focused && w()?.view === "data" && !editing() && !w()?.dialog && !w()?.review) requestAnimationFrame(() => { if (!editing() && !activeElement()?.closest(".db-filter, .db-dlg")) gridEl?.focus({ preventScroll: true }); });
  });

  const openNested = () => {
    const r = rows()[sel().r];
    const col = cols()[sel().c]?.name;
    const v = r && col ? r.values[col] ?? null : null;
    if (r && col && isNested(v)) setDoc(id, w()?.doc?.col === col && w()?.doc?.v === v ? undefined : { col, v });
  };
  /** The cell in a dialog, for text too long for the grid. */
  const openLong = () => {
    const r = rows()[sel().r];
    const col = cols()[sel().c]?.name;
    if (!r || !col) return;
    const why = canEdit(r, col);
    if (why) return void flash(why);
    openDialog(id, { t: "cell", at: at(r), col });
  };

  const cellMenu = (e: MouseEvent, i: number, c: number) => {
    const r = rows()[i];
    if (!r) return;
    if (!picked().has(r.key)) setPicked(id, []);
    setSelCell(id, i, c);
    const col = cols()[c].name;
    const type = info(col)?.type ?? cols()[c].type;
    const v = r.values[col] ?? null;
    const why = canEdit(r, col) !== null;
    const locked = lock() !== null;
    const list = target();
    const n = list.length;
    const rowsWord = n > 1 ? `${n} rows` : "row";
    const fk = fkOf(col);
    const items: CtxItem[] = [
      { label: "Edit cell", kbd: "Enter", disabled: why, run: startEdit },
      { label: "Open in editor…", kbd: "F4", disabled: why, run: openLong },
      { label: "Set to NULL", disabled: why || v === null || info(col)?.nullable === false, run: setNull },
      { label: "Copy cell", kbd: "Mod+C", run: () => copy(editText(v)) },
    ];
    if (fk && v !== null) items.push({ label: `Open its ${fk.table} row`, run: () => openFk(fk, r) });
    if (!isOpaque(v) && !isNested(v) && r.added === undefined) items.push(
      { label: v === null ? "Show only empty" : "Show only this value", run: () => void narrow(id, props.conn.kind, { name: col, type }, v === null ? "is empty" : "=", v) },
      { label: v === null ? "Hide empty" : "Hide this value", run: () => void narrow(id, props.conn.kind, { name: col, type }, v === null ? "is not empty" : "≠", v) },
    );
    items.push("sep", { label: `Copy ${rowsWord} as CSV`, run: () => copyRows("csv", list) }, { label: `Copy ${rowsWord} as JSON`, run: () => copyRows("json", list) });
    if (props.conn.kind !== "mongo") items.push({ label: `Copy ${rowsWord} as INSERT`, run: () => copyRows("sql", list) });
    items.push("sep", { label: `Duplicate ${rowsWord}`, kbd: "D", disabled: locked, run: duplicate });
    if (n > 1) items.push({ label: `Set a value on ${rowsWord}…`, disabled: locked, run: () => setMany(list) });
    if (list.some((x) => x.added !== undefined || x.deleted || x.changed.size)) items.push({ label: `Take back changes to ${rowsWord}`, run: () => dropRows(id, list.map(at)) });
    items.push({ label: `${list.every((x) => x.deleted) ? "Keep" : "Delete"} ${rowsWord}`, kbd: "Delete", disabled: locked, run: () => remove(list) });
    openCtxMenu(e, items);
  };
  const setMany = (list = target()) => {
    const live = list.filter((r) => !r.deleted);
    if (!refuse() && live.length) openDialog(id, { t: "bulk", ats: live.map(at) });
  };
  const columnMenu = (e: MouseEvent, col: string) => {
    const table = w()?.obj;
    if (!table) return;
    const ro = schemaLock(props.conn);
    const items: CtxItem[] = [
      { label: "Filter…", run: () => openDialog(id, { t: "filter", col }) },
      { label: "Hide column", disabled: cols().length < 2, run: () => toggleColumn(id, col) },
      { label: "Copy name", run: () => copy(col) },
    ];
    if (ro !== "none" && table.kind === "table" && col !== "rowid") items.push(
      "sep",
      { label: "Edit column…", disabled: !!ro, run: () => openDialog(id, { t: "column", table, col }) },
      { label: "Add column…", disabled: !!ro, run: () => openDialog(id, { t: "column", table }) },
      { label: "Drop column…", disabled: !!ro || key().includes(col), run: () => openDialog(id, { t: "dropColumn", table, col }) },
    );
    openCtxMenu(e, items);
  };

  const p = () => w()?.page;
  const from = () => (w()?.offset ?? 0) + 1;
  const total = () => pendingTotal(w());
  const canUnlock = () => props.conn.readOnly && !isSheet(props.conn);
  const canKey = () => w()?.obj?.kind === "table" && !!struct() && !key().length && schemaLock(props.conn) === null && !struct()!.columns.some((c) => c.name === "id" || c.pk);

  return (
    <>
      <div class="db-filter">
        <span class="kw">{props.conn.kind === "mongo" ? "filter" : "WHERE"}</span>
        <input
          ref={filterEl}
          class="mono"
          value={filterText()}
          placeholder={props.conn.kind === "mongo" ? "a filter document, e.g. { \"status\": \"open\" } · Enter applies, Esc clears" : "a WHERE expression, e.g. status = 'open' · Enter applies, Esc clears"}
          onInput={(e) => setFilterText(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (isEnter(e)) { e.preventDefault(); setFilter(id, filterText()); gridEl.focus(); }
            if (e.key === "Escape") { e.preventDefault(); setFilterText(""); setFilter(id, ""); gridEl.focus(); }
          }}
        />
        <button class="db-ib" title="Build a filter" onClick={() => openDialog(id, { t: "filter", col: cols()[sel().c]?.name })}><Icon name="list-filter" size={13} /></button>
        <Show when={w()?.filter}><button class="db-ib" title="Clear the filter" onClick={() => setFilter(id, "")}><Icon name="x" size={13} /></button></Show>
        <Show when={lock()}>
          {(why) => <span class="db-pill ro"><Icon name="lock" size={10} />{why()}</span>}
        </Show>
        <Show when={canUnlock()}>
          <button class="db-btn" onClick={async () => { if (await ask(`${props.conn.name} is saved as read-only. Allow edits in this window until it closes?`)) void unlock(props.project, props.tab); }}>Allow edits here</button>
        </Show>
        <Show when={canKey()}>
          <button class="db-btn" onClick={() => openDialog(id, { t: "addKey", table: w()!.obj! })}>Add a primary key…</button>
        </Show>
        <Show when={lock() === null && key()[0] === "rowid"}>
          <span class="db-pill ro" title="No primary key: rows are found by rowid"><Icon name="key-round" size={10} />rowid</span>
        </Show>
      </div>
      <Show when={picked().size}>
        <div class="db-picked">
          <b>{picked().size} selected</b>
          <button class="db-btn db-del" disabled={lock() !== null} onClick={() => remove()}><Icon name={target().every((r) => r.deleted) ? "undo-2" : "trash-2"} size={12} />{target().every((r) => r.deleted) ? "Keep" : "Delete"}</button>
          <button class="db-btn" disabled={lock() !== null} onClick={duplicate}><Icon name="copy-plus" size={12} />Duplicate</button>
          <button class="db-btn" disabled={lock() !== null} onClick={() => setMany()}><Icon name="pencil" size={12} />Set value…</button>
          <button class="db-btn" onClick={() => copyRows("csv")}><Icon name="copy" size={12} />Copy as CSV</button>
          <span class="db-grow" />
          <button class="db-btn db-ghost" onClick={() => setPicked(id, [])}>Clear <Key k="Esc" /></button>
        </div>
      </Show>
      <div class="db-split">
        <div class="db-grid" ref={gridEl} tabindex="0" onPaste={(e) => {
          if (editing() || (e.target as Element).closest("input")) return;
          const text = e.clipboardData?.getData("text");
          if (text) { e.preventDefault(); paste(text); }
        }}>
          <Show when={w()?.pageError}>{(err) => <pre class="db-err">{err()}</pre>}</Show>
          <table>
            <thead>
              <tr>
                <th class="rn" title="Select every row (Ctrl+A)" onClick={tickAll}>#</th>
                <For each={cols()}>
                  {(c) => {
                    const ci = () => info(c.name);
                    return (
                      <th onClick={() => toggleSort(id, c.name)} onContextMenu={(e) => columnMenu(e, c.name)} title={ci()?.default ? `default ${ci()!.default}` : undefined}>
                        <div class="h">
                          <Show when={key().includes(c.name)}><Icon name="key-round" size={11} class="pk" /></Show>
                          {c.name}
                          <span class="t">{ci()?.type ?? c.type}</span>
                          <Show when={w()?.sort?.col === c.name}><span class="sort">{w()!.sort!.desc ? "▼" : "▲"}</span></Show>
                          <button class="db-ib db-more-b" title={`${c.name}: more`} onClick={(e) => { e.stopPropagation(); columnMenu(e, c.name); }}><Icon name="ellipsis" size={12} /></button>
                        </div>
                      </th>
                    );
                  }}
                </For>
              </tr>
            </thead>
            <tbody>
              {/* By position, so an edit redraws cells in place: rebuilt rows would swallow the click that ended it. */}
              <Index each={rows()}>
                {(r, ri) => (
                  <tr classList={{ "r-add": r().added !== undefined, "r-del": r().deleted, "r-pick": picked().has(r().key) }}>
                    <td class="rn" title="Click to select, Shift for a range" onMouseDown={(e) => e.shiftKey && e.preventDefault()} onClick={(e) => pickAt(e, ri)}>
                      <span class="no">{r().added !== undefined ? "+" : r().deleted ? "−" : from() + r().page!}</span>
                      <Show when={lock() === null}>
                        <button class="db-rowdel" tabindex="-1" title={r().deleted ? "Keep this row" : "Delete this row"} onClick={(e) => { e.stopPropagation(); remove([r()]); }}><Icon name={r().deleted ? "undo-2" : "trash-2"} size={12} /></button>
                      </Show>
                    </td>
                    <For each={cols()}>
                      {(c, ci) => {
                        const v = () => r().values[c.name] ?? null;
                        const isEd = () => editing()?.r === ri && editing()?.c === ci();
                        const num = () => typeof v() === "number" || /^(int|bigint|smallint|tinyint|mediumint|numeric|real|double|float|decimal|integer|long|double precision|money|oid)/i.test(info(c.name)?.type ?? c.type);
                        const blank = () => (info(c.name)?.default != null || key().includes(c.name) ? "default" : info(c.name)?.nullable === false ? "required" : "");
                        return (
                          <td
                            data-r={ri}
                            data-c={ci()}
                            classList={{
                              sel: sel().r === ri && sel().c === ci(),
                              mod: r().added === undefined && r().changed.has(c.name),
                              nul: v() === null,
                              num: num() && v() !== null,
                              editing: isEd(),
                            }}
                            title={r().added === undefined && r().changed.has(c.name) ? `was: ${cellText(rowObj(allCols(), w()!.page!.rows[r().page!])[c.name] ?? null)}` : undefined}
                            onMouseDown={(e) => e.shiftKey && e.preventDefault()}
                            onClick={(e) => {
                              if (isEd()) return;
                              if (e.shiftKey || e.ctrlKey || e.metaKey) return pickAt(e, ri);
                              setSelCell(id, ri, ci());
                              if (picked().size) setPicked(id, []);
                              anchor = ri;
                              if ((e.target as Element).closest(".chip")) openNested();
                            }}
                            onDblClick={() => { if (!isEd()) { setSelCell(id, ri, ci()); startEdit(); } }}
                            onContextMenu={(e) => { if (!isEd()) cellMenu(e, ri, ci()); }}
                          >
                            <Show when={isEd()} fallback={
                              <>
                                <Show when={isNested(v())} fallback={<>{v() === null ? (r().added !== undefined ? blank() : "NULL") : cellText(v())}</>}>
                                  <span class="chip">{Array.isArray(v()) ? `[…] ${(v() as unknown[]).length}` : `{…} ${Object.keys(v() as object).length}`}</span>{" "}
                                  <span class="muted">{JSON.stringify(v()).slice(0, 60)}</span>
                                </Show>
                                <Show when={v() !== null && fkOf(c.name)}>
                                  {(f) => <button class="db-fk" tabindex="-1" title={`Open its ${f().table} row`} onClick={(e) => { e.stopPropagation(); openFk(f(), r()); }}><Icon name="arrow-up-right" size={11} /></button>}
                                </Show>
                              </>
                            }>
                              <CellInput value={editText(v())} placeholder={info(c.name)?.nullable === false ? "" : "NULL"} onDone={(t) => (t === null ? (setEditing(null), gridEl.focus()) : commit(t))}
                                onTab={(t, back) => { commit(t); move(0, back ? -1 : 1); startEdit(); }} />
                            </Show>
                          </td>
                        );
                      }}
                    </For>
                  </tr>
                )}
              </Index>
            </tbody>
          </table>
          <Show when={p() && !rows().length}>
            <div class="db-dim center">{w()?.filter ? "No rows match the filter." : "Empty."}</div>
          </Show>
        </div>
        <Show when={w()?.doc}>
          {(d) => (
            <div class="db-doc">
              <div class="db-doc-h"><Icon name="braces" size={13} /><b>{d().col}</b><span class="db-grow" /><button class="db-ib" onClick={() => setDoc(id, undefined)}><Icon name="x" size={13} /></button></div>
              <pre>{JSON.stringify(d().v, null, 2)}</pre>
            </div>
          )}
        </Show>
        {/* Nothing to list and nothing that can be edited: the grid takes the room. */}
        <Show when={w() && !trayOff() && (total() || w()?.applyError || lock() === null)}>
          <ChangesTray tabId={id} conn={props.conn} win={w()!} sql={traySql()} onSql={setTraySql} onHide={() => setTrayOff(true)} />
        </Show>
      </div>
      <div class="db-status">
        <Show when={p()} fallback={<span>{w()?.loading ? "loading…" : ""}</span>}>
          <span>{p()!.total != null ? `${p()!.total!.toLocaleString()} ${props.conn.kind === "mongo" ? "documents" : "rows"}${w()?.filter ? " matching" : ""}` : `${p()!.rows.length}${p()!.more ? "+" : ""} ${w()?.filter ? "matching" : "rows"}`}</span>
          <span>·</span>
          <span>showing {p()!.rows.length ? from() : 0}–{(w()?.offset ?? 0) + p()!.rows.length}</span>
          <Show when={w()?.loading}><span>· loading…</span></Show>
        </Show>
        <span class="db-grow" />
        <Show when={trayOff()}><button class="db-btn" classList={{ "db-pri": !!total(), "db-ghost": !total() }} onClick={() => setTrayOff(false)}>{total() ? `${total().toLocaleString()} pending` : "Show changes"}</button></Show>
        <span class="mono">{cols()[sel().c]?.name}</span>
        <button class="db-ib" title="Previous page ([)" disabled={!w()?.offset} onClick={() => turnPage(id, -1)}><Icon name="chevron-left" size={13} /></button>
        <span>page {Math.floor((w()?.offset ?? 0) / 500) + 1}{p()?.total ? ` / ${Math.max(1, Math.ceil(p()!.total! / 500)).toLocaleString()}` : ""}</span>
        <button class="db-ib" title="Next page (])" disabled={!p()?.more} onClick={() => turnPage(id, 1)}><Icon name="chevron-right" size={13} /></button>
      </div>
    </>
  );
}

function CellInput(props: { value: string; placeholder: string; onDone: (text: string | null) => void; onTab: (text: string, back: boolean) => void }): JSX.Element {
  let el!: HTMLInputElement;
  let done = false;
  const finish = (t: string | null) => { if (!done) { done = true; props.onDone(t); } };
  onMount(() => { el.focus(); el.select(); });
  return (
    <input
      ref={el}
      value={props.value}
      placeholder={props.placeholder}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (isEnter(e)) { e.preventDefault(); finish(el.value); }
        if (e.key === "Escape") { e.preventDefault(); finish(null); }
        if (e.key === "Tab") { e.preventDefault(); done = true; props.onTab(el.value, e.shiftKey); }
      }}
      onBlur={() => finish(el.value)}
    />
  );
}

// ── Review ──────────────────────────────────────────────────────────

function Review(props: { tabId: string; conn: DbConn; review: NonNullable<Win["review"]> }): JSX.Element {
  const [busy, setBusy] = createSignal(false);
  let goEl!: HTMLButtonElement;
  let scrimEl: HTMLDivElement | undefined;
  useWindowModal(() => scrimEl);
  onMount(() => goEl.focus());
  const prod = () => props.conn.tag === "prod";
  const sheet = () => isSheet(props.conn);
  const go = async () => { setBusy(true); await apply(props.conn, props.tabId); setBusy(false); };
  return (
    <div class="db-scrim" ref={scrimEl} onClick={(e) => e.target === e.currentTarget && closeReview(props.tabId)} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); closeReview(props.tabId); } }}>
      <div class="db-dlg" role="dialog" aria-label="Review changes">
        <div class="db-dlg-h"><Icon name="check" size={14} /><b class="db-grow">Review {props.review.steps.length} {props.review.steps.length === 1 ? "change" : "changes"}</b><button class="db-ib" onClick={() => closeReview(props.tabId)}><Icon name="x" size={13} /></button></div>
        <div class="db-dlg-b">
          <Show when={prod()}>
            <div class="db-prodwarn"><Icon name="triangle-alert" size={14} /><div><b>This Connection is tagged prod.</b> These run against {props.conn.name}{props.conn.kind === "mongo" || props.review.note ? ", in order." : " in one transaction."}</div></div>
          </Show>
          <Show when={props.review.note}>{(n) => <div class="db-hint warn" role="note"><Icon name="triangle-alert" size={12} /> {n()}</div>}</Show>
          <pre class="db-stmts">{props.review.text.join("\n")}</pre>
          <div class="muted small">
            {sheet()
              ? `Applying rewrites ${props.conn.name} with its own delimiter and line endings; rows and cells you didn't change are written as they were. If the file changed on disk since it was loaded, nothing is written.`
              : props.conn.kind === "mongo"
              ? "Each update also matches the old values. If a document changed since it was loaded, it stops there; the changes before it stay written (a transaction needs a replica set)."
              : props.review.note
              ? "Each UPDATE also matches the cell's old value. If a row changed since it was loaded, it stops there."
              : "Each UPDATE also matches the cell's old value. If a row changed since it was loaded, nothing is written."}
          </div>
        </div>
        <div class="db-dlg-f">
          <button class="db-btn db-ghost" onClick={() => { navigator.clipboard?.writeText(props.review.text.join("\n")); flash("copied"); }}><Icon name="copy" size={13} />Copy</button>
          <span class="db-grow" />
          <button class="db-btn" onClick={() => closeReview(props.tabId)}>Cancel</button>
          <button ref={goEl} class="db-btn" classList={{ "db-pri": !prod(), "db-danger": prod() }} disabled={busy()} onClick={go}>{prod() ? "Apply to prod" : "Apply"}</button>
        </div>
      </div>
    </div>
  );
}

// ── Query ───────────────────────────────────────────────────────────

const STARTER: Record<DbKind, (obj?: string) => string> = {
  postgres: (o) => `-- ${ctrlName}+Enter runs, Esc cancels\nSELECT *\n  FROM ${o ?? "users"}\n LIMIT 100;\n`,
  mysql: (o) => `-- ${ctrlName}+Enter runs, Esc cancels\nSELECT *\n  FROM ${o ?? "information_schema.TABLES"}\n LIMIT 100;\n`,
  sqlite: (o) => `-- ${ctrlName}+Enter runs, Esc cancels\nSELECT *\n  FROM ${o ?? "sqlite_master"}\n LIMIT 100;\n`,
  mongo: (o) => `{\n  "find": "${o ?? "collection"}",\n  "filter": {},\n  "limit": 50\n}\n`,
};

function QueryView(props: { project: Project; tabId: string; conn: DbConn; win: Win | undefined; focused: boolean }): JSX.Element {
  const id = props.tabId;
  const w = () => props.win;
  let host!: HTMLDivElement;
  let view: EditorView | undefined;
  /** Asking a name: for the first save of a new query, or Save as. */
  const [naming, setNaming] = createSignal(false);
  const saved = () => savedById(props.project, w()?.savedId);
  const save = () => {
    if (saved()) void saveQuery(props.project, id, props.conn.id);
    else setNaming(true);
  };
  const lang = new Compartment();
  const kind = props.conn.kind;
  const home = () => homeGroup(props.conn, w());
  /** A table as the Query view writes it: bare in its home group, `group.name` elsewhere. */
  const qname = (o?: { group: string; name: string }) => {
    if (!o) return undefined;
    if (kind === "mongo") return o.name;
    const name = sqlName(o.name, kind);
    return home() === undefined || o.group === home() ? name : `${sqlName(o.group, kind)}.${name}`;
  };

  const language = () => {
    if (kind === "mongo") return json();
    const schema: Record<string, string[]> = {};
    for (const g of w()?.groups ?? []) for (const o of g.objects) {
      const s = w()?.structs[`${g.name}.${o.name}`];
      schema[home() !== undefined && g.name !== home() ? `${g.name}.${o.name}` : o.name] = s?.columns.map((c) => c.name) ?? [];
    }
    const dialect = kind === "postgres" ? PostgreSQL : kind === "mysql" ? (isMaria(props.conn) ? MariaSQL : MySQL) : SQLite;
    return sql({ dialect, schema, upperCaseKeywords: true });
  };

  const run = async () => {
    if (!view) return;
    const sel = view.state.selection.main;
    const text = sel.empty ? view.state.doc.toString() : view.state.sliceDoc(sel.from, sel.to);
    await runChecked(id, props.conn, text);
  };

  onMount(() => {
    const doc = w()?.query || STARTER[props.conn.kind](qname(w()?.obj));
    view = new EditorView({
      parent: host,
      root: viewOf(host).document,
      state: EditorState.create({
        doc,
        extensions: [
          lineNumbers(), history(), drawSelection(), highlightActiveLine(), bracketMatching(), closeBrackets(), autocompletion({ activateOnTyping: true }),
          syntaxHighlighting(highlight), theme, lang.of(language()),
          keymap.of([
            { key: "Mod-Enter", run: () => (run(), true), preventDefault: true },
            { key: "Mod-s", run: () => (save(), true), preventDefault: true },
            { key: "Escape", run: () => (w()?.running ? (cancelQuery(id), true) : false) },
            ...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, ...completionKeymap,
          ]),
          EditorView.updateListener.of((u) => { if (u.docChanged) setQuery(id, u.state.doc.toString()); }),
        ],
      }),
    });
    if (!w()?.query) setStarter(id, doc);
    if (props.focused) view.focus();
  });
  onCleanup(() => view?.destroy());
  // A Saved Query opened from the tree replaces the text.
  createEffect(on(() => w()?.queryRev, () => {
    const text = w()?.query ?? "";
    if (!view || view.state.doc.toString() === text) return;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: 0 } });
    view.focus();
  }, { defer: true }));
  createEffect(on(() => [w()?.groups, Object.keys(w()?.structs ?? {}).length, isMaria(props.conn)], () => view?.dispatch({ effects: lang.reconfigure(language()) }), { defer: true }));
  createEffect(() => { if (props.focused) requestAnimationFrame(() => view?.focus()); });

  return (
    <div class="db-qv">
      <div class="db-ed" ref={host} />
      <div class="db-qbar">
        <button class="db-btn db-pri" disabled={w()?.running} onClick={run}><Icon name="play" size={12} />Run <KeyText text="Mod+Enter" /></button>
        <Show when={naming()} fallback={
          <>
            <button class="db-btn" title={saved() ? `Save over ${saved()!.name}` : "Save as a new Saved Query"} onClick={save}><Icon name="save" size={12} />Save <KeyText text="Mod+S" /></button>
            <Show when={saved()}><button class="db-btn db-ghost" onClick={() => setNaming(true)}>Save as…</button></Show>
          </>
        }>
          <NameBox
            initial={saved() ? `${saved()!.name} copy` : ""}
            onDone={(name) => {
              setNaming(false);
              if (name) void saveQuery(props.project, id, props.conn.id, name);
              view?.focus();
            }}
          />
        </Show>
        <span class="db-grow" />
        <span class="muted small" title={isSheet(props.conn) ? `Queries run on a copy of ${props.conn.name} in memory: what they change isn't saved. Edit cells in Data to change the file.` : undefined}>
          {isSheet(props.conn) ? "SQLite · in-memory copy, not saved" : props.conn.kind === "mongo" ? "a runCommand document · EJSON" : kind === "postgres" ? "PostgreSQL · timeout 30 s" : kind === "mysql" ? `${isMaria(props.conn) ? "MariaDB" : "MySQL"} · timeout 30 s` : "SQLite"}
        </span>
      </div>
      <ResultPane project={props.project} tabId={id} win={w()} />
    </div>
  );
}

/** The Query Result: its status, sets and Export over the grid. The Query view shows it under the
 *  editor; the Data view shows it after Run (`source: "query"`), with a way back to the table. */
function ResultPane(props: { project: Project; tabId: string; win: Win | undefined; inData?: boolean; tableLabel?: string }): JSX.Element {
  const id = props.tabId;
  const w = () => props.win;
  const sets = () => w()?.results ?? [];
  const cur = () => sets()[w()?.resTab ?? 0];
  const saved = () => savedById(props.project, w()?.savedId);
  const rowsText = (s: ResultSet) =>
    s.rows.length < s.total ? `${s.rows.length.toLocaleString()} of ${s.total.toLocaleString()}${s.more ? "+" : ""} rows` : `${s.total.toLocaleString()}${s.more ? "+" : ""} rows`;
  return (
    <div class="db-res">
      <div class="db-resbar">
        <Show when={props.inData}>
          <span class="db-pill ro"><Icon name="file-code" size={11} />{saved()?.name ?? "Query result"}</span>
          <button class="db-btn db-ghost" onClick={() => setView(id, "query")}><Icon name="pencil" size={12} />Edit query</button>
        </Show>
        <Show when={w()?.running}>
          <button class="db-btn" onClick={() => cancelQuery(id)}>Cancel <Key k="Esc" /></button>
          <span class="muted"><Icon name="loader" size={12} class="spin" /> running…</span>
        </Show>
        <Show when={!w()?.running && cur()}>
          {(s) => <span class="muted">{s().affected != null && !s().columns.length ? `${s().affected} affected` : rowsText(s())} · {s().ms} ms</span>}
        </Show>
        <span class="db-grow" />
        <Show when={sets().length > 1}>
          <div class="db-views">
            <For each={sets()}>{(_, i) => <button classList={{ on: (w()?.resTab ?? 0) === i() }} onClick={() => setResTab(id, i())}>{i() + 1}</button>}</For>
          </div>
        </Show>
        <Show when={cur()}>
          {(s) => <ExportMenu tabId={id} set={s()} name={saved()?.name ?? w()?.obj?.name ?? "query"} disabled={!!w()?.running || !s().columns.length} />}
        </Show>
        <Show when={props.inData && props.tableLabel}>
          <button class="db-btn" onClick={() => showTable(id)}><Icon name="table-2" size={12} />Back to {props.tableLabel}</button>
        </Show>
      </div>
      <Show when={w()?.runError}>{(e) => <pre class="db-err">{e()}</pre>}</Show>
      <Show when={!w()?.runError && cur()} fallback={<Show when={!w()?.runError && !w()?.running}><div class="db-dim center">Results show here. Run part of the text by selecting it.</div></Show>}>
        {(s) => <ResultGrid set={s()} paging={!!w()?.paging} onMore={() => moreRows(id)} />}
      </Show>
    </div>
  );
}

let menuSeq = 0;
/** Native focusgroup gives a menu its arrow keys and roles; elsewhere they're added here. */
const nativeFocusgroup = "focusGroup" in HTMLElement.prototype;
const anchored = typeof CSS !== "undefined" && CSS.supports("position-area: block-end");

/** Export CSV: a popover menu under its button (design/query-save-export.html, variant A). The
 *  button opens it with `popovertarget`, so the browser toggles it, light-dismisses it and puts
 *  focus back; CSS anchor positioning places it, or script where that's missing. */
function ExportMenu(props: { tabId: string; set: ResultSet; name: string; disabled: boolean }): JSX.Element {
  const menuId = `db-export-${++menuSeq}`;
  let trigger!: HTMLButtonElement;
  let menu!: HTMLDivElement;
  /** Opened from the keyboard: focus goes to the first item. */
  let enter = false;
  const items = () => [...menu.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  const loaded = () => props.set.rows.length;

  const onToggle = (e: ToggleEvent) => {
    const open = e.newState === "open";
    trigger.setAttribute("aria-expanded", String(open));
    if (!open) return;
    // Below the button, right edges lined up, by script where CSS anchor positioning is missing.
    if (!anchored) placeNear(menu, trigger, "below-end", 4);
    if (enter) items()[0]?.focus();
    enter = false;
  };
  const act = (run: () => void) => {
    menu.hidePopover();
    trigger.focus();
    run();
  };
  const onMenuKey = (e: KeyboardEvent) => {
    if (nativeFocusgroup || !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const list = items();
    const i = list.indexOf(activeElement() as HTMLButtonElement);
    const next = e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : (i + (e.key === "ArrowUp" ? -1 : 1) + list.length) % list.length;
    e.preventDefault();
    list[next]?.focus({ preventScroll: true });
  };
  const fg = { focusgroup: "menu nomemory" } as Record<string, string>;
  const item = { role: nativeFocusgroup ? undefined : ("menuitem" as const) };
  return (
    <>
      <button
        ref={trigger}
        class="db-btn"
        type="button"
        aria-haspopup="menu"
        aria-expanded="false"
        disabled={props.disabled}
        {...({ popovertarget: menuId } as Record<string, string>)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") enter = true;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            if (menu.matches(":popover-open")) items()[0]?.focus();
            else { enter = true; trigger.click(); }
          }
        }}
      >
        <Icon name="download" size={12} />Export CSV<Icon name="chevron-down" size={12} />
      </button>
      <div ref={menu} id={menuId} class="db-menu" {...({ popover: "auto" } as Record<string, string>)} onToggle={onToggle}>
        <div {...fg} role={nativeFocusgroup ? undefined : "menu"} aria-label="Export CSV" onKeyDown={onMenuKey}>
          <button type="button" {...item} onClick={() => act(() => void exportCsv(props.tabId, "all", props.name))}>
            <Icon name="file-down" size={13} />
            <span>All {props.set.total.toLocaleString()} rows{props.set.more ? " kept" : ""}…<span class="d">Every row the query returned, to a .csv you pick.</span></span>
          </button>
          <button type="button" {...item} disabled={loaded() >= props.set.total} onClick={() => act(() => void exportCsv(props.tabId, "loaded", props.name))}>
            <Icon name="file-down" size={13} />
            <span>The {loaded().toLocaleString()} loaded rows…<span class="d">Exactly what the grid holds now.</span></span>
          </button>
          <hr />
          <button type="button" {...item} onClick={() => act(() => void copyCsv(props.tabId))}>
            <Icon name="copy" size={13} />
            <span>Copy loaded rows as CSV<span class="d">With a header row, for pasting.</span></span>
          </button>
        </div>
      </div>
    </>
  );
}

/** A name field (in place of the Save buttons, or of a Saved Query's name in the tree): Enter
 *  takes it, Escape or leaving it cancels. */
function NameBox(props: { initial: string; placeholder?: string; onDone: (name: string | null) => void }): JSX.Element {
  let done = false;
  const finish = (name: string | null) => {
    if (done) return;
    done = true;
    props.onDone(name?.trim() || null);
  };
  return (
    <input
      class="db-name"
      value={props.initial}
      placeholder={props.placeholder ?? "Name this query, then Enter"}
      ref={(el) => requestAnimationFrame(() => { el.focus(); el.select(); })}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (isEnter(e)) { e.preventDefault(); finish(e.currentTarget.value); }
        if (e.key === "Escape") { e.preventDefault(); finish(null); }
      }}
      onBlur={() => finish(null)}
    />
  );
}

/** Rows a page at a time: when the end of the grid comes near, the Session is asked for the next ones. */
function ResultGrid(props: { set: ResultSet; paging: boolean; onMore: () => void }): JSX.Element {
  const left = () => props.set.total - props.set.rows.length;
  let grid!: HTMLDivElement;
  /** Watches the row under the grid: in view (or 240px from it) means load more. */
  const watchEnd = (end: HTMLElement) => {
    const io = new IntersectionObserver((seen) => { if (seen.some((s) => s.isIntersecting)) props.onMore(); }, { root: grid, rootMargin: "0px 0px 240px 0px" });
    io.observe(end);
    onCleanup(() => io.disconnect());
  };
  // A page that arrives with the end still in view asks for the next one.
  createEffect(on(() => props.set.rows.length, () => {
    const end = grid?.querySelector<HTMLElement>(".db-more");
    if (end && !props.paging && left() > 0 && end.getBoundingClientRect().top < grid.getBoundingClientRect().bottom + 240) props.onMore();
  }, { defer: true }));
  return (
    <Show when={props.set.columns.length} fallback={<div class="db-msg ok mono">{props.set.affected ?? 0} rows affected</div>}>
      <div class="db-grid" ref={grid}>
        <table>
          <thead><tr><th class="rn">#</th><For each={props.set.columns}>{(c) => <th><div class="h">{c.name} <span class="t">{c.type}</span></div></th>}</For></tr></thead>
          <tbody>
            <For each={props.set.rows}>
              {(r, i) => (
                <tr>
                  <td class="rn">{i() + 1}</td>
                  <For each={r}>{(v) => <td classList={{ nul: v === null, num: typeof v === "number" }}>{cellText(v)}</td>}</For>
                </tr>
              )}
            </For>
          </tbody>
        </table>
        <Show when={left() > 0}>
          <div class="db-dim center db-more" ref={watchEnd}>
            <Show when={!props.paging} fallback={<><Icon name="loader" size={12} class="spin" /> loading…</>}>
              {left().toLocaleString()} more <button class="db-btn db-ghost" onClick={props.onMore}>Load the next {Math.min(500, left()).toLocaleString()}</button>
            </Show>
          </div>
        </Show>
        <Show when={left() <= 0 && props.set.more}>
          <div class="db-dim center">Stopped at {props.set.total.toLocaleString()} rows: a query keeps at most 256 MB of results. Narrow it with WHERE or LIMIT to see the rest.</div>
        </Show>
      </div>
    </Show>
  );
}

// ── Structure ───────────────────────────────────────────────────────

function StructureView(props: { tabId: string; conn: DbConn; win: Win | undefined }): JSX.Element {
  const s = () => structOf(props.win);
  const mongo = () => props.conn.kind === "mongo";
  const table = () => props.win?.obj;
  const can = () => schemaLock(props.conn) === null && table()?.kind === "table";
  const open = (d: { t: "column"; col?: string } | { t: "dropColumn"; col: string } | { t: "index" } | { t: "dropIndex"; name: string }) => openDialog(props.tabId, { ...d, table: table()! } as Parameters<typeof openDialog>[1]);
  const go = (group: string, name: string) => void openObj(props.tabId, { group, name, kind: "table" });
  const isKey = (name: string, def: string) => /primary key/i.test(def) || name.endsWith("_pkey") || name.startsWith("sqlite_autoindex");
  return (
    <div class="db-sv">
      <Show when={s()} fallback={<div class="db-dim">loading…</div>}>
        {(st) => (
          <>
            <h4 class="db-row">{mongo() ? "Fields (sampled)" : "Columns"} · {st().columns.length}<span class="db-grow" /><Show when={can()}><button class="db-btn" onClick={() => open({ t: "column" })}><Icon name="plus" size={12} />Column</button></Show></h4>
            <table>
              <thead><tr><th>Name</th><th>Type</th><th>Null</th><th>Key</th><th>Default</th><Show when={can()}><th /></Show></tr></thead>
              <tbody>
                <For each={st().columns}>
                  {(c) => (
                    <tr>
                      <td class="mono">{c.name}</td>
                      <td class="mono muted">{c.type}</td>
                      <td>{c.pk ? "" : c.nullable ? "yes" : "no"}</td>
                      <td>{st().key.includes(c.name) ? <span class="pk">{c.name === "rowid" ? "rowid" : "PK"}</span> : ""}</td>
                      <td class="mono muted">{c.default ?? ""}</td>
                      <Show when={can()}>
                        <td class="act">
                          <button class="db-ib" title={`Edit ${c.name}`} onClick={() => open({ t: "column", col: c.name })}><Icon name="pencil" size={12} /></button>
                          <button class="db-ib" title={c.pk ? "The primary key can't be dropped here" : `Drop ${c.name}`} disabled={c.pk} onClick={() => open({ t: "dropColumn", col: c.name })}><Icon name="trash-2" size={12} /></button>
                        </td>
                      </Show>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
            <h4 class="db-row">Indexes · {st().indexes.length}<span class="db-grow" /><Show when={can()}><button class="db-btn" onClick={() => open({ t: "index" })}><Icon name="plus" size={12} />Index</button></Show></h4>
            <Show when={st().indexes.length} fallback={<div class="muted">None</div>}>
              <table><tbody><For each={st().indexes}>{(i) => (
                <tr>
                  <td class="mono">{i.name}</td><td class="mono muted">{i.def}</td>
                  <Show when={can()}><td class="act"><button class="db-ib" title={isKey(i.name, i.def) ? "Belongs to a key" : `Drop ${i.name}`} disabled={isKey(i.name, i.def)} onClick={() => open({ t: "dropIndex", name: i.name })}><Icon name="trash-2" size={12} /></button></td></Show>
                </tr>
              )}</For></tbody></table>
            </Show>
            <Show when={!mongo()}>
              <h4>Foreign keys · {st().fks.length}</h4>
              <Show when={st().fks.length} fallback={<div class="muted">None</div>}>
                <table><tbody><For each={st().fks}>{(f) => <tr><td class="mono">{f.name}</td><td class="mono muted">{f.def}</td><td class="act"><button class="db-ib" title={`Open ${f.table}`} onClick={() => go(f.group, f.table)}><Icon name="arrow-up-right" size={12} /></button></td></tr>}</For></tbody></table>
              </Show>
              <Show when={st().refs.length}>
                <h4>Referenced by · {st().refs.length}</h4>
                <table><tbody><For each={st().refs}>{(f) => <tr><td class="mono">{f.table}.{f.cols.join(", ")}</td><td class="mono muted">ON DELETE {f.onDelete}</td><td class="act"><button class="db-ib" title={`Open ${f.table}`} onClick={() => go(f.group, f.table)}><Icon name="arrow-up-right" size={12} /></button></td></tr>}</For></tbody></table>
              </Show>
            </Show>
            <h4 class="db-row">{mongo() ? "Shape" : "Definition"}<span class="db-grow" /><button class="db-btn db-ghost" onClick={() => copy(st().ddl)}><Icon name="copy" size={12} />Copy</button></h4>
            <pre class="db-ddl">{st().ddl}</pre>
          </>
        )}
      </Show>
    </div>
  );
}

/** Plain 1 / 2 / 3 switch views while the window is focused and not typing. */
function dbViewKey(tabId: string, e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (e.ctrlKey || e.metaKey || e.altKey || t?.closest("input, textarea, select, .cm-editor")) return false;
  const v = ({ "1": "data", "2": "query", "3": "structure" } as const)[e.key as "1"];
  if (!v || !wins[tabId] || wins[tabId].review || wins[tabId].dialog) return false;
  setView(tabId, v);
  return true;
}
