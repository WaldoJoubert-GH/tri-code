// The Database Window's dialogs: filtering, a long value, one value on many rows, importing a CSV,
// and table and column changes. The last show the statements (ddl.ts) as the form is filled, and
// run them at once: unlike rows, they aren't staged.

import { For, Index, Match, Show, Switch, createMemo, createSignal, createUniqueId, onMount, type JSX } from "solid-js";
import { createStore } from "solid-js/store";
import { Icon } from "../../shared/ui/lucide";
import { flash } from "../../shared/ui/ui";
import { useWindowModal } from "../../shared/ui/windowModal";
import { parseCsv } from "../../shared/text/csv";
import { type At, type DbConn, type Dialog, type Sel, type Win, addRows, changeSchema, isMaria, narrow, objKey, openDialog, rowAt, setCells, structOf } from "./db";
import { type Cell, FILTER_OPS, type FilterOp, editText, isNested, parseInput, pendingCount } from "./dbsql";
import {
  type ColSpec, type SqlKind, type TableRef, TYPES, addColumn, addIndex, addKey, changeColumn, copyTable, createTable, defaultText, dropColumn, dropIndex, dropTable, emptyTable, isMade, renameTable,
} from "./ddl";

type Props = { tabId: string; conn: DbConn; win: Win };
type Of<T extends Dialog["t"]> = T extends "rename" | "copy" | "empty" | "drop" | "addKey" ? { t: T; table: Sel } : Extract<Dialog, { t: T }>;

export function Dialogs(props: Props & { dialog: Dialog }): JSX.Element {
  const is = <T extends Dialog["t"]>(...t: T[]) => ((t as string[]).includes(props.dialog.t) ? (props.dialog as Of<T>) : undefined);
  const base = { get tabId() { return props.tabId; }, get conn() { return props.conn; }, get win() { return props.win; } };
  return (
    <Switch>
      <Match when={is("filter")}>{(d) => <FilterDialog {...base} col={d().col} />}</Match>
      <Match when={is("cell")}>{(d) => <CellDialog {...base} at={d().at} col={d().col} />}</Match>
      <Match when={is("bulk")}>{(d) => <BulkDialog {...base} ats={d().ats} />}</Match>
      <Match when={is("import")}><ImportDialog {...base} /></Match>
      <Match when={is("newTable")}>{(d) => <NewTable {...base} group={d().group} />}</Match>
      <Match when={is("column")}>{(d) => <ColumnDialog {...base} table={d().table} col={d().col} />}</Match>
      <Match when={is("index")}>{(d) => <IndexDialog {...base} table={d().table} />}</Match>
      <Match when={is("rename", "copy")}>{(d) => <NameDialog {...base} table={d().table} copy={d().t === "copy"} />}</Match>
      <Match when={is("empty", "drop")}>{(d) => <WipeDialog {...base} table={d().table} drop={d().t === "drop"} />}</Match>
      <Match when={is("dropColumn")}>
        {(d) => (
          <SchemaShell {...base} title={`Drop column ${d().col}?`} ok="Drop column" danger table={d().table} sql={dropColumn(ref(props.conn, d().table), d().col)}>
            <div>Its values in every row of {d().table.name} are lost. This can't be undone.</div>
          </SchemaShell>
        )}
      </Match>
      <Match when={is("dropIndex")}>
        {(d) => (
          <SchemaShell {...base} title={`Drop index ${d().name}?`} ok="Drop index" danger table={d().table} sql={dropIndex(ref(props.conn, d().table), d().name)}>
            <div>No rows are lost. Queries that used it may get slower.</div>
          </SchemaShell>
        )}
      </Match>
      <Match when={is("addKey")}>
        {(d) => (
          <SchemaShell {...base} title={`Add a primary key to ${d().table.name}`} ok="Add primary key" table={d().table} sql={addKey(ref(props.conn, d().table))}>
            <div>Adds an <code>id</code> column, numbered for the rows already there. After that its rows can be edited and deleted.</div>
          </SchemaShell>
        )}
      </Match>
    </Switch>
  );
}

const ref = (conn: DbConn, s: { group: string; name: string }): TableRef => ({ kind: conn.kind as SqlKind, group: s.group, name: s.name });
const columnsOf = (w: Win) => (structOf(w)?.columns ?? w.page?.columns ?? []).filter((c) => c.name !== "rowid");
const infoOf = (w: Win, col: string) => structOf(w)?.columns.find((c) => c.name === col);
/** Typed text as the column's value. */
const valueOf = (conn: DbConn, w: Win, col: string, text: string, was: Cell = null) => {
  const c = infoOf(w, col);
  return parseInput(conn.kind, text, was, c?.type ?? w.page?.columns.find((x) => x.name === col)?.type ?? "", c?.nullable ?? true);
};

/** The dialog's frame. `why` says what is missing, and holds the button back. */
function Shell(props: { tabId: string; title: string; ok: string; why?: string; danger?: boolean; busy?: boolean; onGo: () => void; children: JSX.Element }): JSX.Element {
  let scrim: HTMLDivElement | undefined;
  let form!: HTMLFormElement;
  useWindowModal(() => scrim);
  const close = () => openDialog(props.tabId, undefined);
  const titleId = createUniqueId();
  onMount(() => (form.querySelector<HTMLElement>("[data-first]") ?? form.querySelector<HTMLElement>(".db-dlg-f button"))?.focus());
  return (
    <div class="db-scrim" ref={scrim} onClick={(e) => e.target === e.currentTarget && !props.busy && close()} onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } }}>
      <form class="db-dlg" role="dialog" aria-modal="true" aria-labelledby={titleId} ref={form} onSubmit={(e) => { e.preventDefault(); if (!props.why && !props.busy) props.onGo(); }}>
        <div class="db-dlg-h"><b class="db-grow" id={titleId}>{props.title}</b><button type="button" class="db-ib" title="Close" onClick={close}><Icon name="x" size={13} /></button></div>
        <div class="db-dlg-b">{props.children}</div>
        <div class="db-dlg-f">
          <span class="db-grow muted small">{props.why}</span>
          <button type="button" class="db-btn" onClick={close}>Cancel</button>
          <button type="submit" class="db-btn" classList={{ "db-pri": !props.danger, "db-danger": props.danger }} disabled={!!props.why || props.busy}>
            <Show when={props.busy}><Icon name="loader" size={12} class="spin" /></Show>{props.ok}
          </button>
        </div>
      </form>
    </div>
  );
}

/** A dialog that runs statements at once. A table with Pending Edits waits: they were made against
 *  the columns it has now. */
function SchemaShell(props: Props & { title: string; ok: string; sql: string[]; why?: string; danger?: boolean; table?: { group: string; name: string }; then?: Sel; children: JSX.Element }): JSX.Element {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const prod = () => props.conn.tag === "prod";
  const held = () => (props.table && pendingCount(props.win.pending[objKey(props.table)]) ? `Apply or discard the changes to ${props.table.name} first` : undefined);
  const go = async () => {
    setBusy(true);
    setError("");
    try {
      await changeSchema(props.conn, props.tabId, props.sql, props.then);
      flash("done");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  return (
    <Shell tabId={props.tabId} title={props.title} ok={props.ok} why={held() ?? props.why} danger={props.danger || prod()} busy={busy()} onGo={go}>
      <Show when={prod()}>
        <div class="db-prodwarn"><Icon name="triangle-alert" size={14} /><div><b>This Connection is tagged prod.</b> This runs against {props.conn.name}.</div></div>
      </Show>
      {props.children}
      <pre class="db-stmts">{props.sql.length ? props.sql.map((s) => s + ";").join("\n") : "-- nothing changed yet"}</pre>
      <Show when={error()}><div class="db-err" role="alert">{error()}</div></Show>
    </Shell>
  );
}

const Field = (props: { label: string; children: JSX.Element }) => <label class="db-field"><span>{props.label}</span>{props.children}</label>;

function TypeInput(props: { conn: DbConn; value: string; onInput: (v: string) => void; label?: string }): JSX.Element {
  const id = createUniqueId();
  return (
    <>
      <input class="mono" list={id} value={props.value} aria-label={props.label} onInput={(e) => props.onInput(e.currentTarget.value)} />
      <datalist id={id}><For each={TYPES[props.conn.kind as SqlKind]}>{(t) => <option value={t} />}</For></datalist>
    </>
  );
}

// ── rows ────────────────────────────────────────────────────────────

function FilterDialog(props: Props & { col?: string }): JSX.Element {
  const cols = () => columnsOf(props.win);
  const [col, setCol] = createSignal(props.col ?? cols()[0]?.name ?? "");
  const [op, setOp] = createSignal<FilterOp>("=");
  const [text, setText] = createSignal("");
  const bare = () => op() === "is empty" || op() === "is not empty";
  const go = () => {
    const c = cols().find((x) => x.name === col());
    if (!c) return;
    // Mongo compares by type: take the type the shown rows have.
    const i = props.win.page?.columns.findIndex((x) => x.name === c.name) ?? -1;
    const was = props.win.page?.rows.map((r) => r[i]).find((v) => v !== null && v !== undefined) ?? null;
    openDialog(props.tabId, undefined);
    void narrow(props.tabId, props.conn.kind, c, op(), op() === "contains" ? text() : valueOf(props.conn, props.win, c.name, text(), was));
  };
  return (
    <Shell tabId={props.tabId} title="Filter rows" ok="Filter" why={!bare() && !text() ? "Type a value" : undefined} onGo={go}>
      <div class="db-row db-wrap">
        <select aria-label="Column" value={col()} onChange={(e) => setCol(e.currentTarget.value)}><For each={cols()}>{(c) => <option value={c.name}>{c.name}</option>}</For></select>
        <select aria-label="Test" value={op()} onChange={(e) => setOp(e.currentTarget.value as FilterOp)}><For each={FILTER_OPS}>{(o) => <option value={o}>{o}</option>}</For></select>
        <input data-first class="mono db-grow" aria-label="Value" value={text()} disabled={bare()} onInput={(e) => setText(e.currentTarget.value)} />
      </div>
      <div class="muted small">Added to the filter box, where you can change it by hand.</div>
    </Shell>
  );
}

function CellDialog(props: Props & { at: At; col: string }): JSX.Element {
  const was = rowAt(props.win, props.at)[props.col] ?? null;
  const json = () => /^jsonb?$/i.test(infoOf(props.win, props.col)?.type ?? "") || isNested(was);
  const pretty = () => {
    try {
      return json() && was !== null ? JSON.stringify(typeof was === "string" ? JSON.parse(was) : was, null, 2) : editText(was);
    } catch {
      return editText(was);
    }
  };
  const start = pretty();
  const [text, setText] = createSignal(start);
  const why = () => {
    if (text() === start) return "Nothing changed";
    if (json() && text().trim()) {
      try {
        JSON.parse(text());
      } catch {
        return "Not valid JSON";
      }
    }
  };
  const go = () => {
    const t = json() && text().trim() ? JSON.stringify(JSON.parse(text())) : text();
    openDialog(props.tabId, undefined);
    setCells(props.tabId, [{ at: props.at, col: props.col, value: valueOf(props.conn, props.win, props.col, t, was) }]);
  };
  return (
    <Shell tabId={props.tabId} title={props.col} ok="Stage change" why={why()} onGo={go}>
      <textarea data-first class="db-long" rows={14} spellcheck={false} aria-label={props.col} value={text()} onInput={(e) => setText(e.currentTarget.value)} />
    </Shell>
  );
}

function BulkDialog(props: Props & { ats: At[] }): JSX.Element {
  const cols = () => columnsOf(props.win).filter((c) => !structOf(props.win)?.key.includes(c.name));
  const [col, setCol] = createSignal(cols()[0]?.name ?? "");
  const [text, setText] = createSignal("");
  const go = () => {
    openDialog(props.tabId, undefined);
    setCells(props.tabId, props.ats.map((at) => ({ at, col: col(), value: valueOf(props.conn, props.win, col(), text(), rowAt(props.win, at)[col()] ?? null) })));
  };
  return (
    <Shell tabId={props.tabId} title={`Set a value on ${props.ats.length} ${props.ats.length === 1 ? "row" : "rows"}`} ok="Stage changes" why={!text() && infoOf(props.win, col())?.nullable === false ? `${col()} can't be empty` : undefined} onGo={go}>
      <Field label="Column"><select data-first value={col()} onChange={(e) => setCol(e.currentTarget.value)}><For each={cols()}>{(c) => <option value={c.name}>{c.name}</option>}</For></select></Field>
      <Field label="Value"><input class="mono" value={text()} placeholder="leave empty for NULL" onInput={(e) => setText(e.currentTarget.value)} /></Field>
    </Shell>
  );
}

/** Rows an import stages at once: the grid draws each one. */
const IMPORT_MAX = 2000;

function ImportDialog(props: Props): JSX.Element {
  const [text, setText] = createSignal("");
  const mongo = () => props.conn.kind === "mongo";
  const known = () => new Set(columnsOf(props.win).map((c) => c.name));
  const csv = createMemo(() => {
    const rows = text().trim() ? parseCsv(text()).rows.map((r) => r.fields.map((f) => f.text)).filter((r) => r.some((x) => x !== "")) : [];
    return { head: (rows[0] ?? []).map((h) => h.trim()), rows: rows.slice(1) };
  });
  const takes = (h: string) => !!h && (mongo() || known().has(h));
  const why = () => {
    const { head, rows } = csv();
    if (!head.length) return "Pick a file or paste CSV";
    if (!head.some(takes)) return "No column matches this table";
    if (!rows.length) return "No rows under the header";
    if (rows.length > IMPORT_MAX) return `At most ${IMPORT_MAX.toLocaleString()} rows at a time`;
  };
  const go = () => {
    const { head, rows } = csv();
    openDialog(props.tabId, undefined);
    addRows(props.tabId, rows.map((r) => Object.fromEntries(head.flatMap((h, i) => (takes(h) ? [[h, valueOf(props.conn, props.win, h, r[i] ?? "")]] : [])))));
    flash(`staged ${rows.length.toLocaleString()} new ${rows.length === 1 ? "row" : "rows"}`);
  };
  return (
    <Shell tabId={props.tabId} title={`Import rows into ${props.win.obj?.name ?? ""}`} ok="Stage rows" why={why()} onGo={go}>
      <div class="db-row db-wrap">
        <input data-first type="file" accept=".csv,.tsv,.tab,.txt" aria-label="CSV file" onChange={async (e) => { const f = e.currentTarget.files?.[0]; if (f) setText(await f.text()); }} />
        <span class="muted">or paste CSV. The first line names the columns.</span>
      </div>
      <textarea class="db-long" rows={8} spellcheck={false} aria-label="CSV" value={text()} onInput={(e) => setText(e.currentTarget.value)} />
      <Show when={csv().head.length}>
        <div class="db-row db-wrap">
          <For each={csv().head}>{(h) => <span class="db-pill ro" classList={{ skip: !takes(h) }}>{h || "(blank)"}{takes(h) ? "" : " · left out"}</span>}</For>
        </div>
        <div class="muted small">{csv().rows.length.toLocaleString()} {csv().rows.length === 1 ? "row" : "rows"}. They're staged as new rows, so you can check them before applying.</div>
      </Show>
    </Shell>
  );
}

// ── tables and columns ──────────────────────────────────────────────

const nameTaken = (w: Win, group: string, name: string) => !!w.groups.find((g) => g.name === group)?.objects.some((o) => o.name === name);

function NewTable(props: Props & { group: string }): JSX.Element {
  const kind = props.conn.kind as SqlKind;
  const [name, setName] = createSignal("");
  type Col = ColSpec & { key: boolean };
  const [cols, setCols] = createStore<Col[]>([
    { name: "id", type: kind === "sqlite" ? "INTEGER" : "bigint", required: true, def: "", key: true },
    { name: "name", type: TYPES[kind][0], required: true, def: "", key: false },
  ]);
  const real = () => cols.filter((c) => c.name.trim()).map((c) => ({ ...c, name: c.name.trim() }));
  const table = (): Sel => ({ group: props.group, name: name().trim(), kind: "table" });
  const why = () => {
    const names = real().map((c) => c.name);
    if (!name().trim()) return "Name the table";
    if (nameTaken(props.win, props.group, name().trim())) return "That name is taken";
    if (!names.length) return "Add a column";
    if (new Set(names).size < names.length) return "Two columns share a name";
    if (real().some((c) => !c.type.trim())) return "Every column needs a type";
  };
  const group = createUniqueId();
  let body!: HTMLTableSectionElement;
  const add = () => {
    setCols(cols.length, { name: "", type: TYPES[kind][0], required: false, def: "", key: false });
    body.querySelector<HTMLInputElement>("tr:last-child input")?.focus();
  };
  return (
    <SchemaShell {...props} title="New table" ok="Create table" sql={createTable(ref(props.conn, { group: props.group, name: name().trim() || "…" }), real())} why={why()} then={table()}>
      <Field label="Name"><input data-first value={name()} placeholder="refunds" autocomplete="off" onInput={(e) => setName(e.currentTarget.value)} /></Field>
      <table class="db-cols">
        <thead><tr><th>Column</th><th>Type</th><th>Default</th><th>Key</th><th>Required</th><th /></tr></thead>
        <tbody ref={body}>
          <Index each={cols}>
            {(c, i) => (
              <tr>
                <td><input value={c().name} aria-label="Column name" autocomplete="off" onInput={(e) => setCols(i, "name", e.currentTarget.value)} /></td>
                <td><TypeInput conn={props.conn} label="Type" value={c().type} onInput={(v) => setCols(i, "type", v)} /></td>
                <td><input class="mono" value={c().def} aria-label="Default" disabled={c().key} onInput={(e) => setCols(i, "def", e.currentTarget.value)} /></td>
                <td><input type="radio" name={group} aria-label="Primary key" checked={c().key} onChange={() => cols.forEach((_, j) => setCols(j, "key", j === i))} /></td>
                <td><input type="checkbox" aria-label="Required" checked={c().required || c().key} disabled={c().key} onChange={(e) => setCols(i, "required", e.currentTarget.checked)} /></td>
                <td><button type="button" class="db-ib" title="Remove column" onClick={() => setCols((l) => l.filter((_, j) => j !== i))}><Icon name="trash-2" size={13} /></button></td>
              </tr>
            )}
          </Index>
        </tbody>
      </table>
      <div><button type="button" class="db-btn" onClick={add}><Icon name="plus" size={13} />Column</button></div>
    </SchemaShell>
  );
}

function ColumnDialog(props: Props & { table: Sel; col?: string }): JSX.Element {
  const kind = props.conn.kind as SqlKind;
  const struct = () => props.win.structs[objKey(props.table)];
  const old = struct()?.columns.find((c) => c.name === props.col);
  const made = isMade(old?.default ?? null);
  const was: ColSpec = old
    ? { name: old.name, type: old.type, required: !old.nullable, def: made ? "" : defaultText(kind, isMaria(props.conn), old.type, old.default) }
    : { name: "", type: TYPES[kind][0], required: false, def: "" };
  const [now, setNow] = createStore<ColSpec>({ ...was });
  /** SQLite can't change a column in place; MySQL would drop how a made column is numbered. */
  const fixed = !!old && (kind === "sqlite" || (made && kind === "mysql"));
  const spec = () => ({ ...now, name: now.name.trim() || "…" });
  const sql = () => (old ? changeColumn(ref(props.conn, props.table), was, spec()) : addColumn(ref(props.conn, props.table), spec()));
  const why = () => {
    const n = now.name.trim();
    if (!n) return "Name the column";
    if (n !== props.col && struct()?.columns.some((c) => c.name === n)) return "That name is taken";
    if (!now.type.trim() && kind !== "sqlite") return "Pick a type";
    if (old && !sql().length) return "Nothing changed";
  };
  return (
    <SchemaShell {...props} title={old ? `Edit column ${old.name}` : `Add a column to ${props.table.name}`} ok={old ? "Change column" : "Add column"} sql={sql()} why={why()}>
      <Field label="Name"><input data-first value={now.name} autocomplete="off" onInput={(e) => setNow("name", e.currentTarget.value)} /></Field>
      <Show when={!fixed} fallback={<div class="db-hint">{kind === "sqlite" ? "SQLite can rename a column, but not change its type or default." : "The database fills this column itself, so only its name can change here."}</div>}>
        <Field label="Type"><TypeInput conn={props.conn} value={now.type} onInput={(v) => setNow("type", v)} /></Field>
        <Show when={!made}><Field label="Default"><input class="mono" value={now.def} placeholder="none, e.g. 'free' or 0" onInput={(e) => setNow("def", e.currentTarget.value)} /></Field></Show>
        <div class="db-field"><span /><label class="db-check"><input type="checkbox" checked={now.required} onChange={(e) => setNow("required", e.currentTarget.checked)} /> Required (NOT NULL)</label></div>
        <Show when={old && kind === "mysql" && (now.type !== was.type || now.required !== was.required)}>
          <div class="db-hint warn">MySQL writes the whole column again: a comment, character set or ON UPDATE it had is dropped.</div>
        </Show>
        <Show when={now.required && !was.required && !now.def.trim()}>
          <div class="db-hint">{old ? "This fails if a row is empty here." : "This fails if the table has rows and there's no default."}</div>
        </Show>
      </Show>
    </SchemaShell>
  );
}

function IndexDialog(props: Props & { table: Sel }): JSX.Element {
  const cols = () => props.win.structs[objKey(props.table)]?.columns ?? [];
  const [picked, setPicked] = createSignal<string[]>([]);
  const [unique, setUnique] = createSignal(false);
  return (
    <SchemaShell {...props} title={`Add an index to ${props.table.name}`} ok="Add index" sql={addIndex(ref(props.conn, props.table), picked(), unique())} why={picked().length ? undefined : "Pick a column"}>
      <div class="muted">Columns, in the order you tick them:</div>
      <div class="db-row db-wrap">
        <For each={cols()}>{(c, i) => <label class="db-check mono"><input data-first={i() === 0 ? "" : undefined} type="checkbox" checked={picked().includes(c.name)} onChange={(e) => setPicked(e.currentTarget.checked ? [...picked(), c.name] : picked().filter((x) => x !== c.name))} /> {c.name}</label>}</For>
      </div>
      <label class="db-check"><input type="checkbox" checked={unique()} onChange={(e) => setUnique(e.currentTarget.checked)} /> Unique: no two rows may match</label>
    </SchemaShell>
  );
}

function NameDialog(props: Props & { table: Sel; copy: boolean }): JSX.Element {
  const [name, setName] = createSignal(props.copy ? `${props.table.name}_copy` : props.table.name);
  const [rows, setRows] = createSignal(true);
  const to = () => name().trim() || "…";
  const t = () => ref(props.conn, props.table);
  const why = () => (!name().trim() ? "Type a name" : name().trim() === props.table.name ? "That's its name now" : nameTaken(props.win, props.table.group, name().trim()) ? "That name is taken" : undefined);
  return (
    <SchemaShell
      {...props} title={props.copy ? `Duplicate ${props.table.name}` : `Rename ${props.table.name}`} ok={props.copy ? "Duplicate" : "Rename"} why={why()}
      sql={props.copy ? copyTable(t(), to(), rows()) : renameTable(t(), to())} table={props.copy ? undefined : props.table} then={{ ...props.table, name: name().trim() }}
    >
      <Field label="New name"><input data-first value={name()} autocomplete="off" onInput={(e) => setName(e.currentTarget.value)} /></Field>
      <Show when={props.copy}>
        <div class="db-field"><span /><label class="db-check"><input type="checkbox" checked={rows()} onChange={(e) => setRows(e.currentTarget.checked)} /> Copy its rows too</label></div>
        <div class="db-hint">{props.conn.kind === "sqlite" ? "SQLite copies the columns, without the primary key, defaults and indexes." : "Foreign keys aren't copied."}</div>
      </Show>
    </SchemaShell>
  );
}

function WipeDialog(props: Props & { table: Sel; drop: boolean }): JSX.Element {
  const pg = props.conn.kind === "postgres";
  const [typed, setTyped] = createSignal("");
  const [cascade, setCascade] = createSignal(false);
  const refs = () => [...new Set((props.win.structs[objKey(props.table)]?.refs ?? []).map((r) => r.table).filter((t) => t !== props.table.name))];
  const t = () => ref(props.conn, props.table);
  const one = () => refs().length === 1;
  return (
    <SchemaShell
      {...props} title={props.drop ? `Drop ${props.table.name}?` : `Empty ${props.table.name}?`} ok={props.drop ? "Drop table" : "Empty table"} danger
      sql={props.drop ? dropTable(t(), cascade()) : emptyTable(t(), cascade())} why={typed().trim() !== props.table.name ? "Type the table's name" : undefined}
    >
      <div>{props.drop ? "The table and every row in it are deleted." : "Every row is deleted. The table stays."} This runs straight away and can't be undone.</div>
      <Show when={refs().length}>
        <div class="db-note">
          <Icon name="triangle-alert" size={13} />
          <div>
            {refs().join(", ")} {one() ? "points" : "point"} at this table.
            <Show when={pg} fallback={<> The database may refuse, or change {one() ? "its" : "their"} rows as {one() ? "its" : "their"} foreign key says.</>}>
              {" "}{props.drop ? `CASCADE removes the foreign ${one() ? "key" : "keys"} and keeps the rows.` : `CASCADE empties ${one() ? "it" : "them"} too, and whatever points at ${one() ? "it" : "them"}.`}
              <div><label class="db-check"><input type="checkbox" checked={cascade()} onChange={(e) => setCascade(e.currentTarget.checked)} /> Use CASCADE</label></div>
            </Show>
          </div>
        </div>
      </Show>
      <Field label="Confirm"><input data-first value={typed()} placeholder={`type ${props.table.name}`} autocomplete="off" onInput={(e) => setTyped(e.currentTarget.value)} /></Field>
    </SchemaShell>
  );
}
