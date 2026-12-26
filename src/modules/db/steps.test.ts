// bun test: Pending Edits across tables, filters, problems and copied rows (src/modules/db/dbsql.ts).

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { type Cell, type DbKind, type Part, type Pending, addFilter, emptyPending, refFilter, rowProblems, rowsAs, steps } from "./dbsql";

const part = (name: string, parents: string[], pending: Partial<Pending>): Part => ({
  id: name, target: { kind: "sqlite", group: "main", name }, key: ["id"], types: {}, pending: { ...emptyPending(), ...pending }, parents,
});

describe("steps", () => {
  test("foreign keys accept the order, whatever order the tables were edited in", () => {
    const db = new Database(":memory:");
    db.run("PRAGMA foreign_keys = ON");
    db.run("CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT)");
    db.run("CREATE TABLE invoices (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers, parent INTEGER REFERENCES invoices)");
    db.run("INSERT INTO customers VALUES (1, 'a')");
    db.run("INSERT INTO invoices VALUES (10, 1, NULL), (11, 1, 10)");
    const list = steps([
      // The row a cascade started from is staged first, the row pointing at it after.
      part("invoices", ["customers", "invoices"], { added: [{ id: 12, customer_id: 2 }], deleted: { "[10]": { id: 10 }, "[11]": { id: 11 } } }),
      part("customers", [], { added: [{ id: 2, name: "b" }], deleted: { "[1]": { id: 1 } } }),
    ]);
    expect(list.map((s) => `${s.change} ${s.id} ${s.at}`)).toEqual(["add customers 0", "add invoices 0", "delete invoices [11]", "delete invoices [10]", "delete customers [1]"]);
    for (const s of list) expect(db.run((s.op as { sql: string }).sql).changes).toBe(1);
    expect(db.query("SELECT id FROM invoices").values()).toEqual([[12]]);
  });
  test("a deleted row's edits are left out, and a cycle of tables ends", () => {
    const edits = { "[1]": { row: { id: 1, name: "a" }, set: { name: "b" } } };
    expect(steps([part("a", ["b"], { edits, deleted: { "[1]": { id: 1 } } }), part("b", ["a"], { edits })]).map((s) => `${s.change} ${s.id}`)).toEqual(["edit b", "delete a"]);
  });
  test("Mongo steps read as mongosh", () => {
    const p = { ...part("users", [], { deleted: { k: { _id: 1 } } }), target: { kind: "mongo" as const, group: "app", name: "users" } };
    expect(steps([p])[0].text).toBe('db.users.deleteOne({"_id":1})');
  });
});

test("refFilter finds the rows pointing here", () => {
  expect(refFilter("postgres", ["user_id"], ["id"], [{ id: "1" }, { id: "2" }, { id: "1" }, { id: null }])).toBe(`"user_id" IN ('1', '2')`);
  expect(refFilter("mysql", ["a", "b"], ["x", "y"], [{ x: "1", y: "2" }])).toBe("(`a` = '1' AND `b` = '2')");
  expect(refFilter("postgres", ["user_id"], ["id"], [{ id: null }])).toBeNull();
});

describe("addFilter", () => {
  const add = (kind: DbKind, now: string, op: Parameters<typeof addFilter>[3], v: Cell, type = "text") => addFilter(kind, now, { name: "plan", type }, op, v);
  test("SQL: quoted, and an OR already there is bracketed", () => {
    expect(add("postgres", "", "=", "it's")).toBe(`"plan" = 'it''s'`);
    expect(add("postgres", "id > 1", "is empty", null)).toBe(`id > 1 AND "plan" IS NULL`);
    expect(add("postgres", "a = 1 OR b = 2", "≠", "x")).toBe(`(a = 1 OR b = 2\n) AND "plan" <> 'x'`);
    expect(add("postgres", "", "=", '{"a": 1}', "jsonb")).toBe(`"plan"::text = '{"a": 1}'`);
    expect(add("mysql", "", "contains", "5%")).toBe("CAST(`plan` AS CHAR) LIKE '%5!%%' ESCAPE '!'");
  });
  test("SQLite finds what contains asks for, wildcards taken literally", () => {
    const db = new Database(":memory:");
    db.run("CREATE TABLE t (plan TEXT)");
    db.run("INSERT INTO t VALUES ('50% off'), ('500'), ('a_b'), ('axb')");
    const hits = (v: string) => db.query(`SELECT plan FROM t WHERE ${add("sqlite", "", "contains", v)}`).values().flat();
    expect(hits("50%")).toEqual(["50% off"]);
    expect(hits("a_b")).toEqual(["a_b"]);
  });
  test("Mongo: filter documents", () => {
    expect(add("mongo", "", "=", "pro")).toBe('{"plan":"pro"}');
    expect(JSON.parse(add("mongo", '{"a":1}', "contains", "a.b"))).toEqual({ $and: [{ a: 1 }, { plan: { $regex: "a\\.b", $options: "i" } }] });
  });
});

test("rowProblems: required, whole numbers and JSON", () => {
  const cols = [
    { name: "id", type: "bigint", nullable: false, default: "GENERATED ALWAYS AS IDENTITY", pk: true },
    { name: "email", type: "text", nullable: false, default: null },
    { name: "age", type: "integer", nullable: true, default: null },
    { name: "meta", type: "jsonb", nullable: true, default: null },
  ];
  const p: Pending = { added: [{ age: "x", meta: "{" }], edits: { "[1]": { row: {}, set: { email: null, age: "4" } } }, deleted: {} };
  expect(rowProblems("postgres", cols, p).map((x) => `${x.change} ${x.at}: ${x.msg}`)).toEqual([
    "add 0: email can't be empty", "add 0: age needs a whole number, not “x”", "add 0: meta isn't valid JSON", "edit [1]: email can't be empty",
  ]);
  // SQLite numbers an INTEGER PRIMARY KEY by itself.
  expect(rowProblems("sqlite", [{ name: "id", type: "INTEGER", nullable: false, default: null, pk: true }], { ...emptyPending(), added: [{}] })).toEqual([]);
});

test("rowsAs", () => {
  const t = { kind: "postgres" as const, group: "public", name: "users" };
  const rows = [{ id: "1", note: 'a, "b"' }, { id: "2", note: null }];
  expect(rowsAs("csv", t, ["id", "note"], rows)).toBe('id,note\n1,"a, ""b"""\n2,');
  expect(rowsAs("tsv", t, ["id", "note"], [{ id: "1", note: "a\tb" }])).toBe("1\ta b");
  expect(rowsAs("sql", t, ["id", "note"], rows)).toBe(`INSERT INTO "public"."users" ("id", "note") VALUES ('1', 'a, "b"');\nINSERT INTO "public"."users" ("id") VALUES ('2');`);
  expect(JSON.parse(rowsAs("json", t, ["id", "note"], rows))[1]).toEqual({ id: "2", note: null });
});
