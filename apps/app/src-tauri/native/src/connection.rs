//! A conversation with a printer over one TCP connection: write the job, read what the printer
//! answers (its status, the confirmation that it finished), close.
//!
//! `printer::send_tcp` only writes, which cannot tell a printed ticket from one a printer with
//! no paper swallowed. This keeps the connection open so the app can ask.

use std::collections::{HashMap, VecDeque};
use std::io::{ErrorKind, Read, Write};
use std::net::{Shutdown, TcpStream, ToSocketAddrs};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;

/// Why a printer could not be talked to, as the stable code the app branches on and a message
/// for the log.
///
/// - `REFUSED`: something is at that address and it is not a printer port.
/// - `UNREACHABLE`: there is no way to that address (no Wi-Fi, another network, a name that
///   does not resolve).
/// - `TIMEOUT`: nothing answered in time.
/// - `CLOSED`: the connection was open and ended, or its id is not known.
/// - `FAILED`: anything else.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PrinterError {
    pub code: &'static str,
    pub message: String,
}

impl PrinterError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    fn from_io(error: &std::io::Error) -> Self {
        let code = match error.kind() {
            ErrorKind::ConnectionRefused => "REFUSED",
            ErrorKind::TimedOut | ErrorKind::WouldBlock => "TIMEOUT",
            ErrorKind::HostUnreachable
            | ErrorKind::NetworkUnreachable
            | ErrorKind::NetworkDown
            | ErrorKind::AddrNotAvailable => "UNREACHABLE",
            ErrorKind::ConnectionReset
            | ErrorKind::ConnectionAborted
            | ErrorKind::BrokenPipe
            | ErrorKind::NotConnected
            | ErrorKind::UnexpectedEof => "CLOSED",
            _ => "FAILED",
        };
        Self::new(code, error.to_string())
    }
}

/// A read or a write never waits forever, whatever the caller asked for.
fn bounded(timeout: Duration) -> Duration {
    timeout.clamp(Duration::from_millis(1), Duration::from_secs(120))
}

fn connect(host: &str, port: u16, timeout: Duration) -> Result<TcpStream, PrinterError> {
    let addresses = (host, port)
        .to_socket_addrs()
        .map_err(|e| PrinterError::new("UNREACHABLE", format!("cannot resolve {host}: {e}")))?;

    let mut last = PrinterError::new("UNREACHABLE", format!("{host} has no address"));
    for address in addresses {
        match TcpStream::connect_timeout(&address, bounded(timeout)) {
            Ok(stream) => {
                // A status question is three bytes: send it now, not when a buffer fills.
                let _ = stream.set_nodelay(true);
                return Ok(stream);
            }
            Err(e) => last = PrinterError::from_io(&e),
        }
    }
    Err(last)
}

/// Opening one more connection than this closes the oldest. A web page can be reloaded while
/// a connection is open, and then nobody closes it.
pub const LIMIT: usize = 8;

#[derive(Default)]
struct Table {
    next_id: u32,
    open: HashMap<u32, Arc<TcpStream>>,
    /// In the order they were opened.
    order: VecDeque<u32>,
}

/// The open connections of the app, by the id the web side holds.
///
/// The table is only locked to look a connection up: a read that waits for the kitchen
/// printer does not hold up a ticket for the bar.
#[derive(Default)]
pub struct Connections {
    table: Mutex<Table>,
}

impl Connections {
    pub fn new() -> Self {
        Self::default()
    }

    fn table(&self) -> std::sync::MutexGuard<'_, Table> {
        // A panic while the lock was held cannot leave the table half-changed in a way that
        // matters here, so keep serving.
        self.table.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn get(&self, id: u32) -> Result<Arc<TcpStream>, PrinterError> {
        self.table()
            .open
            .get(&id)
            .cloned()
            .ok_or_else(|| PrinterError::new("CLOSED", "this connection is not open"))
    }

    /// Opens a connection and gives its id.
    pub fn open(&self, host: &str, port: u16, timeout: Duration) -> Result<u32, PrinterError> {
        let stream = Arc::new(connect(host, port, timeout)?);
        let mut evicted = None;
        let id = {
            let mut table = self.table();
            table.next_id = table.next_id.wrapping_add(1);
            let id = table.next_id;
            table.open.insert(id, stream);
            table.order.push_back(id);
            if table.order.len() > LIMIT {
                if let Some(oldest) = table.order.pop_front() {
                    evicted = table.open.remove(&oldest);
                }
            }
            id
        };
        if let Some(stream) = evicted {
            let _ = stream.shutdown(Shutdown::Both);
        }
        Ok(id)
    }

    /// Writes every byte. Returns how many were written.
    pub fn write(&self, id: u32, data: &[u8], timeout: Duration) -> Result<usize, PrinterError> {
        let stream = self.get(id)?;
        stream
            .set_write_timeout(Some(bounded(timeout)))
            .map_err(|e| PrinterError::from_io(&e))?;
        let mut writer: &TcpStream = &stream;
        writer
            .write_all(data)
            .and_then(|()| writer.flush())
            .map_err(|e| PrinterError::from_io(&e))?;
        Ok(data.len())
    }

    /// Gives what the printer has sent, up to `max_bytes`. Waits up to `timeout` for the first
    /// byte and gives nothing when none came: silence is an answer, not an error. Fails with
    /// `CLOSED` when the printer hung up.
    pub fn read(
        &self,
        id: u32,
        max_bytes: usize,
        timeout: Duration,
    ) -> Result<Vec<u8>, PrinterError> {
        let stream = self.get(id)?;
        stream
            .set_read_timeout(Some(bounded(timeout)))
            .map_err(|e| PrinterError::from_io(&e))?;
        let mut buffer = vec![0u8; max_bytes.clamp(1, 65536)];
        let mut reader: &TcpStream = &stream;
        match reader.read(&mut buffer) {
            Ok(0) => Err(PrinterError::new(
                "CLOSED",
                "the printer closed the connection",
            )),
            Ok(count) => {
                buffer.truncate(count);
                Ok(buffer)
            }
            // Unix says WouldBlock and Windows says TimedOut when the time runs out.
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {
                Ok(Vec::new())
            }
            Err(e) => Err(PrinterError::from_io(&e)),
        }
    }

    /// Closes a connection. Closing one that is not open is not an error.
    pub fn close(&self, id: u32) {
        let stream = {
            let mut table = self.table();
            table.order.retain(|open| *open != id);
            table.open.remove(&id)
        };
        if let Some(stream) = stream {
            let _ = stream.shutdown(Shutdown::Both);
        }
    }

    pub fn len(&self) -> usize {
        self.table().open.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::thread;
    use std::time::Instant;

    const WAIT: Duration = Duration::from_secs(5);

    /// Stands in for a printer that answers: it keeps what it is sent and replies to the two
    /// questions the app asks, `DLE EOT n` (status, one byte) and `GS r 1` (job finished, one
    /// byte). With `answers` off it takes the bytes and says nothing, like the cheapest ones.
    struct AnsweringPrinter {
        port: u16,
        received: Arc<Mutex<Vec<u8>>>,
        clients: Arc<Mutex<Vec<TcpStream>>>,
        stopped: Arc<AtomicBool>,
    }

    impl AnsweringPrinter {
        fn start(answers: bool) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").expect("bind a local port");
            let port = listener.local_addr().expect("local address").port();
            let received = Arc::new(Mutex::new(Vec::new()));
            let clients = Arc::new(Mutex::new(Vec::new()));
            let stopped = Arc::new(AtomicBool::new(false));

            let (all, open, stop) = (received.clone(), clients.clone(), stopped.clone());
            thread::spawn(move || {
                for socket in listener.incoming() {
                    if stop.load(Ordering::SeqCst) {
                        return;
                    }
                    let Ok(mut socket) = socket else { return };
                    if let Ok(copy) = socket.try_clone() {
                        open.lock().expect("clients").push(copy);
                    }
                    let all = all.clone();
                    thread::spawn(move || {
                        let mut buffer = [0u8; 8192];
                        loop {
                            let count = match socket.read(&mut buffer) {
                                Ok(0) | Err(_) => return,
                                Ok(count) => count,
                            };
                            let chunk = &buffer[..count];
                            all.lock().expect("received").extend_from_slice(chunk);
                            if !answers {
                                continue;
                            }
                            let mut reply = Vec::new();
                            for window in chunk.windows(3) {
                                if window[0] == 0x10 && window[1] == 0x04 {
                                    reply.push(0x12);
                                }
                                if window[0] == 0x1D && window[1] == 0x72 && window[2] == 0x01 {
                                    reply.push(0x00);
                                }
                            }
                            if !reply.is_empty() && socket.write_all(&reply).is_err() {
                                return;
                            }
                        }
                    });
                }
            });

            Self {
                port,
                received,
                clients,
                stopped,
            }
        }

        fn bytes(&self) -> Vec<u8> {
            self.received.lock().expect("received").clone()
        }

        fn wait_for(&self, count: usize) -> Vec<u8> {
            let started = Instant::now();
            while self.bytes().len() < count && started.elapsed() < WAIT {
                thread::sleep(Duration::from_millis(10));
            }
            self.bytes()
        }

        /// Hangs up on every client, as a printer does when it is switched off.
        fn hang_up(&self) {
            for client in self.clients.lock().expect("clients").drain(..) {
                let _ = client.shutdown(Shutdown::Both);
            }
        }
    }

    impl Drop for AnsweringPrinter {
        fn drop(&mut self) {
            self.stopped.store(true, Ordering::SeqCst);
            self.hang_up();
            // Wake the accept loop so it sees the flag and ends.
            let _ = TcpStream::connect(("127.0.0.1", self.port));
        }
    }

    #[test]
    fn asks_for_the_status_and_reads_the_answer_on_the_same_connection() {
        let printer = AnsweringPrinter::start(true);
        let connections = Connections::new();
        let id = connections.open("127.0.0.1", printer.port, WAIT).expect("open");

        // DLE EOT 2: how are you?
        assert_eq!(connections.write(id, &[0x10, 0x04, 0x02], WAIT), Ok(3));
        assert_eq!(connections.read(id, 64, WAIT), Ok(vec![0x12]));

        // A job, then GS r 1: tell me when you are done.
        let job: Vec<u8> = vec![
            0x1B, 0x40, 0x50, 0x69, 0xA4, 0x61, 0x0A, 0x1D, 0x56, 0x42, 0x00, 0x1D, 0x72, 0x01,
        ];
        assert_eq!(connections.write(id, &job, WAIT), Ok(job.len()));
        assert_eq!(connections.read(id, 64, WAIT), Ok(vec![0x00]));

        let mut expected = vec![0x10, 0x04, 0x02];
        expected.extend_from_slice(&job);
        assert_eq!(printer.wait_for(expected.len()), expected);

        connections.close(id);
        assert!(connections.is_empty());
    }

    #[test]
    fn silence_is_an_empty_read_and_the_connection_stays_usable() {
        let printer = AnsweringPrinter::start(false);
        let connections = Connections::new();
        let id = connections.open("127.0.0.1", printer.port, WAIT).expect("open");

        connections.write(id, &[0x10, 0x04, 0x02], WAIT).expect("write");
        let started = Instant::now();
        assert_eq!(
            connections.read(id, 64, Duration::from_millis(300)),
            Ok(Vec::new())
        );
        assert!(started.elapsed() >= Duration::from_millis(250));

        // The job still goes out after a read that got nothing.
        assert_eq!(connections.write(id, &[0x0A], WAIT), Ok(1));
        assert_eq!(printer.wait_for(4).len(), 4);
        connections.close(id);
    }

    #[test]
    fn says_so_when_the_printer_hangs_up() {
        let printer = AnsweringPrinter::start(true);
        let connections = Connections::new();
        let id = connections.open("127.0.0.1", printer.port, WAIT).expect("open");

        connections.write(id, &[0x10, 0x04, 0x02], WAIT).expect("write");
        assert_eq!(connections.read(id, 64, WAIT), Ok(vec![0x12]));
        printer.hang_up();

        let error = connections.read(id, 64, WAIT).expect_err("the printer hung up");
        assert_eq!(error.code, "CLOSED");
        connections.close(id);
    }

    #[test]
    fn names_a_refused_connection() {
        // Bind to learn a free port, then drop the listener so nothing answers there.
        let port = {
            let listener = TcpListener::bind("127.0.0.1:0").expect("bind a local port");
            listener.local_addr().expect("local address").port()
        };
        let connections = Connections::new();
        let started = Instant::now();

        let error = connections
            .open("127.0.0.1", port, WAIT)
            .expect_err("nothing listens");

        assert_eq!(error.code, "REFUSED");
        // Windows answers a refused loopback connection after about two seconds of retries.
        assert!(started.elapsed() < Duration::from_secs(4));
        assert!(connections.is_empty());
    }

    #[test]
    fn names_a_host_that_does_not_resolve() {
        let connections = Connections::new();
        let error = connections
            .open("no-such-printer.invalid", 9100, Duration::from_secs(1))
            .expect_err("no such host");
        assert_eq!(error.code, "UNREACHABLE");
    }

    #[test]
    fn a_closed_or_unknown_connection_is_closed_not_a_crash() {
        let printer = AnsweringPrinter::start(true);
        let connections = Connections::new();
        let id = connections.open("127.0.0.1", printer.port, WAIT).expect("open");
        connections.close(id);
        connections.close(id);

        assert_eq!(
            connections.write(id, &[0x0A], WAIT).expect_err("closed").code,
            "CLOSED"
        );
        assert_eq!(
            connections.read(9999, 64, WAIT).expect_err("unknown").code,
            "CLOSED"
        );
    }

    #[test]
    fn closes_the_oldest_connection_beyond_the_limit() {
        let printer = AnsweringPrinter::start(true);
        let connections = Connections::new();
        let ids: Vec<u32> = (0..=LIMIT)
            .map(|_| connections.open("127.0.0.1", printer.port, WAIT).expect("open"))
            .collect();

        assert_eq!(connections.len(), LIMIT);
        assert_eq!(
            connections.write(ids[0], &[0x0A], WAIT).expect_err("evicted").code,
            "CLOSED"
        );
        assert_eq!(connections.write(ids[1], &[0x0A], WAIT), Ok(1));
        for id in ids {
            connections.close(id);
        }
        assert!(connections.is_empty());
    }

    #[test]
    fn serialises_an_error_as_a_code_and_a_message() {
        let error = PrinterError::new("TIMEOUT", "no answer");
        assert_eq!(
            serde_json::to_string(&error).expect("json"),
            r#"{"code":"TIMEOUT","message":"no answer"}"#
        );
    }
}
