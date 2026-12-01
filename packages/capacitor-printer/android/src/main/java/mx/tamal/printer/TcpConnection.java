package mx.tamal.printer;

import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.InetSocketAddress;
import java.net.NoRouteToHostException;
import java.net.Socket;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.util.Arrays;
import java.util.Locale;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * A conversation with a printer over one TCP connection: write the job, read what the printer
 * answers (its status, the confirmation that it finished), close.
 *
 * <p>{@link TcpSender} only writes, which cannot tell a printed ticket from one a printer with
 * no paper swallowed. This keeps the connection open so the app can ask. Every method blocks:
 * never call one on the main thread.
 */
public final class TcpConnection {

    /** Closes a socket whose write did not finish in time: Java has no timeout for a write. */
    private static final ScheduledExecutorService WATCHDOG = Executors.newSingleThreadScheduledExecutor(runnable -> {
        Thread thread = new Thread(runnable, "tamal-printer-watchdog");
        thread.setDaemon(true);
        return thread;
    });

    private final Socket socket;
    private final InputStream in;
    private final OutputStream out;

    private TcpConnection(Socket socket) throws IOException {
        this.socket = socket;
        this.in = socket.getInputStream();
        this.out = socket.getOutputStream();
    }

    public static TcpConnection open(String host, int port, int timeoutMs) throws IOException {
        if (port < 1 || port > 65535) {
            throw new IllegalArgumentException("The port must be between 1 and 65535.");
        }
        Socket socket = new Socket();
        try {
            socket.connect(new InetSocketAddress(host, port), Math.max(1, timeoutMs));
            // A status question is three bytes: send it now, not when a buffer fills.
            socket.setTcpNoDelay(true);
            return new TcpConnection(socket);
        } catch (IOException | RuntimeException e) {
            try {
                socket.close();
            } catch (IOException ignored) {
                // Nothing was open.
            }
            throw e;
        }
    }

    /**
     * Writes every byte, or fails with a {@link SocketTimeoutException} when the printer stops
     * taking them. After a timeout the connection is closed: part of the job is on its way and
     * nothing more can be said through it.
     *
     * @return how many bytes were written
     */
    public int write(byte[] data, int timeoutMs) throws IOException {
        AtomicBoolean timedOut = new AtomicBoolean(false);
        ScheduledFuture<?> watchdog = WATCHDOG.schedule(
            () -> {
                timedOut.set(true);
                close();
            },
            Math.max(1, timeoutMs),
            TimeUnit.MILLISECONDS
        );
        try {
            out.write(data);
            out.flush();
            return data.length;
        } catch (IOException e) {
            if (timedOut.get()) {
                throw new SocketTimeoutException("The printer stopped taking data.");
            }
            throw e;
        } finally {
            watchdog.cancel(false);
        }
    }

    /**
     * Gives what the printer has sent, up to {@code maxBytes}. Waits up to {@code timeoutMs}
     * for the first byte and gives an empty array when none came: silence is an answer, not an
     * error.
     *
     * @throws EOFException when the printer closed the connection
     */
    public byte[] read(int maxBytes, int timeoutMs) throws IOException {
        byte[] buffer = new byte[Math.max(1, maxBytes)];
        socket.setSoTimeout(Math.max(1, timeoutMs));
        int count;
        try {
            count = in.read(buffer);
        } catch (SocketTimeoutException e) {
            return new byte[0];
        }
        if (count < 0) {
            throw new EOFException("The printer closed the connection.");
        }
        return Arrays.copyOf(buffer, count);
    }

    /** Closes the connection. Safe to call twice, and from another thread to unblock a read. */
    public void close() {
        try {
            socket.close();
        } catch (IOException ignored) {
            // Already closed.
        }
    }

    public boolean isClosed() {
        return socket.isClosed();
    }

    /**
     * What a failure means for a person trying to print, as the stable code the app branches on:
     * REFUSED (something is at that address and it is not a printer port), UNREACHABLE (no way
     * to that address: no Wi-Fi, another network), TIMEOUT (no answer), CLOSED (the connection
     * was open and ended), INVALID_PORT, FAILED.
     */
    public static String codeOf(Throwable error) {
        String message = String.valueOf(error.getMessage()).toLowerCase(Locale.ROOT);
        if (error instanceof IllegalArgumentException) return "INVALID_PORT";
        if (error instanceof SocketTimeoutException) return "TIMEOUT";
        if (error instanceof UnknownHostException || error instanceof NoRouteToHostException) {
            return "UNREACHABLE";
        }
        if (error instanceof ConnectException) {
            // Android reports "network is unreachable" and "no route to host" as a
            // ConnectException too, with the reason in its message.
            boolean noWay = message.contains("unreach") || message.contains("no route") || message.contains("enonet");
            return noWay ? "UNREACHABLE" : "REFUSED";
        }
        if (error instanceof EOFException) return "CLOSED";
        if (error instanceof SocketException) {
            boolean ended =
                message.contains("reset") ||
                message.contains("broken pipe") ||
                message.contains("closed") ||
                message.contains("abort") ||
                message.contains("epipe");
            if (ended) return "CLOSED";
            if (message.contains("unreach") || message.contains("no route")) return "UNREACHABLE";
        }
        return "FAILED";
    }
}
