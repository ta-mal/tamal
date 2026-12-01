package mx.tamal.device;

import android.os.Build;
import android.view.HapticFeedbackConstants;
import android.view.View;
import com.getcapacitor.Bridge;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * A touch the hand feels: the system's own "refused" and "worked" patterns, through the view,
 * which needs no permission and respects the person's setting for touch feedback. A tablet
 * with no vibration motor does nothing, which is fine: the screen says it in words too.
 */
@CapacitorPlugin(name = "TamalHaptics")
public class TamalHapticsPlugin extends Plugin {

    private void perform(PluginCall call, int feedback) {
        Bridge bridge = getBridge();
        View view = bridge == null ? null : bridge.getWebView();
        // On the view's own thread: a view is only touched from there.
        if (view != null) view.post(() -> view.performHapticFeedback(feedback));
        call.resolve();
    }

    @PluginMethod
    public void error(PluginCall call) {
        // REJECT and CONFIRM exist from Android 11; before it, the nearest the system has.
        perform(
                call,
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                        ? HapticFeedbackConstants.REJECT
                        : HapticFeedbackConstants.LONG_PRESS);
    }

    @PluginMethod
    public void success(PluginCall call) {
        perform(
                call,
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                        ? HapticFeedbackConstants.CONFIRM
                        : HapticFeedbackConstants.VIRTUAL_KEY);
    }
}
