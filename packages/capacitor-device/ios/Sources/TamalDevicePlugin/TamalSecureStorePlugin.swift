import Capacitor
import Foundation

/// The device credential of a paired POS, in the iOS Keychain (`Keychain.swift`).
@objc(TamalSecureStorePlugin)
public class TamalSecureStorePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "TamalSecureStorePlugin"
    public let jsName = "TamalSecureStore"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise),
    ]

    /// One service per app, so a second app of ours on the same iPad has its own secrets.
    private let service = (Bundle.main.bundleIdentifier ?? "mx.tamal.app") + ".secrets"

    private static func key(_ call: CAPPluginCall) -> String? {
        guard let key = call.getString("key"), !key.isEmpty else {
            call.reject("key is required", "INVALID_ARGUMENT")
            return nil
        }
        return key
    }

    @objc func get(_ call: CAPPluginCall) {
        guard let key = Self.key(call) else { return }
        switch Keychain.get(service: service, key: key) {
        case .success(let value):
            // `NSNull` reaches the web app as null: "there is none".
            call.resolve(["value": value ?? NSNull()])
        case .failure(let error):
            call.reject(error.message, error.code)
        }
    }

    @objc func set(_ call: CAPPluginCall) {
        guard let key = Self.key(call) else { return }
        guard let value = call.getString("value") else {
            call.reject("value is required", "INVALID_ARGUMENT")
            return
        }
        switch Keychain.set(service: service, key: key, value: value) {
        case .success:
            call.resolve()
        case .failure(let error):
            call.reject(error.message, error.code)
        }
    }

    @objc func remove(_ call: CAPPluginCall) {
        guard let key = Self.key(call) else { return }
        switch Keychain.remove(service: service, key: key) {
        case .success:
            call.resolve()
        case .failure(let error):
            call.reject(error.message, error.code)
        }
    }
}
