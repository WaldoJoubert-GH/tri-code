//! SQLite through rusqlite (bundled), local files only. Calls run on a blocking thread; a
//! running one is stopped with `sqlite3_interrupt`.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rusqlite::fallible_iterator::FallibleIterator;
use rusqlite::types::ValueRef;
use rusqlite::{Batch, Connection, InterruptHandle, OpenFlags};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{ColInfo, Column, Dialect, Fill, Fk, Group, Limit, Named, Obj, PAGE, PAGE_READ, Page, Ref, ResultSet, RowsReq, Structure, page_sql, qi, text};

pub struct Lite {
    conn: Arc<Mutex<Connection>>,
    interrupt: InterruptHandle,
}

/// `file:./dev.db`, `sqlite:./dev.db` or a plain path, relative to the project.
fn path_of(target: &str, root: &str) -> PathBuf {
    let p = ["sqlite://", "sqlite:", "file://", "file:"].iter().find_map(|pre| target.strip_prefix(pre)).unwrap_or(target);
    let p = p.split('?').next().unwrap_or(p);
    let p = crate::shared::spawn::expand_home(p);
    let p = Path::new(&p);
    if p.is_absolute() { p.to_path_buf() } else { Path::new(root).join(p) }
}

pub fn open(target: &str, root: &str, read_only: bool) -> Result<(Lite, String), String> {
    let path = path_of(target, root);
    // Opening a missing file would quietly create an empty database.
    if !path.is_file() {
        return Err(format!("no SQLite file at {}", path.display()));
    }
    let flags = OpenFlags::SQLITE_OPEN_NO_MUTEX | if read_only { OpenFlags::SQLITE_OPEN_READ_ONLY } else { OpenFlags::SQLITE_OPEN_READ_WRITE };
    let conn = Connection::open_with_flags(&path, flags).map_err(|e| e.to_string())?;
    conn.busy_timeout(Duration::from_secs(5)).map_err(|e| e.to_string())?;
    let interrupt = conn.get_interrupt_handle();
    Ok((Lite { conn: Arc::new(Mutex::new(conn)), interrupt }, format!("SQLite {}", rusqlite::version())))
}

/// An empty in-memory database, which a spreadsheet file is loaded into (`sheet.rs`).
pub fn memory() -> Result<Lite, String> {
    let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
    let interrupt = conn.get_interrupt_handle();
    Ok(Lite { conn: Arc::new(Mutex::new(conn)), interrupt })
}

fn cell(v: ValueRef) -> Value {
    match v {
        ValueRef::Null => Value::Null,
        // Past 2^53 a JavaScript number loses digits, so big integers travel as text.
        ValueRef::Integer(i) if i.unsigned_abs() > (1 << 53) => Value::String(i.to_string()),
        ValueRef::Integer(i) => json!(i),
        ValueRef::Real(f) => serde_json::Number::from_f64(f).map_or(Value::Null, Value::Number),
        ValueRef::Text(t) => text(&String::from_utf8_lossy(t)),
        ValueRef::Blob(b) => json!({ "__blob": b.len() }),
    }
}

/// A statement's rows, while they fit in `fill`.
fn read_set(stmt: &mut rusqlite::Statement, fill: &mut Fill) -> rusqlite::Result<ResultSet> {
    let columns: Vec<Column> = stmt.columns().map(|c| Column { name: c.name().to_string(), ty: c.decl_type().unwrap_or("").to_string() }).collect();
    let n = columns.len();
    let mut set = ResultSet { columns, ..Default::default() };
    let mut rows = stmt.raw_query();
    while let Some(row) = rows.next()? {
        if fill.full() {
            set.more = true;
            break;
        }
        let cells: Vec<Value> = (0..n).map(|i| row.get_ref(i).map_or(Value::Null, cell)).collect();
        fill.add(&cells);
        set.rows.push(cells);
    }
    Ok(set)
}

/// A foreign key as SQLite lists it.
struct Key {
    table: String,
    cols: Vec<String>,
    to: Vec<String>,
    on_delete: String,
}

/// The foreign keys of `name`. `REFERENCES t` without columns means t's primary key.
fn foreign_keys(c: &Connection, name: &str) -> rusqlite::Result<Vec<Key>> {
    let mut stmt = c.prepare(&format!("PRAGMA foreign_key_list({})", qi(name)))?;
    let rows: Vec<(i64, String, String, Option<String>, String)> =
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(6)?)))?.collect::<Result<_, _>>()?;
    let mut keys: Vec<(i64, Key)> = Vec::new();
    for (id, table, from, to, on_delete) in rows {
        if keys.last().is_none_or(|(last, _)| *last != id) {
            keys.push((id, Key { table, cols: Vec::new(), to: Vec::new(), on_delete }));
        }
        let k = &mut keys.last_mut().expect("pushed above").1;
        k.cols.push(from);
        k.to.extend(to);
    }
    let mut keys: Vec<Key> = keys.into_iter().map(|(_, k)| k).collect();
    for k in keys.iter_mut().filter(|k| k.to.is_empty()) {
        let mut stmt = c.prepare(&format!("PRAGMA table_info({})", qi(&k.table)))?;
        let mut pk: Vec<(i64, String)> = stmt.query_map([], |r| Ok((r.get(5)?, r.get(1)?)))?.collect::<Result<_, _>>()?;
        pk.retain(|(n, _)| *n > 0);
        pk.sort();
        k.to = pk.into_iter().map(|(_, n)| n).collect();
    }
    Ok(keys)
}

#[derive(Deserialize)]
pub struct Op {
    sql: String,
    expect: Option<u64>,
}

pub fn parse_ops(ops: Vec<Value>) -> Result<Vec<Op>, String> {
    ops.into_iter().map(serde_json::from_value).collect::<Result<_, _>>().map_err(|e| e.to_string())
}

/// Run Pending Edits inside a transaction the caller opened; on an error the caller rolls back.
pub fn run_ops(c: &Connection, ops: &[Op]) -> Result<u64, String> {
    let mut total = 0;
    for (i, op) in ops.iter().enumerate() {
        match c.execute(&op.sql, []) {
            Ok(n) if op.expect.is_none_or(|e| e == n as u64) => total += n as u64,
            Ok(n) => return Err(format!("statement {} matched {n} rows, not {}: the row changed since it was loaded", i + 1, op.expect.unwrap_or(0))),
            Err(e) => return Err(format!("statement {}: {e}", i + 1)),
        }
    }
    Ok(total)
}

impl Lite {
    pub async fn on<T: Send + 'static>(&self, f: impl FnOnce(&Connection) -> Result<T, String> + Send + 'static) -> Result<T, String> {
        let conn = self.conn.clone();
        tauri::async_runtime::spawn_blocking(move || f(&conn.lock().unwrap())).await.map_err(|e| e.to_string())?
    }

    pub fn cancel(&self) {
        self.interrupt.interrupt();
    }

    pub async fn schema(&self) -> Result<Vec<Group>, String> {
        self.on(|c| {
            let mut stmt = c.prepare("SELECT type, name FROM sqlite_master WHERE type IN ('table', 'view') ORDER BY name").map_err(|e| e.to_string())?;
            let list: Vec<(String, String)> =
                stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(|e| e.to_string())?.collect::<Result<_, _>>().map_err(|e| e.to_string())?;
            let objects = list
                .into_iter()
                .map(|(ty, name)| {
                    let kind = if name.starts_with("sqlite_") { "system" } else if ty == "view" { "view" } else { "table" };
                    // A local dev file: counting is cheap enough to show in the tree.
                    let count = (kind != "view").then(|| c.query_row(&format!("SELECT count(*) FROM {}", qi(&name)), [], |r| r.get::<_, i64>(0)).ok()).flatten();
                    Obj { name, kind, count: count.map(|n| n as u64) }
                })
                .collect();
            Ok(vec![Group { name: "main".into(), objects }])
        })
        .await
    }

    pub async fn structure(&self, _group: &str, name: &str, kind: &str) -> Result<Structure, String> {
        let (name, kind) = (name.to_string(), kind.to_string());
        self.on(move |c| {
            let e = |e: rusqlite::Error| e.to_string();
            let mut stmt = c.prepare(&format!("PRAGMA table_info({})", qi(&name))).map_err(e)?;
            let mut cols: Vec<(i64, ColInfo)> = stmt
                .query_map([], |r| {
                    let pk: i64 = r.get(5)?;
                    Ok((pk, ColInfo { name: r.get(1)?, ty: r.get(2)?, nullable: r.get::<_, i64>(3)? == 0, default: r.get(4)?, pk: pk > 0 }))
                })
                .map_err(e)?
                .collect::<Result<_, _>>()
                .map_err(e)?;
            let mut pks: Vec<(i64, String)> = cols.iter().filter(|(p, _)| *p > 0).map(|(p, c)| (*p, c.name.clone())).collect();
            pks.sort();
            let sql: String = c
                .query_row("SELECT coalesce(sql, '') FROM sqlite_master WHERE name = ?1", [&name], |r| r.get(0))
                .unwrap_or_default();
            let without_rowid = sql.to_ascii_uppercase().contains("WITHOUT ROWID");
            let key = match kind.as_str() {
                "table" | "system" if !pks.is_empty() => pks.into_iter().map(|(_, n)| n).collect(),
                "table" | "system" if !without_rowid => vec!["rowid".to_string()],
                _ => Vec::new(),
            };
            let mut stmt = c.prepare("SELECT name, coalesce(sql, '') FROM sqlite_master WHERE type = 'index' AND tbl_name = ?1 ORDER BY name").map_err(e)?;
            let indexes: Vec<Named> =
                stmt.query_map([&name], |r| Ok(Named { name: r.get(0)?, def: r.get(1)? })).map_err(e)?.collect::<Result<_, _>>().map_err(e)?;
            let fks = foreign_keys(c, &name)
                .map_err(e)?
                .into_iter()
                .map(|k| {
                    let cols = k.cols.join(", ");
                    Fk { name: cols.clone(), def: format!("FOREIGN KEY ({cols}) REFERENCES {}({})", k.table, k.to.join(", ")), cols: k.cols, group: "main".into(), table: k.table, to: k.to }
                })
                .collect();
            let mut stmt = c.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map_err(e)?;
            let tables: Vec<String> = stmt.query_map([], |r| r.get(0)).map_err(e)?.collect::<Result<_, _>>().map_err(e)?;
            let mut refs = Vec::new();
            for t in tables {
                for k in foreign_keys(c, &t).map_err(e)? {
                    if k.table.eq_ignore_ascii_case(&name) {
                        refs.push(Ref { group: "main".into(), table: t.clone(), cols: k.cols, to: k.to, on_delete: k.on_delete });
                    }
                }
            }
            let mut ddl = format!("{sql};");
            for i in indexes.iter().filter(|i| !i.def.is_empty()) {
                ddl += &format!("\n{};", i.def);
            }
            Ok(Structure { columns: cols.drain(..).map(|(_, c)| c).collect(), key, indexes, fks, refs, ddl, ..Default::default() })
        })
        .await
    }

    pub async fn rows(&self, req: &RowsReq) -> Result<Page, String> {
        let rowid = req.key == ["rowid"];
        let from = qi(&req.name);
        let sql = page_sql(Dialect::Std, &from, req, rowid)?;
        let count = if req.filter.trim().is_empty() { format!("SELECT count(*) FROM {from}") } else { format!("SELECT count(*) FROM {from} WHERE {}", req.filter.trim()) };
        self.on(move |c| {
            let mut stmt = c.prepare(&sql).map_err(|e| e.to_string())?;
            let mut set = read_set(&mut stmt, &mut Fill::new(PAGE_READ)).map_err(|e| e.to_string())?;
            let more = set.rows.len() > PAGE;
            set.rows.truncate(PAGE);
            let total = c.query_row(&count, [], |r| r.get::<_, i64>(0)).ok().map(|n| n as u64);
            Ok(Page { columns: set.columns, rows: set.rows, more, total })
        })
        .await
    }

    pub async fn run(&self, sql: &str, _scope: Option<&str>, _read_only: bool, limit: Limit) -> Result<Vec<ResultSet>, String> {
        let sql = sql.to_string();
        self.on(move |c| {
            let mut sets = Vec::new();
            let mut fill = Fill::new(limit);
            let mut batch = Batch::new(c, &sql);
            while let Some(mut stmt) = batch.next().map_err(|e| e.to_string())? {
                if stmt.column_count() == 0 {
                    let n = stmt.raw_execute().map_err(|e| e.to_string())?;
                    sets.push(ResultSet { affected: Some(n as u64), ..Default::default() });
                } else {
                    let set = read_set(&mut stmt, &mut fill).map_err(|e| e.to_string())?;
                    let stop = set.more;
                    sets.push(set);
                    // Out of room: the statements after it don't run, as on Postgres and MySQL.
                    if stop {
                        break;
                    }
                }
            }
            Ok(sets)
        })
        .await
    }

    pub async fn apply(&self, ops: Vec<Value>) -> Result<u64, String> {
        let ops = parse_ops(ops)?;
        self.on(move |c| {
            c.execute_batch("BEGIN").map_err(|e| e.to_string())?;
            let total = run_ops(c, &ops).inspect_err(|_| {
                let _ = c.execute_batch("ROLLBACK");
            });
            let total = total.map_err(|f| format!("{f}. Nothing was written."))?;
            c.execute_batch("COMMIT").map_err(|e| e.to_string())?;
            Ok(total)
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: Limit = Limit::Bytes(super::super::HOLD);

    fn temp_db() -> (PathBuf, Lite) {
        let path = std::env::temp_dir().join(format!("tri-db-test-{}-{}.db", std::process::id(), rand_suffix()));
        let c = Connection::open(&path).unwrap();
        c.execute_batch(
            "CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL, plan TEXT);
             CREATE TABLE tags (name TEXT, colour TEXT);
             INSERT INTO users (email, plan) VALUES ('a@x', 'free'), ('b@x', 'pro');
             INSERT INTO tags VALUES ('work', '#f00');",
        )
        .unwrap();
        drop(c);
        let (lite, _) = open(path.to_str().unwrap(), "/", false).unwrap();
        (path, lite)
    }

    fn rand_suffix() -> u128 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
    }

    #[tokio::test]
    async fn browse_edit_and_guard() {
        let (path, db) = temp_db();
        let tree = db.schema().await.unwrap();
        assert_eq!(tree[0].objects.iter().map(|o| (o.name.as_str(), o.count)).collect::<Vec<_>>(), [("tags", Some(1)), ("users", Some(2))]);

        let s = db.structure("main", "users", "table").await.unwrap();
        assert_eq!(s.key, ["id"]);
        assert_eq!(db.structure("main", "tags", "table").await.unwrap().key, ["rowid"]);

        let req = RowsReq { group: "main".into(), name: "users".into(), offset: 0, filter: "plan = 'pro'".into(), sort: None, desc: false, key: s.key.clone() };
        let page = db.rows(&req).await.unwrap();
        assert_eq!((page.rows.len(), page.total), (1, Some(1)));
        assert_eq!(page.rows[0][1], "b@x");

        // The original value no longer matches: nothing is written.
        let stale = vec![json!({ "sql": "UPDATE \"users\" SET \"plan\" = 'team' WHERE \"id\" = 1 AND \"plan\" IS 'pro'", "expect": 1 })];
        assert!(db.apply(stale).await.unwrap_err().contains("changed since"));
        let ok = vec![
            json!({ "sql": "UPDATE \"users\" SET \"plan\" = 'team' WHERE \"id\" = 1 AND \"plan\" IS 'free'", "expect": 1 }),
            json!({ "sql": "DELETE FROM \"tags\" WHERE rowid = 1", "expect": 1 }),
        ];
        assert_eq!(db.apply(ok).await.unwrap(), 2);

        let sets = db.run("SELECT plan FROM users ORDER BY id; UPDATE users SET plan = plan", None, false, ALL).await.unwrap();
        assert_eq!(sets[0].rows, [[json!("team")], [json!("pro")]]);
        assert_eq!(sets[1].affected, Some(2));
        drop(db);
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn foreign_keys_both_ways_and_schema_changes() {
        let (path, db) = temp_db();
        let ddl = |sql: &str| json!({ "sql": sql });
        db.apply(vec![
            ddl("CREATE TABLE \"orders\" (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users ON DELETE CASCADE)"),
            ddl("ALTER TABLE \"tags\" ADD COLUMN \"kind\" TEXT"),
        ])
        .await
        .unwrap();
        let orders = db.structure("main", "orders", "table").await.unwrap();
        // `REFERENCES users` names no column: it is the primary key.
        assert_eq!((orders.fks[0].table.as_str(), &orders.fks[0].cols[..], &orders.fks[0].to[..]), ("users", &["user_id".to_string()][..], &["id".to_string()][..]));
        let users = db.structure("main", "users", "table").await.unwrap();
        assert_eq!(users.refs, [Ref { group: "main".into(), table: "orders".into(), cols: vec!["user_id".into()], to: vec!["id".into()], on_delete: "CASCADE".into() }]);
        assert_eq!(db.structure("main", "tags", "table").await.unwrap().columns.len(), 3);
        drop(db);
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn queries_read_every_row_until_the_limit() {
        let (path, db) = temp_db();
        let series = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000) SELECT i, 'row ' || i FROM n";
        let all = db.run(series, None, false, ALL).await.unwrap();
        assert_eq!((all[0].rows.len(), all[0].more), (5000, false));
        assert_eq!(all[0].rows[4999], [json!(5000), json!("row 5000")]);
        // Past the limit the set stops and says so, and the statements after it don't run.
        let cut = db.run(&format!("{series}; UPDATE users SET plan = 'x'"), None, false, Limit::Bytes(64 * 1024)).await.unwrap();
        assert_eq!(cut.len(), 1);
        assert!(cut[0].more && cut[0].rows.len() < 5000);
        assert_eq!(db.run("SELECT count(*) FROM users WHERE plan = 'x'", None, false, ALL).await.unwrap()[0].rows[0][0], json!(0));
        drop(db);
        let _ = std::fs::remove_file(path);
    }
}
