package mx.tamal.printer;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.InetAddress;
import java.net.NoRouteToHostException;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.util.ArrayList;
import java.util.List;
import org.junit.After;
import org.junit.Test;

public class TcpConnectionTest {

    /**
     * Stands in for a printer that answers: it keeps what it is sent and replies to the two
     * questions the app asks, DLE EOT n (status, one byte) and GS r 1 (job finished, one byte).
     */
    private static final class AnsweringPrinter implements AutoCloseable {

        private final ServerSocket server = new ServerSocket(0, 16, InetAddress.getLoopbackAddress());
        private final ByteArrayOutputStream received = new ByteArrayOutputStream();
        private final List<Socket> clients = new ArrayList<>();
        private final boolean answers;

        AnsweringPrinter(boolean answers) throws IOException {
            this.answers = answers;
            Thread accept = new Thread(this::acceptLoop, "answering-printer");
            accept.setDaemon(true);
            accept.start();
        }

        int port() {
            return server.getLocalPort();
        }

        private void acceptLoop() {
            while (!server.isClosed()) {
                try {
                    Socket client = server.accept();
                    synchronized (clients) {
                        clients.add(client);
                    }
                    Thread serve = new Thread(() -> serve(client), "answering-printer-client");
                    serve.setDaemon(true);
                    serve.start();
                } catch (IOException e) {
                    return;
                }
            }
        }

        private void serve(Socket client) {
            try {
                InputStream in = client.getInputStream();
                OutputStream out = client.getOutputStream();
                byte[] buffer = new byte[8192];
                int n;
                while ((n = in.read(buffer)) != -1) {
                    synchronized (received) {
                        received.write(buffer, 0, n);
                    }
                    if (!answers) continue;
                    for (int i = 0; i + 2 < n; i++) {
                        if (buffer[i] == 0x10 && buffer[i + 1] == 0x04) out.write(0x12);
                        if (buffer[i] == 0x1D && buffer[i + 1] == 0x72 && buffer[i + 2] == 0x01) out.write(0x00);
                    }
                    out.flush();
                }
            } catch (IOException e) {
                // The client went away.
            }
        }

        byte[] bytes() {
            synchronized (received) {
                return received.toByteArray();
            }
        }

        /** Hangs up on every client, as a printer does when it is switched off. */
        void hangUp() throws IOException {
            synchronized (clients) {
                for (Socket client : clients) client.close();
                clients.clear();
            }
        }

        @Override
        public void close() throws IOException {
            hangUp();
            server.close();
        }
    }

    private final List<TcpConnection> opened = new ArrayList<>();

    private TcpConnection open(int port) throws IOException {
        TcpConnection connection = TcpConnection.open("127.0.0.1", port, 5000);
        opened.add(connection);
        return connection;
    }

    @After
    public void closeEverything() {
        for (TcpConnection connection : opened) connection.close();
    }

    private static void waitFor(AnsweringPrinter printer, int count) throws InterruptedException {
        for (int i = 0; i < 200 && printer.bytes().length < count; i++) Thread.sleep(10);
    }

    @Test
    public void asksForTheStatusAndReadsTheAnswerOnTheSameConnection() throws Exception {
        try (AnsweringPrinter printer = new AnsweringPrinter(true)) {
            TcpConnection connection = open(printer.port());

            // DLE EOT 2: how are you?
            assertEquals(3, connection.write(new byte[] {0x10, 0x04, 0x02}, 5000));
            assertArrayEquals(new byte[] {0x12}, connection.read(64, 5000));

            // A job, then GS r 1: tell me when you are done.
            byte[] job = {
                0x1B, 0x40, 0x50, 0x69, (byte) 0xA4, 0x61, 0x0A, 0x1D, 0x56, 0x42, 0x00, 0x1D, 0x72, 0x01
            };
            assertEquals(job.length, connection.write(job, 5000));
            assertArrayEquals(new byte[] {0x00}, connection.read(64, 5000));

            waitFor(printer, 3 + job.length);
            byte[] all = printer.bytes();
            assertEquals(3 + job.length, all.length);
            assertEquals((byte) 0xA4, all[3 + 4]);
        }
    }

    @Test
    public void silenceIsAnEmptyReadAndTheConnectionStaysUsable() throws Exception {
        try (AnsweringPrinter printer = new AnsweringPrinter(false)) {
            TcpConnection connection = open(printer.port());

            connection.write(new byte[] {0x10, 0x04, 0x02}, 5000);
            long started = System.nanoTime();
            assertEquals(0, connection.read(64, 300).length);
            assertTrue((System.nanoTime() - started) / 1_000_000 >= 250);

            // The job still goes out after a read that got nothing.
            assertEquals(1, connection.write(new byte[] {0x0A}, 5000));
            waitFor(printer, 4);
            assertEquals(4, printer.bytes().length);
        }
    }

    @Test
    public void saysSoWhenThePrinterHangsUp() throws Exception {
        try (AnsweringPrinter printer = new AnsweringPrinter(true)) {
            TcpConnection connection = open(printer.port());

            connection.write(new byte[] {0x10, 0x04, 0x02}, 5000);
            assertArrayEquals(new byte[] {0x12}, connection.read(64, 5000));
            printer.hangUp();

            IOException error = assertThrows(IOException.class, () -> connection.read(64, 5000));
            assertEquals("CLOSED", TcpConnection.codeOf(error));
        }
    }

    @Test
    public void failsFastWhenNothingListens() throws Exception {
        // Bind to learn a free port, then close it so nothing answers there.
        int port;
        try (ServerSocket server = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            port = server.getLocalPort();
        }
        long started = System.nanoTime();
        IOException error = assertThrows(IOException.class, () -> TcpConnection.open("127.0.0.1", port, 5000));
        assertEquals("REFUSED", TcpConnection.codeOf(error));
        assertTrue((System.nanoTime() - started) / 1_000_000 < 3000);
    }

    @Test
    public void refusesAnImpossiblePort() {
        IllegalArgumentException error = assertThrows(
            IllegalArgumentException.class,
            () -> TcpConnection.open("127.0.0.1", 70000, 1000)
        );
        assertEquals("INVALID_PORT", TcpConnection.codeOf(error));
    }

    @Test
    public void aClosedConnectionRefusesToWrite() throws Exception {
        try (AnsweringPrinter printer = new AnsweringPrinter(true)) {
            TcpConnection connection = open(printer.port());
            connection.close();
            assertTrue(connection.isClosed());
            IOException error = assertThrows(IOException.class, () -> connection.write(new byte[] {0x0A}, 1000));
            assertEquals("CLOSED", TcpConnection.codeOf(error));
        }
    }

    @Test
    public void namesEachFailureForTheApp() {
        assertEquals("TIMEOUT", TcpConnection.codeOf(new SocketTimeoutException("connect timed out")));
        assertEquals("REFUSED", TcpConnection.codeOf(new ConnectException("Connection refused")));
        assertEquals(
            "REFUSED",
            TcpConnection.codeOf(new ConnectException("failed to connect: isConnected failed: ECONNREFUSED (Connection refused)"))
        );
        assertEquals(
            "UNREACHABLE",
            TcpConnection.codeOf(new ConnectException("connect failed: ENETUNREACH (Network is unreachable)"))
        );
        assertEquals("UNREACHABLE", TcpConnection.codeOf(new NoRouteToHostException("No route to host")));
        assertEquals("UNREACHABLE", TcpConnection.codeOf(new UnknownHostException("cocina.invalid")));
        assertEquals("CLOSED", TcpConnection.codeOf(new SocketException("Connection reset")));
        assertEquals("CLOSED", TcpConnection.codeOf(new SocketException("Broken pipe")));
        assertEquals("CLOSED", TcpConnection.codeOf(new EOFException("The printer closed the connection.")));
        assertEquals("FAILED", TcpConnection.codeOf(new IOException("something else")));
    }

    @Test
    public void theTableClosesTheOldestConnectionBeyondItsLimit() throws Exception {
        try (AnsweringPrinter printer = new AnsweringPrinter(true)) {
            TcpConnectionTable table = new TcpConnectionTable();
            List<String> ids = new ArrayList<>();
            List<TcpConnection> connections = new ArrayList<>();
            for (int i = 0; i <= TcpConnectionTable.LIMIT; i++) {
                TcpConnection connection = open(printer.port());
                connections.add(connection);
                ids.add(table.add(connection));
            }
            assertEquals(TcpConnectionTable.LIMIT, table.size());
            assertNull(table.get(ids.get(0)));
            assertTrue(connections.get(0).isClosed());
            assertNotNull(table.get(ids.get(1)));

            table.closeAll();
            assertEquals(0, table.size());
            assertTrue(connections.get(1).isClosed());
        }
    }
}
