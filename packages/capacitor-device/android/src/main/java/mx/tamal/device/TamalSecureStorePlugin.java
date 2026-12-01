package mx.tamal.device;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.security.UnrecoverableKeyException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.crypto.AEADBadTagException;
import javax.crypto.SecretKey;
import org.json.JSONObject;

/**
 * The device credential of a paired POS on Android: sealed with a key of the Android Keystore
 * ({@link KeystoreKey}, {@link SealedValues}) and kept in the app's private preferences. What
 * is on the disk is useless without the key, and the key cannot leave the tablet.
 *
 * Nothing here logs a value, sealed or not.
 */
@CapacitorPlugin(name = "TamalSecureStore")
public class TamalSecureStorePlugin extends Plugin {

    private static final String FILE = "tamal_secure_store";

    // One thread: off the main thread, and two calls never make two keys.
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    private SharedPreferences preferences() {
        return getContext().getSharedPreferences(FILE, Context.MODE_PRIVATE);
    }

    private static String keyOf(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            call.reject("key is required", "INVALID_ARGUMENT");
            return null;
        }
        return key;
    }

    /** True when a sealed value can never be read again, however often it is tried. */
    private static boolean isLostForGood(Exception error) {
        return error instanceof AEADBadTagException
                || error instanceof KeyPermanentlyInvalidatedException
                || error instanceof UnrecoverableKeyException
                || error instanceof IllegalArgumentException; // not base64: not ours
    }

    private static void resolveValue(PluginCall call, String value) {
        JSObject result = new JSObject();
        result.put("value", value == null ? JSONObject.NULL : value);
        call.resolve(result);
    }

    @PluginMethod
    public void get(PluginCall call) {
        String name = keyOf(call);
        if (name == null) return;
        executor.execute(() -> {
            SharedPreferences preferences = preferences();
            String stored = preferences.getString(name, null);
            if (stored == null) {
                resolveValue(call, null);
                return;
            }
            try {
                SecretKey key = KeystoreKey.existing();
                // Sealed text without its key: a backup restored on another tablet.
                if (key == null) throw new AEADBadTagException("the key is not on this device");
                resolveValue(call, SealedValues.open(key, name, Base64.decode(stored, Base64.NO_WRAP)));
            } catch (Exception error) {
                if (isLostForGood(error)) {
                    preferences.edit().remove(name).commit();
                    resolveValue(call, null);
                } else {
                    // The Keystore did not answer. The value may be fine: the caller tries again.
                    call.reject("The Android Keystore is not available.", "UNAVAILABLE", error);
                }
            }
        });
    }

    @PluginMethod
    public void set(PluginCall call) {
        String name = keyOf(call);
        if (name == null) return;
        String value = call.getString("value");
        if (value == null) {
            call.reject("value is required", "INVALID_ARGUMENT");
            return;
        }
        executor.execute(() -> {
            try {
                byte[] sealed = SealedValues.seal(KeystoreKey.getOrCreate(), name, value);
                String text = Base64.encodeToString(sealed, Base64.NO_WRAP);
                // commit, not apply: the call answers only once the value is on the disk.
                if (preferences().edit().putString(name, text).commit()) {
                    call.resolve();
                } else {
                    call.reject("The value could not be written.", "FAILED");
                }
            } catch (Exception error) {
                call.reject("The Android Keystore is not available.", "UNAVAILABLE", error);
            }
        });
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String name = keyOf(call);
        if (name == null) return;
        executor.execute(() -> {
            if (preferences().edit().remove(name).commit()) {
                call.resolve();
            } else {
                call.reject("The value could not be removed.", "FAILED");
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        executor.shutdown();
    }
}
