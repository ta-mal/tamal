//! The desktop shell: a window around the web app, plus the two things a web page cannot do
//! on its own, printing to a socket and keeping a real SQLite file. The work is in the
//! `tamal-native` crate; this file only exposes it to the web app as commands.
//!
//! Every command is `async` so a slow printer or disk never freezes the window.

use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use serde_json::Value;
use tamal_native::db::{self, Connection, Row, Statement};
use tamal_native::printer;
use tauri::{Manager, State};

/// The one connection to the local database, shared by every command.
struct Db(Mutex<Connection>);

fn lock<'a>(state: &'a State<'_, Db>) -> Result<MutexGuard<'a, Connection>, String> {
    state.0.lock()
        .map_err(|_| "the database lock is poisoned".to_string())
}

#[tauri::command(async)]
fn print_tcp(
    host: String,
    port: u16,
    data: Vec<u8>,
    timeout_ms: Option<u64>,
) -> Result<usize, String> {
    let timeout = Duration::from_millis(timeout_ms.unwrap_or(5000));
    printer::send_tcp(&host, port, &data, timeout)
}

#[tauri::command(async)]
fn db_version(state: State<'_, Db>) -> Result<String, String> {
    let connection = lock(&state)?;
    db::version(&connection)
}

#[tauri::command(async)]
fn db_query(state: State<'_, Db>, sql: String, params: Vec<Value>) -> Result<Vec<Row>, String> {
    let connection = lock(&state)?;
    db::query(&connection, &sql, &params)
}

#[tauri::command(async)]
fn db_batch(state: State<'_, Db>, statements: Vec<Statement>) -> Result<(), String> {
    let mut connection = lock(&state)?;
    db::batch(&mut connection, &statements)
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let connection = db::open(&dir.join("tamal.db"))?;
            app.manage(Db(Mutex::new(connection)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            print_tcp, db_version, db_query, db_batch
        ])
        .run(tauri::generate_context!())
        .expect("error while running the Tamal desktop shell");
}
