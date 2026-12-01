package mx.tamal.printer;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;

/** Writes bytes to a TCP port and closes the connection: all a network thermal printer needs. */
public final class TcpSender {

    private TcpSender() {}

    /**
     * Blocks until every byte is handed to the system or the timeout passes. Never call it on
     * the main thread.
     *
     * @return how many bytes were sent
     */
    public static int send(String host, int port, byte[] data, int timeoutMs) throws IOException {
        if (port < 1 || port > 65535) {
            throw new IllegalArgumentException("The port must be between 1 and 65535.");
        }
        try (Socket socket = new Socket()) {
            socket.connect(new InetSocketAddress(host, port), timeoutMs);
            socket.setSoTimeout(timeoutMs);
            OutputStream out = socket.getOutputStream();
            out.write(data);
            out.flush();
            // Close our side so the printer sees the end of the job.
            socket.shutdownOutput();
            return data.length;
        }
    }
}
