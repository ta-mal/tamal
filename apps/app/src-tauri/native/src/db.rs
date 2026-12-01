//! The local database on desktop: one SQLite file in the app's data folder.
//!
//! `query` and `batch` mirror the `LocalDb` interface of the web app (`src/db/types.ts`).
//! `batch` runs in one transaction. The official Tauri SQL plugin has no transactions, and a
//! POS must never save half an order, so this small module is ours.

use std::path::Path;

use rusqlite::params_from_iter;
use rusqlite::types::Value as SqlValue;
use serde::Deserialize;
use serde_json::{Map, Value};

pub use rusqlite::Connection;

pub type Row = Map<String, Value>;

#[derive(Deserialize)]
pub struct Statement {
    pub sql: String,
    #[serde(default)]
    pub params: Vec<Value>,
}

/// Opens (and creates, the first time) the database file.
pub fn open(path: &Path) -> Result<Connection, String> {
    let connection = Connection::open(path).map_err(|e| e.to_string())?;
    // WAL plus synchronous FULL: a crash or a power cut in the middle of a write loses that
    // write at most, never the file.
    connection
        .pragma_update(None, "journal_mode", "WAL")
        .map_err(|e| e.to_string())?;
    connection
        .pragma_update(None, "synchronous", "FULL")
        .map_err(|e| e.to_string())?;
    // On a Mac an ordinary flush only hands the data to the drive, which may keep it in its
    // own cache for a moment. These ask for the flush that waits for the drive itself, so a
    // power cut cannot take a sale the app already confirmed. They do nothing on Windows.
    connection
        .pragma_update(None, "fullfsync", "ON")
        .map_err(|e| e.to_string())?;
    connection
        .pragma_update(None, "checkpoint_fullfsync", "ON")
        .map_err(|e| e.to_string())?;
    Ok(connection)
}

pub fn version(connection: &Connection) -> Result<String, String> {
    connection
        .query_row("SELECT sqlite_version()", [], |row| row.get(0))
        .map_err(|e| e.to_string())
}

/// JSON to SQLite. Only what the app sends: text, numbers and null.
fn to_sql(value: &Value) -> Result<SqlValue, String> {
    match value {
        Value::Null => Ok(SqlValue::Null),
        Value::String(text) => Ok(SqlValue::Text(text.clone())),
        Value::Bool(flag) => Ok(SqlValue::Integer(i64::from(*flag))),
        Value::Number(number) => match number.as_i64() {
            Some(integer) => Ok(SqlValue::Integer(integer)),
            // A fraction stays a fraction, so a STRICT integer column (money) refuses it.
            None => number
                .as_f64()
                .map(SqlValue::Real)
                .ok_or_else(|| format!("unsupported number: {number}")),
        },
        other => Err(format!("unsupported parameter: {other}")),
    }
}

fn from_sql(value: SqlValue) -> Value {
    match value {
        SqlValue::Null => Value::Null,
        SqlValue::Integer(integer) => Value::from(integer),
        SqlValue::Real(real) => Value::from(real),
        SqlValue::Text(text) => Value::String(text),
        // The app stores no blobs; if one appears, say so instead of guessing an encoding.
        SqlValue::Blob(bytes) => Value::String(format!("<blob of {} bytes>", bytes.len())),
    }
}

fn bind(params: &[Value]) -> Result<Vec<SqlValue>, String> {
    params.iter().map(to_sql).collect()
}

pub fn query(connection: &Connection, sql: &str, params: &[Value]) -> Result<Vec<Row>, String> {
    let mut statement = connection.prepare(sql).map_err(|e| e.to_string())?;
    let names: Vec<String> = statement
        .column_names()
        .into_iter()
        .map(|name| name.to_string())
        .collect();
    let mut rows = statement
        .query(params_from_iter(bind(params)?))
        .map_err(|e| e.to_string())?;

    let mut out = Vec::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let mut object = Map::new();
        for (index, name) in names.iter().enumerate() {
            let value: SqlValue = row.get(index).map_err(|e| e.to_string())?;
            object.insert(name.clone(), from_sql(value));
        }
        out.push(object);
    }
    Ok(out)
}

/// Runs every statement in one transaction. An error anywhere undoes all of them.
pub fn batch(connection: &mut Connection, statements: &[Statement]) -> Result<(), String> {
    let transaction = connection.transaction().map_err(|e| e.to_string())?;
    for statement in statements {
        transaction
            .execute(&statement.sql, params_from_iter(bind(&statement.params)?))
            .map_err(|e| e.to_string())?;
    }
    transaction.commit().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn statement(sql: &str, params: Value) -> Statement {
        Statement {
            sql: sql.to_string(),
            params: params.as_array().cloned().unwrap_or_default(),
        }
    }

    fn memory() -> Connection {
        let mut connection = Connection::open_in_memory().expect("open");
        batch(
            &mut connection,
            &[statement(
                "CREATE TABLE menu_item (id TEXT PRIMARY KEY, name TEXT NOT NULL, price INTEGER NOT NULL) STRICT",
                json!([]),
            )],
        )
        .expect("create table");
        connection
    }

    const INSERT: &str = "INSERT INTO menu_item (id, name, price) VALUES (?, ?, ?)";

    #[test]
    fn stores_and_reads_back_text_with_accents_and_integer_money() {
        let mut connection = memory();
        batch(
            &mut connection,
            &[statement(INSERT, json!(["i1", "Agua de piña", 3000]))],
        )
        .expect("insert");

        let rows = query(
            &connection,
            "SELECT id, name, price FROM menu_item WHERE price > ?",
            &[json!(100)],
        )
        .expect("query");

        assert_eq!(
            Value::from(rows),
            json!([{ "id": "i1", "name": "Agua de piña", "price": 3000 }])
        );
    }

    #[test]
    fn a_failed_batch_changes_nothing() {
        let mut connection = memory();
        batch(
            &mut connection,
            &[statement(INSERT, json!(["i1", "Taco al pastor", 2800]))],
        )
        .expect("insert");

        // Delete everything, then break the primary key: the delete must be undone too.
        let result = batch(
            &mut connection,
            &[
                statement("DELETE FROM menu_item", json!([])),
                statement(INSERT, json!(["i2", "Gringa", 6500])),
                statement(INSERT, json!(["i2", "Gringa", 6500])),
            ],
        );

        assert!(result.is_err());
        let rows = query(&connection, "SELECT id FROM menu_item", &[]).expect("query");
        assert_eq!(Value::from(rows), json!([{ "id": "i1" }]));
    }

    #[test]
    fn a_strict_table_refuses_a_price_with_decimals() {
        let mut connection = memory();
        let result = batch(
            &mut connection,
            &[statement(INSERT, json!(["i1", "Taco", 28.5]))],
        );
        assert!(result.is_err());
    }

    /// The statements the local store of the app sends (`apps/app/src/local/rows.ts`), on this
    /// engine: a guard that undoes the whole batch when a document changed since it was read,
    /// and "mark as waiting unless it already is".
    #[test]
    fn the_shapes_the_local_store_uses() {
        let mut connection = Connection::open_in_memory().expect("open");
        batch(
            &mut connection,
            &[
                statement(
                    "CREATE TABLE pos_order (id TEXT PRIMARY KEY, local_rev INTEGER NOT NULL, doc TEXT NOT NULL) STRICT",
                    json!([]),
                ),
                statement(
                    "CREATE TABLE outbox (entity TEXT NOT NULL, id TEXT NOT NULL, rev INTEGER NOT NULL, since_ms INTEGER NOT NULL, PRIMARY KEY (entity, id)) STRICT, WITHOUT ROWID",
                    json!([]),
                ),
                statement(
                    "CREATE TABLE write_guard (holds INTEGER NOT NULL CHECK (holds = 1)) STRICT",
                    json!([]),
                ),
                statement("INSERT INTO write_guard (holds) VALUES (1)", json!([])),
                statement(
                    "INSERT INTO pos_order (id, local_rev, doc) VALUES (?, ?, ?)",
                    json!(["o1", 1, "one line"]),
                ),
            ],
        )
        .expect("schema");

        let guard = "UPDATE write_guard SET holds = (SELECT COUNT(*) FROM pos_order WHERE id = ? AND local_rev = ?)";
        let save = "UPDATE pos_order SET local_rev = ?, doc = ? WHERE id = ?";
        let wait = "INSERT OR IGNORE INTO outbox (entity, id, rev, since_ms) VALUES (?, ?, ?, ?)";
        let again = "UPDATE outbox SET rev = ? WHERE entity = ? AND id = ?";
        let first_ms: i64 = 1_796_083_200_000;
        let later_ms: i64 = 1_796_083_299_999;

        // The order is at the revision the app read: the change is saved, and waits.
        batch(
            &mut connection,
            &[
                statement(guard, json!(["o1", 1])),
                statement(save, json!([2, "two lines", "o1"])),
                statement(again, json!([2, "order", "o1"])),
                statement(wait, json!(["order", "o1", 2, first_ms])),
            ],
        )
        .expect("a change on the revision that was read");

        // Someone else changed it meanwhile (the app read revision 1): nothing is saved.
        let stale = batch(
            &mut connection,
            &[
                statement(guard, json!(["o1", 1])),
                statement(save, json!([9, "nine lines", "o1"])),
                statement(again, json!([9, "order", "o1"])),
            ],
        );
        assert!(stale.is_err());

        // A second change keeps the moment the first one started waiting.
        batch(
            &mut connection,
            &[
                statement(guard, json!(["o1", 2])),
                statement(save, json!([3, "three lines", "o1"])),
                statement(again, json!([3, "order", "o1"])),
                statement(wait, json!(["order", "o1", 3, later_ms])),
            ],
        )
        .expect("a second change");

        let rows = query(
            &connection,
            "SELECT d.local_rev, d.doc, o.rev, o.since_ms, (SELECT holds FROM write_guard) AS holds FROM pos_order d JOIN outbox o ON o.id = d.id",
            &[],
        )
        .expect("query");
        assert_eq!(
            Value::from(rows),
            json!([{
                "local_rev": 3, "doc": "three lines", "rev": 3, "since_ms": first_ms, "holds": 1
            }])
        );
    }

    #[test]
    fn the_file_survives_reopening() {
        let dir = std::env::temp_dir().join(format!("tamal-db-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let path = dir.join("tamal.db");
        let _ = std::fs::remove_file(&path);

        {
            let mut connection = open(&path).expect("open");
            batch(
                &mut connection,
                &[
                    statement(
                        "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
                        json!([]),
                    ),
                    statement(
                        "INSERT INTO meta (key, value) VALUES (?, ?)",
                        json!(["cursor", "7"]),
                    ),
                ],
            )
            .expect("write");
        }

        let connection = open(&path).expect("reopen");
        let rows = query(
            &connection,
            "SELECT value FROM meta WHERE key = ?",
            &[json!("cursor")],
        )
        .expect("query");
        assert_eq!(Value::from(rows), json!([{ "value": "7" }]));
        // How a saved change is kept: a write-ahead log, and every commit flushed to the disk.
        let journal = query(&connection, "PRAGMA journal_mode", &[]).expect("journal_mode");
        assert_eq!(Value::from(journal), json!([{ "journal_mode": "wal" }]));
        let synchronous = query(&connection, "PRAGMA synchronous", &[]).expect("synchronous");
        assert_eq!(Value::from(synchronous), json!([{ "synchronous": 2 }]));
        assert!(version(&connection).expect("version").starts_with("3."));

        drop(connection);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
