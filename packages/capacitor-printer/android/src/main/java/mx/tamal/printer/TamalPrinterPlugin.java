package mx.tamal.printer;

import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "TamalPrinter")
public class TamalPrinterPlugin extends Plugin {

    // Off the main thread, and one thread per call in progress: a read that waits for the
    // kitchen printer must not hold up a ticket for the bar.
    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final TcpConnectionTable connections = new TcpConnectionTable();

    private static byte[] decode(PluginCall call) {
        String encoded = call.getString("data");
        try {
            return Base64.decode(encoded == null ? "" : encoded, Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private static void reject(PluginCall call, Exception error) {
        String code = TcpConnection.codeOf(error);
        String message;
        switch (code) {
            case "REFUSED":
                message = "The printer refused the connection.";
                break;
            case "TIMEOUT":
                message = "No answer from the printer in time.";
                break;
            case "UNREACHABLE":
                message = "The printer cannot be reached.";
                break;
            case "CLOSED":
                message = "The printer closed the connection.";
                break;
            default:
                message = String.valueOf(error.getMessage());
        }
        call.reject(message, code, error);
    }

    @PluginMethod
    public void sendTcp(PluginCall call) {
        String host = call.getString("host");
        if (host == null || host.isEmpty()) {
            call.reject("host is required", "INVALID_ARGUMENT");
            return;
        }
        byte[] data = decode(call);
        if (data == null) {
            call.reject("data must be base64", "INVALID_ARGUMENT");
            return;
        }
        int port = call.getInt("port", 9100);
        int timeoutMs = call.getInt("timeoutMs", 5000);

        executor.execute(() -> {
            try {
                int sent = TcpSender.send(host, port, data, timeoutMs);
                JSObject result = new JSObject();
                result.put("bytesSent", sent);
                call.resolve(result);
            } catch (Exception e) {
                reject(call, e);
            }
        });
    }

    /** Opens a connection that stays open: write, read and close take the id it gives. */
    @PluginMethod
    public void open(PluginCall call) {
        String host = call.getString("host");
        if (host == null || host.isEmpty()) {
            call.reject("host is required", "INVALID_ARGUMENT");
            return;
        }
        int port = call.getInt("port", 9100);
        int timeoutMs = call.getInt("timeoutMs", 5000);

        executor.execute(() -> {
            try {
                JSObject result = new JSObject();
                result.put("id", connections.add(TcpConnection.open(host, port, timeoutMs)));
                call.resolve(result);
            } catch (Exception e) {
                reject(call, e);
            }
        });
    }

    @PluginMethod
    public void write(PluginCall call) {
        TcpConnection connection = connections.get(call.getString("id", ""));
        if (connection == null) {
            call.reject("This connection is not open.", "CLOSED");
            return;
        }
        byte[] data = decode(call);
        if (data == null) {
            call.reject("data must be base64", "INVALID_ARGUMENT");
            return;
        }
        int timeoutMs = call.getInt("timeoutMs", 5000);

        executor.execute(() -> {
            try {
                JSObject result = new JSObject();
                result.put("bytesSent", connection.write(data, timeoutMs));
                call.resolve(result);
            } catch (Exception e) {
                reject(call, e);
            }
        });
    }

    @PluginMethod
    public void read(PluginCall call) {
        TcpConnection connection = connections.get(call.getString("id", ""));
        if (connection == null) {
            call.reject("This connection is not open.", "CLOSED");
            return;
        }
        int maxBytes = call.getInt("maxBytes", 256);
        int timeoutMs = call.getInt("timeoutMs", 1000);

        executor.execute(() -> {
            try {
                JSObject result = new JSObject();
                byte[] data = connection.read(maxBytes, timeoutMs);
                result.put("data", Base64.encodeToString(data, Base64.NO_WRAP));
                call.resolve(result);
            } catch (Exception e) {
                reject(call, e);
            }
        });
    }

    @PluginMethod
    public void close(PluginCall call) {
        TcpConnection connection = connections.remove(call.getString("id", ""));
        if (connection != null) connection.close();
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        connections.closeAll();
        executor.shutdown();
    }
}
