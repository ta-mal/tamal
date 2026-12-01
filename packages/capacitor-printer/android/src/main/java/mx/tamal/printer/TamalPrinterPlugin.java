package mx.tamal.printer;

import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.net.ConnectException;
import java.net.SocketTimeoutException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "TamalPrinter")
public class TamalPrinterPlugin extends Plugin {

    // One job at a time, in order, off the main thread.
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void sendTcp(PluginCall call) {
        String host = call.getString("host");
        String encoded = call.getString("data");
        if (host == null || host.isEmpty()) {
            call.reject("host is required", "INVALID_ARGUMENT");
            return;
        }
        byte[] data;
        try {
            data = Base64.decode(encoded == null ? "" : encoded, Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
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
            } catch (IllegalArgumentException e) {
                call.reject(e.getMessage(), "INVALID_PORT");
            } catch (ConnectException e) {
                call.reject("The printer refused the connection.", "REFUSED", e);
            } catch (SocketTimeoutException e) {
                call.reject("No answer from the printer in time.", "TIMEOUT", e);
            } catch (Exception e) {
                call.reject(String.valueOf(e.getMessage()), "FAILED", e);
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        executor.shutdown();
    }
}
