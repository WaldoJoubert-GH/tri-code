// bun test: table and column changes as statements (src/modules/db/ddl.ts).

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { type TableRef, addColumn, addIndex, addKey, changeColumn, copyTable, createTable, defaultText, dropColumn, dropIndex, dropTable, emptyTable, isMade, renameTable } from "./ddl";

const pg: TableRef = { kind: "postgres", group: "public", name: "users" };
const my: TableRef = { kind: "mysql", group: "app", name: "users" };
const lite: TableRef = { kind: "sqlite", group: "main", name: "users" };
const col = (name: string, type = "text", required = false, def = "") => ({ name, type, required, def });

describe("changeColumn", () => {
  test("Postgres: only what changed, the rename last", () => {
    expect(changeColumn(pg, col("a"), col("a"))).toEqual([]);
    expect(changeColumn(pg, col("a", "text", false, "'1'"), col("b", "bigint", true, "1"))).toEqual([
      `ALTER TABLE "public"."users" ALTER COLUMN "a" DROP DEFAULT`,
      `ALTER TABLE "public"."users" ALTER COLUMN "a" TYPE bigint USING "a"::bigint`,
      `ALTER TABLE "public"."users" ALTER COLUMN "a" SET DEFAULT 1`,
      `ALTER TABLE "public"."users" ALTER COLUMN "a" SET NOT NULL`,
      `ALTER TABLE "public"."users" RENAME COLUMN "a" TO "b"`,
    ]);
    // Dropping the default along with a new type is one statement, not two.
    expect(changeColumn(pg, col("a", "text", false, "'1'"), col("a", "bigint")).filter((s) => s.includes("DROP DEFAULT"))).toHaveLength(1);
  });
  test("MySQL: one CHANGE for a type, a plain rename otherwise", () => {
    expect(changeColumn(my, col("a", "int"), col("b", "bigint", true, "0"))).toEqual(["ALTER TABLE `app`.`users` CHANGE COLUMN `a` `b` bigint NOT NULL DEFAULT 0"]);
    expect(changeColumn(my, col("a"), col("b"))).toEqual(["ALTER TABLE `app`.`users` RENAME COLUMN `a` TO `b`"]);
  });
});

test("defaults read back as SQL text", () => {
  expect(defaultText("mysql", false, "varchar(20)", "it's")).toBe("'it''s'");
  expect(defaultText("mysql", false, "int", "0")).toBe("0");
  expect(defaultText("mysql", false, "datetime", "CURRENT_TIMESTAMP")).toBe("CURRENT_TIMESTAMP");
  expect(defaultText("mysql", true, "varchar(20)", "'x'")).toBe("'x'");
  expect(defaultText("postgres", false, "text", "'free'::text")).toBe("'free'::text");
  expect(isMade("nextval('users_id_seq'::regclass)") && isMade("auto_increment") && isMade("GENERATED ALWAYS AS IDENTITY")).toBe(true);
  expect(isMade("'free'")).toBe(false);
});

test("names are quoted and qualified per database", () => {
  expect(dropTable(pg, true)).toEqual([`DROP TABLE "public"."users" CASCADE`]);
  expect(dropTable(my, true)).toEqual(["DROP TABLE `app`.`users`"]);
  expect(emptyTable(pg)).toEqual([`TRUNCATE TABLE "public"."users"`]);
  expect(emptyTable(my)).toEqual(["DELETE FROM `app`.`users`"]);
  expect(renameTable(my, "people")).toEqual(["RENAME TABLE `app`.`users` TO `app`.`people`"]);
  expect(renameTable(pg, 'pe"ople')).toEqual([`ALTER TABLE "public"."users" RENAME TO "pe""ople"`]);
  expect(dropIndex(my, "x")).toEqual(["DROP INDEX `x` ON `app`.`users`"]);
  expect(dropIndex(pg, "x")).toEqual([`DROP INDEX "public"."x"`]);
  expect(copyTable(pg, "u2", true)).toHaveLength(2);
  expect(addKey(my)[0]).toContain("AUTO_INCREMENT PRIMARY KEY FIRST");
});

test("SQLite runs every statement it is given", () => {
  const db = new Database(":memory:");
  const run = (list: string[]) => list.forEach((s) => db.run(s));
  run(createTable(lite, [{ ...col("id", "INTEGER"), key: true }, { ...col("name", "TEXT", true), key: false }]));
  run(addColumn(lite, col("plan", "TEXT", true, "'free'")));
  db.run(`INSERT INTO users (name) VALUES ('a'), ('b')`);
  expect(db.query(`SELECT id, plan FROM users`).values()).toEqual([[1, "free"], [2, "free"]]);
  run(changeColumn(lite, col("plan"), col("tier")));
  run(addIndex(lite, ["name", "tier"], true));
  run(dropIndex(lite, "users_name_tier_idx"));
  run(dropColumn(lite, "tier"));
  run(copyTable(lite, "users2", true));
  run(copyTable(lite, "users3", false));
  expect(db.query(`SELECT (SELECT count(*) FROM users2), (SELECT count(*) FROM users3)`).values()).toEqual([[2, 0]]);
  run(emptyTable(lite));
  run(renameTable(lite, "people"));
  run(dropTable({ ...lite, name: "people" }));
  expect(db.query(`SELECT name FROM sqlite_master ORDER BY name`).values()).toEqual([["users2"], ["users3"]]);
});
