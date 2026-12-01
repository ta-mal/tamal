package mx.tamal.printer;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.ConnectException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.Test;

public class TcpSenderTest {

    /** Stands in for a printer: accepts one connection and returns everything it was sent. */
    private static Future<byte[]> acceptOneJob(ServerSocket server, ExecutorService executor) {
        return executor.submit(() -> {
            try (Socket client = server.accept(); InputStream in = client.getInputStream()) {
                ByteArrayOutputStream received = new ByteArrayOutputStream();
                byte[] buffer = new byte[8192];
                int n;
                while ((n = in.read(buffer)) != -1) {
                    received.write(buffer, 0, n);
                }
                return received.toByteArray();
            }
        });
    }

    @Test
    public void sendsEveryByteAndClosesTheConnection() throws Exception {
        ExecutorService executor = Executors.newSingleThreadExecutor();
        try (ServerSocket server = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            Future<byte[]> printer = acceptOneJob(server, executor);

            // ESC @, "Piña" in PC850, line feed, partial cut, drawer kick.
            byte[] job = {
                0x1B, 0x40, 0x50, 0x69, (byte) 0xA4, 0x61, 0x0A, 0x1D, 0x56, 0x42, 0x00, 0x1B, 0x70, 0x00, 0x19, (byte) 0xFA
            };
            int sent = TcpSender.send("127.0.0.1", server.getLocalPort(), job, 5000);

            assertEquals(job.length, sent);
            assertArrayEquals(job, printer.get(10, TimeUnit.SECONDS));
        } finally {
            executor.shutdownNow();
        }
    }

    @Test
    public void sendsAJobLargerThanOnePacket() throws Exception {
        ExecutorService executor = Executors.newSingleThreadExecutor();
        try (ServerSocket server = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            Future<byte[]> printer = acceptOneJob(server, executor);

            byte[] job = new byte[200_000];
            for (int i = 0; i < job.length; i++) {
                job[i] = (byte) (i % 251);
            }
            TcpSender.send("127.0.0.1", server.getLocalPort(), job, 5000);

            assertArrayEquals(job, printer.get(10, TimeUnit.SECONDS));
        } finally {
            executor.shutdownNow();
        }
    }

    @Test
    public void failsFastWhenNothingListens() throws Exception {
        int freePort;
        try (ServerSocket server = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            freePort = server.getLocalPort();
        }
        long started = System.nanoTime();
        assertThrows(ConnectException.class, () -> TcpSender.send("127.0.0.1", freePort, new byte[] {0x0A}, 5000));
        assertTrue("a refused connection must not wait for the timeout", System.nanoTime() - started < 3_000_000_000L);
    }

    @Test
    public void rejectsAnImpossiblePort() {
        assertThrows(IllegalArgumentException.class, () -> TcpSender.send("127.0.0.1", 70000, new byte[] {0x0A}, 1000));
    }
}
