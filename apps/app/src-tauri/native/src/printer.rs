//! Raw printing: open a TCP connection to the printer, write the job, close.

use std::io::Write;
use std::net::{Shutdown, TcpStream, ToSocketAddrs};
use std::time::Duration;

/// Writes `data` to `host:port` and closes the connection. Returns how many bytes were sent.
///
/// It succeeds when the system has accepted every byte. A raw socket cannot tell whether paper
/// came out: a printer that is out of paper still accepts the job.
pub fn send_tcp(host: &str, port: u16, data: &[u8], timeout: Duration) -> Result<usize, String> {
    let addresses = (host, port)
        .to_socket_addrs()
        .map_err(|e| format!("cannot resolve {host}: {e}"))?;

    let mut last_error = format!("{host} has no address");
    for address in addresses {
        match TcpStream::connect_timeout(&address, timeout) {
            Ok(mut stream) => {
                stream
                    .set_write_timeout(Some(timeout))
                    .map_err(|e| e.to_string())?;
                stream.write_all(data).map_err(|e| e.to_string())?;
                stream.flush().map_err(|e| e.to_string())?;
                // Close our side so the printer sees the end of the job. A printer that has
                // already hung up makes this fail, and that is fine: the bytes are out.
                let _ = stream.shutdown(Shutdown::Write);
                return Ok(data.len());
            }
            Err(e) => last_error = e.to_string(),
        }
    }
    Err(last_error)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::net::TcpListener;
    use std::thread;
    use std::time::Instant;

    /// Stands in for a printer: accepts one connection and returns everything it was sent.
    fn fake_printer() -> (u16, thread::JoinHandle<Vec<u8>>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind a local port");
        let port = listener.local_addr().expect("local address").port();
        let handle = thread::spawn(move || {
            let (mut socket, _) = listener.accept().expect("accept");
            let mut received = Vec::new();
            socket.read_to_end(&mut received).expect("read the job");
            received
        });
        (port, handle)
    }

    #[test]
    fn sends_every_byte_and_closes_the_connection() {
        let (port, printer) = fake_printer();
        // ESC @, "Piña" in PC850, line feed, partial cut, drawer kick.
        let job: Vec<u8> = vec![
            0x1B, 0x40, 0x50, 0x69, 0xA4, 0x61, 0x0A, 0x1D, 0x56, 0x42, 0x00, 0x1B, 0x70, 0x00,
            0x19, 0xFA,
        ];

        let sent = send_tcp("127.0.0.1", port, &job, Duration::from_secs(5)).expect("send");

        assert_eq!(sent, job.len());
        assert_eq!(printer.join().expect("printer thread"), job);
    }

    #[test]
    fn sends_a_job_larger_than_one_packet() {
        let (port, printer) = fake_printer();
        let job: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();

        send_tcp("127.0.0.1", port, &job, Duration::from_secs(5)).expect("send");

        assert_eq!(printer.join().expect("printer thread"), job);
    }

    #[test]
    fn fails_when_nothing_listens() {
        // Bind to learn a free port, then drop the listener so nothing answers there.
        let port = {
            let listener = TcpListener::bind("127.0.0.1:0").expect("bind a local port");
            listener.local_addr().expect("local address").port()
        };
        let started = Instant::now();

        let result = send_tcp("127.0.0.1", port, &[0x0A], Duration::from_secs(5));

        assert!(result.is_err());
        // Windows answers a refused loopback connection after about two seconds of retries.
        assert!(started.elapsed() < Duration::from_secs(4));
    }

    #[test]
    fn reports_a_host_that_does_not_resolve() {
        let result = send_tcp(
            "no-such-printer.invalid",
            9100,
            &[0x0A],
            Duration::from_secs(1),
        );
        assert!(result.is_err());
    }
}
