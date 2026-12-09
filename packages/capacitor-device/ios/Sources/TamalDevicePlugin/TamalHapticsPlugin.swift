import Capacitor
import UIKit

/// A touch the hand feels: the system's own "refused" and "worked" patterns. An iPad has no
/// Taptic Engine and does nothing, which is fine: the screen always says it in words too.
@objc(TamalHapticsPlugin)
public class TamalHapticsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "TamalHapticsPlugin"
    public let jsName = "TamalHaptics"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "error", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "success", returnType: CAPPluginReturnPromise),
    ]

    private func notify(_ kind: UINotificationFeedbackGenerator.FeedbackType, _ call: CAPPluginCall) {
        DispatchQueue.main.async {
            UINotificationFeedbackGenerator().notificationOccurred(kind)
        }
        call.resolve()
    }

    @objc func error(_ call: CAPPluginCall) {
        notify(.error, call)
    }

    @objc func success(_ call: CAPPluginCall) {
        notify(.success, call)
    }
}
