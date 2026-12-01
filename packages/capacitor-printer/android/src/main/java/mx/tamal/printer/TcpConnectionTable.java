package mx.tamal.printer;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * The open connections of the app, by the id the web side holds.
 *
 * <p>A web page can be reloaded while a connection is open, and then nobody closes it. So the
 * table is small on purpose: opening one more than {@link #LIMIT} closes the oldest.
 */
public final class TcpConnectionTable {

    public static final int LIMIT = 8;

    // In the order they were opened.
    private final Map<String, TcpConnection> connections = new LinkedHashMap<>();

    public String add(TcpConnection connection) {
        String id = UUID.randomUUID().toString();
        TcpConnection evicted = null;
        synchronized (connections) {
            connections.put(id, connection);
            if (connections.size() > LIMIT) {
                String oldest = connections.keySet().iterator().next();
                evicted = connections.remove(oldest);
            }
        }
        if (evicted != null) evicted.close();
        return id;
    }

    public TcpConnection get(String id) {
        synchronized (connections) {
            return connections.get(id);
        }
    }

    public TcpConnection remove(String id) {
        synchronized (connections) {
            return connections.remove(id);
        }
    }

    public int size() {
        synchronized (connections) {
            return connections.size();
        }
    }

    /** Closes everything: the app is going away. */
    public void closeAll() {
        List<TcpConnection> all;
        synchronized (connections) {
            all = new ArrayList<>(connections.values());
            connections.clear();
        }
        for (TcpConnection connection : all) connection.close();
    }
}
