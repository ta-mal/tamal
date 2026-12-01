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
        assert!(version(&connection).expect("version").starts_with("3."));

        drop(connection);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
