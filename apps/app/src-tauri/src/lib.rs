//! The desktop shell: a window around the web app, plus the things a web page cannot do on its
//! own: talking to a printer over a socket, keeping a real SQLite file and keeping a secret in
//! the system's credential store. The work is in the `tamal-native` crate; this file only
//! exposes it to the web app as commands.
//!
//! Every command is `async` so a slow printer or disk never freezes the window.

use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use serde_json::Value;
use tamal_native::connection::{Connections, PrinterError};
use tamal_native::db::{self, Connection, Row, Statement};
use tamal_native::printer;
use tamal_native::secrets::{Secrets, SystemStore};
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

/// Opens a connection to a printer that stays open: the app writes the job on it and reads
/// what the printer answers. `printer_write`, `printer_read` and `printer_close` take its id.
#[tauri::command(async)]
fn printer_open(
    state: State<'_, Connections>,
    host: String,
    port: u16,
    timeout_ms: Option<u64>,
) -> Result<u32, PrinterError> {
    let timeout = Duration::from_millis(timeout_ms.unwrap_or(5000));
    state.open(&host, port, timeout)
}

#[tauri::command(async)]
fn printer_write(
    state: State<'_, Connections>,
    id: u32,
    data: Vec<u8>,
    timeout_ms: Option<u64>,
) -> Result<usize, PrinterError> {
    let timeout = Duration::from_millis(timeout_ms.unwrap_or(5000));
    state.write(id, &data, timeout)
}

/// What the printer sent, or nothing when it stayed silent for `timeout_ms`.
#[tauri::command(async)]
fn printer_read(
    state: State<'_, Connections>,
    id: u32,
    max_bytes: Option<usize>,
    timeout_ms: Option<u64>,
) -> Result<Vec<u8>, PrinterError> {
    let timeout = Duration::from_millis(timeout_ms.unwrap_or(1000));
    state.read(id, max_bytes.unwrap_or(256), timeout)
}

#[tauri::command(async)]
fn printer_close(state: State<'_, Connections>, id: u32) -> Result<(), PrinterError> {
    state.close(id);
    Ok(())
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

/// The system's credential store (the login Keychain, the Credential Manager), where the
/// device credential of a paired POS is kept. `null` means "there is none"; an error means
/// the store could not be read, which the app never treats as "not paired".
type SecretStore = Secrets<SystemStore>;

#[tauri::command(async)]
fn secret_get(state: State<'_, SecretStore>, key: String) -> Result<Option<String>, String> {
    state.get(&key)
}

#[tauri::command(async)]
fn secret_set(state: State<'_, SecretStore>, key: String, value: String) -> Result<(), String> {
    state.set(&key, &value)
}

#[tauri::command(async)]
fn secret_remove(state: State<'_, SecretStore>, key: String) -> Result<(), String> {
    state.remove(&key)
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let connection = db::open(&dir.join("tamal.db"))?;
            app.manage(Db(Mutex::new(connection)));
            app.manage(Connections::new());
            // One group of credentials per app: its identifier (`tauri.conf.json`).
            let service = app.config().identifier.clone();
            app.manage(Secrets::new(SystemStore::new(&service)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            print_tcp,
            printer_open,
            printer_write,
            printer_read,
            printer_close,
            db_version,
            db_query,
            db_batch,
            secret_get,
            secret_set,
            secret_remove
        ])
        .run(tauri::generate_context!())
        .expect("error while running the Tamal desktop shell");
}
