// The Database Window's pure half: how a cell reads, how typed text becomes a value, and how
// Pending Edits become the statements the review shows and `db_apply` runs (ADR 0004).
// No imports, so `bun test` covers it.

export type DbKind = "postgres" | "mysql" | "sqlite" | "mongo";
/** A cell as the backend sends it. Postgres and MySQL cells are the text the server prints; Mongo cells are
 *  relaxed Extended JSON; `{ __cut, len }` is a value cut at 64 KB, `{ __blob }` a SQLite blob. */
export type Cell = null | string | number | boolean | { [k: string]: unknown } | unknown[];

/** The table or collection the edits are on. `group` is a schema, `main`, or a MySQL or Mongo database. */
export type Target = { kind: DbKind; group: string; name: string };

/** Pending Edits of one table, keyed by the row's key values (`rowKey`). */
export type Pending = {
  /** Changed cells: the row as loaded, and the new value of each changed column. */
  edits: Record<string, { row: Record<string, Cell>; set: Record<string, Cell> }>;
  /** New rows, column → value; a column left out takes its default. */
  added: Record<string, Cell>[];
  /** Deleted rows, as loaded. */
  deleted: Record<string, Record<string, Cell>>;
};

export const emptyPending = (): Pending => ({ edits: {}, added: [], deleted: {} });
export const pendingCount = (p: Pending | undefined) =>
  p ? Object.values(p.edits).reduce((n, e) => n + Object.keys(e.set).length, 0) + p.added.length + Object.keys(p.deleted).length : 0;

export type SqlOp = { sql: string; expect: number };
export type MongoOp = { op: "insert" | "update" | "delete"; db: string; coll: string; filter?: Cell; doc?: Cell };

/** Cut or binary: shown, not edited. */
export const isOpaque = (v: Cell) => !!v && typeof v === "object" && !Array.isArray(v) && ("__cut" in v || "__blob" in v);

/** The key that finds a row on the page and in the Pending Edits. */
export const rowKey = (key: string[], row: Record<string, Cell>) => JSON.stringify(key.map((k) => row[k] ?? null));

/** What a cell shows in the grid. */
export function cellText(v: Cell): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v !== "object") return String(v);
  if (Array.isArray(v)) return JSON.stringify(v);
  if ("__cut" in v) return `${v.__cut}… (${kb(Number(v.len))})`;
  if ("__blob" in v) return `<blob ${kb(Number(v.__blob))}>`;
  if ("$oid" in v) return `ObjectId(${v.$oid})`;
  if ("$date" in v && typeof v.$date === "string") return v.$date;
  if ("$numberLong" in v) return String(v.$numberLong);
  if ("$numberDecimal" in v) return String(v.$numberDecimal);
  return JSON.stringify(v);
}

const kb = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

/** A nested document or array, which the grid shows as a chip and the side panel opens. */
export const isNested = (v: Cell) => !!v && typeof v === "object" && !isOpaque(v) && (Array.isArray(v) || !Object.keys(v).some((k) => k.startsWith("$")));

/** The text an edit box starts with. */
export const editText = (v: Cell) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));

const NUMERIC = /int|real|num|float|double|dec|serial/i;

/** Typed text as a value of the column. Empty is NULL when the column allows it. Postgres and
 *  MySQL take text (they cast), SQLite a number for a numeric column, Mongo the original's JSON type. */
export function parseInput(kind: DbKind, text: string, was: Cell, type: string, nullable: boolean): Cell {
  if (text === "" && nullable) return null;
  if (kind === "postgres" || kind === "mysql") return text;
  if (kind === "sqlite") return NUMERIC.test(type) && text.trim() !== "" && !isNaN(Number(text)) ? Number(text) : text;
  if (typeof was === "string") return text;
  if (typeof was === "number") return isNaN(Number(text)) ? text : Number(text);
  try {
    return JSON.parse(text) as Cell;
  } catch {
    return text;
  }
}

/** A quoted identifier: `"name"`, or `` `name` `` on MySQL, the inner quote doubled. */
export const qi = (name: string, kind?: DbKind) =>
  kind === "mysql" ? `\`${name.replace(/`/g, "``")}\`` : `"${name.replace(/"/g, '""')}"`;

/** A value as an SQL literal. Postgres and MySQL get quoted text and cast it to the column's
 *  type. MySQL also reads `\` as an escape in a string, so it is doubled. */
export function lit(kind: DbKind, v: Cell): string {
  if (v === null || v === undefined) return "NULL";
  if (kind === "sqlite" && typeof v === "number") return String(v);
  if (kind === "sqlite" && typeof v === "boolean") return v ? "1" : "0";
  let s = typeof v === "object" ? JSON.stringify(v) : String(v);
  if (kind === "mysql") s = s.replace(/\\/g, "\\\\");
  return `'${s.replace(/'/g, "''")}'`;
}

/** Types that can't be compared with `=`, or not exactly: their text is compared instead. */
const NO_EQUALS = /^(jsonb?|xml|point|line|lseg|box|path|polygon|circle)\b/;
const MY_NO_EQUALS = /^(json|float|double|real|bit|geometry|point|linestring|polygon|multi\w+|geometrycollection)\b/i;

/** "The cell still holds what was loaded", null-safe. */
function still(kind: DbKind, col: string, v: Cell, type: string): string {
  const q = qi(col, kind);
  if (v === null) return `${q} IS NULL`;
  if (kind === "sqlite") return `${q} IS ${lit(kind, v)}`;
  if (kind === "mysql") return `${MY_NO_EQUALS.test(type) ? `CAST(${q} AS CHAR)` : q} <=> ${lit(kind, v)}`;
  const c = NO_EQUALS.test(type) ? `${q}::text` : q;
  return `${c} IS NOT DISTINCT FROM ${lit(kind, v)}`;
}

const where = (t: Target, key: string[], row: Record<string, Cell>) =>
  key.map((k) => (k === "rowid" ? `rowid = ${Number(row[k])}` : `${qi(k, t.kind)} = ${lit(t.kind, row[k] ?? null)}`));

const table = (t: Target) => (t.kind === "sqlite" ? qi(t.name) : `${qi(t.group, t.kind)}.${qi(t.name, t.kind)}`);

/** Pending Edits as statements: inserts, then updates, then deletes. Each update also checks
 *  the cells it changes still hold what was loaded, and expects to change exactly one row. */
export function sqlOps(t: Target, key: string[], types: Record<string, string>, p: Pending): SqlOp[] {
  const out: SqlOp[] = [];
  const q = (c: string) => qi(c, t.kind);
  for (const row of p.added) {
    const cols = Object.keys(row).filter((c) => row[c] !== null && row[c] !== "");
    out.push({
      sql: cols.length
        ? `INSERT INTO ${table(t)} (${cols.map(q).join(", ")}) VALUES (${cols.map((c) => lit(t.kind, row[c])).join(", ")})`
        : t.kind === "mysql" ? `INSERT INTO ${table(t)} () VALUES ()` : `INSERT INTO ${table(t)} DEFAULT VALUES`,
      expect: 1,
    });
  }
  for (const k of Object.keys(p.edits)) {
    if (p.deleted[k]) continue;
    const { row, set } = p.edits[k];
    const cols = Object.keys(set);
    if (!cols.length) continue;
    const conds = [...where(t, key, row), ...cols.map((c) => still(t.kind, c, row[c] ?? null, types[c] ?? ""))];
    out.push({ sql: `UPDATE ${table(t)} SET ${cols.map((c) => `${q(c)} = ${lit(t.kind, set[c])}`).join(", ")} WHERE ${conds.join(" AND ")}`, expect: 1 });
  }
  for (const row of Object.values(p.deleted)) {
    out.push({ sql: `DELETE FROM ${table(t)} WHERE ${where(t, key, row).join(" AND ")}`, expect: 1 });
  }
  return out;
}

/** The same for a collection: by `_id`, an update also matching the old values of what it sets. */
export function mongoOps(t: Target, p: Pending): MongoOp[] {
  const base = { db: t.group, coll: t.name };
  const out: MongoOp[] = [];
  for (const row of p.added) {
    const doc = Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null && v !== ""));
    out.push({ ...base, op: "insert", doc });
  }
  for (const k of Object.keys(p.edits)) {
    if (p.deleted[k]) continue;
    const { row, set } = p.edits[k];
    if (!Object.keys(set).length) continue;
    const filter: Record<string, Cell> = { _id: row._id ?? null };
    for (const c of Object.keys(set)) filter[c] = row[c] ?? null;
    out.push({ ...base, op: "update", filter, doc: set });
  }
  for (const row of Object.values(p.deleted)) out.push({ ...base, op: "delete", filter: { _id: row._id ?? null } });
  return out;
}

/** The review's text for Mongo changes, in mongosh's words. */
export function mongoText(ops: MongoOp[]): string[] {
  const j = (v: unknown) => JSON.stringify(v);
  return ops.map((o) =>
    o.op === "insert" ? `db.${o.coll}.insertOne(${j(o.doc)})`
    : o.op === "update" ? `db.${o.coll}.updateOne(${j(o.filter)}, { "$set": ${j(o.doc)} })`
    : `db.${o.coll}.deleteOne(${j(o.filter)})`,
  );
}

/** A statement that changes data or schema, which a `prod` Connection asks about first. */
export function writes(kind: DbKind, text: string): boolean {
  if (kind === "mongo") return /"(insert|update|delete|findAndModify|drop|dropDatabase|create|createIndexes|dropIndexes|renameCollection)"\s*:|"\$(out|merge)"/.test(text);
  let bare = text.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
  // MySQL: `#` comments, `\'` inside a string, and `quoted` names.
  if (kind === "mysql") bare = bare.replace(/#[^\n]*/g, "").replace(/'(?:[^'\\]|\\.|'')*'/g, "''").replace(/"(?:[^"\\]|\\.|"")*"/g, '""').replace(/`(?:[^`]|``)*`/g, "``");
  else bare = bare.replace(/'(?:[^']|'')*'/g, "''");
  return /\b(insert|update|delete|merge|drop|alter|truncate|create|grant|revoke|vacuum|reindex|replace|upsert|rename|load|call|optimize|repair|flush|handler)\b/i.test(bare);
}

// ── every table at once ─────────────────────────────────────────────

/** One table's Pending Edits, with what turns them into statements. `parents`: the tables its
 *  foreign keys point at, by the same id as `id`. */
export type Part = { id: string; target: Target; key: string[]; types: Record<string, string>; pending: Pending; parents: string[] };
export type Change = "add" | "edit" | "delete";
/** A statement and the Pending Edit it comes from: `at` is the row's key, or a new row's index. */
export type Step = { id: string; change: Change; at: string; op: SqlOp | MongoOp; text: string };

/** Parents before the tables that point at them; a cycle keeps the order given. */
export function parentsFirst<T extends { id: string; parents: string[] }>(parts: T[]): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  const visit = (p: T) => {
    if (seen.has(p.id)) return;
    seen.add(p.id);
    for (const id of p.parents) {
      const parent = parts.find((x) => x.id === id);
      if (parent) visit(parent);
    }
    out.push(p);
  };
  parts.forEach(visit);
  return out;
}

/** Every table's Pending Edits in an order foreign keys accept: new rows, parents first; then
 *  changed cells; then deleted rows, the tables that point at others first. Within a table the
 *  last row staged is deleted first, so rows pulled in by a cascade go before the row they
 *  point at. */
export function steps(parts: Part[]): Step[] {
  const order = parentsFirst(parts);
  const one = (p: Part, change: Change, at: string, pending: Pending): Step[] => {
    if (p.target.kind === "mongo") {
      const ops = mongoOps(p.target, pending);
      return ops.map((op, i) => ({ id: p.id, change, at, op, text: mongoText(ops)[i] }));
    }
    return sqlOps(p.target, p.key, p.types, pending).map((op) => ({ id: p.id, change, at, op, text: op.sql + ";" }));
  };
  return [
    ...order.flatMap((p) => p.pending.added.flatMap((row, i) => one(p, "add", String(i), { ...emptyPending(), added: [row] }))),
    ...order.flatMap((p) => Object.keys(p.pending.edits).filter((k) => !p.pending.deleted[k]).flatMap((k) => one(p, "edit", k, { ...emptyPending(), edits: { [k]: p.pending.edits[k] } }))),
    ...[...order].reverse().flatMap((p) => Object.keys(p.pending.deleted).reverse().flatMap((k) => one(p, "delete", k, { ...emptyPending(), deleted: { [k]: p.pending.deleted[k] } }))),
  ];
}

/** The rows of another table whose foreign key points at these rows, as a WHERE expression.
 *  Null when none can: every value is NULL. */
export function refFilter(kind: DbKind, cols: string[], to: string[], rows: Record<string, Cell>[]): string | null {
  const full = rows.filter((r) => to.every((c) => r[c] !== null && r[c] !== undefined));
  if (!full.length) return null;
  if (cols.length === 1) return `${qi(cols[0], kind)} IN (${[...new Set(full.map((r) => lit(kind, r[to[0]])))].join(", ")})`;
  return full.map((r) => `(${cols.map((c, i) => `${qi(c, kind)} = ${lit(kind, r[to[i]])}`).join(" AND ")})`).join(" OR ");
}

// ── filters ─────────────────────────────────────────────────────────

export const FILTER_OPS = ["=", "≠", "contains", ">", "<", "is empty", "is not empty"] as const;
export type FilterOp = (typeof FILTER_OPS)[number];

/** `filter` narrowed by one more condition, in the filter box's own language: a WHERE
 *  expression, or a filter document. */
export function addFilter(kind: DbKind, filter: string, col: ColType, op: FilterOp, value: Cell): string {
  const cond = kind === "mongo" ? mongoCond(col, op, value) : sqlCond(kind, col, op, value);
  const now = filter.trim();
  if (!now || (kind === "mongo" && /^\{\s*\}$/.test(now))) return cond;
  if (kind === "mongo") return `{ "$and": [${now}, ${cond}] }`;
  // An OR (or a comment) in what is there must not swallow the new condition.
  return `${/\bor\b|--|#/i.test(now) ? `(${now}\n)` : now} AND ${cond}`;
}
export type ColType = { name: string; type: string };

function sqlCond(kind: DbKind, col: ColType, op: FilterOp, value: Cell): string {
  const c = qi(col.name, kind);
  if (op === "is empty") return `${c} IS NULL`;
  if (op === "is not empty") return `${c} IS NOT NULL`;
  const text = kind === "postgres" ? `${c}::text` : kind === "mysql" ? `CAST(${c} AS CHAR)` : c;
  if (op === "contains") {
    const like = String(editText(value)).replace(/[!%_]/g, (x) => "!" + x);
    return `${text} ${kind === "postgres" ? "ILIKE" : "LIKE"} ${lit(kind, `%${like}%`)} ESCAPE '!'`;
  }
  const side = (kind === "postgres" && NO_EQUALS.test(col.type)) || (kind === "mysql" && MY_NO_EQUALS.test(col.type) && /json|bit/i.test(col.type)) ? text : c;
  return `${side} ${op === "≠" ? "<>" : op} ${lit(kind, value)}`;
}

function mongoCond(col: ColType, op: FilterOp, value: Cell): string {
  const v =
    op === "=" ? value
    : op === "is empty" ? null
    : op === "is not empty" ? { $ne: null }
    : op === "contains" ? { $regex: String(editText(value)).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" }
    : { [{ "≠": "$ne", ">": "$gt", "<": "$lt" }[op]]: value };
  return JSON.stringify({ [col.name]: v });
}

// ── problems ────────────────────────────────────────────────────────

const JSON_TYPE = /^jsonb?$/i;

/** What the database will likely refuse in a table's Pending Edits, before it is asked. It has the
 *  last word (a trigger may fill a column), so these warn and don't block. */
export function rowProblems(kind: DbKind, columns: { name: string; type: string; nullable: boolean; default: string | null; pk?: boolean }[], p: Pending): { change: Change; at: string; msg: string }[] {
  if (kind === "mongo") return [];
  const out: { change: Change; at: string; msg: string }[] = [];
  const check = (change: Change, at: string, row: Record<string, Cell>, fresh: boolean) => {
    for (const c of columns) {
      if (!fresh && !(c.name in row)) continue;
      const v = row[c.name] ?? null;
      const none = v === null || (fresh && v === "");
      if (none) {
        // SQLite fills an INTEGER PRIMARY KEY itself.
        const filled = fresh && (c.default !== null || (kind === "sqlite" && !!c.pk && /^integer$/i.test(c.type)));
        if (!c.nullable && !filled) out.push({ change, at, msg: `${c.name} can't be empty` });
        continue;
      }
      if (JSON_TYPE.test(c.type) && typeof v === "string") {
        try {
          JSON.parse(v);
        } catch {
          out.push({ change, at, msg: `${c.name} isn't valid JSON` });
        }
      } else if (kind !== "sqlite" && /^(tinyint|smallint|mediumint|int|integer|bigint)\b/i.test(c.type) && !/^\s*[+-]?\d+\s*$/.test(String(v))) {
        out.push({ change, at, msg: `${c.name} needs a whole number, not “${String(v).slice(0, 40)}”` });
      }
    }
  };
  p.added.forEach((r, i) => check("add", String(i), r, true));
  for (const k of Object.keys(p.edits)) if (!p.deleted[k]) check("edit", k, p.edits[k].set, false);
  return out;
}

// ── copying rows ────────────────────────────────────────────────────

const plain = (v: Cell) => (v === null || v === undefined ? "" : typeof v === "object" ? cellText(v) : String(v));
const quoteCsv = (s: string) => (/[",\r\n]|^ | $/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** Rows as text for the clipboard. */
export function rowsAs(format: "csv" | "tsv" | "json" | "sql", t: Target, cols: string[], rows: Record<string, Cell>[]): string {
  if (format === "json") return JSON.stringify(rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c] ?? null]))), null, 2);
  if (format === "sql") return rows.map((r) => sqlOps(t, [], {}, { ...emptyPending(), added: [Object.fromEntries(cols.map((c) => [c, r[c] ?? null]))] })[0].sql + ";").join("\n");
  if (format === "tsv") return rows.map((r) => cols.map((c) => plain(r[c] ?? null).replace(/[\t\r\n]+/g, " ")).join("\t")).join("\n");
  return [cols, ...rows.map((r) => cols.map((c) => plain(r[c] ?? null)))].map((l) => l.map(quoteCsv).join(",")).join("\n");
}
