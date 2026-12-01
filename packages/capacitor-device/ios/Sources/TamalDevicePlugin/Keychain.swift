import Foundation
import Security

/// Why the Keychain refused. `code` is what the web app reads (`src/index.ts`).
struct KeychainError: Error, Equatable {
    let code: String
    let message: String
    let status: OSStatus

    init(_ status: OSStatus) {
        self.status = status
        // The phone was restarted and nobody has unlocked it yet: the item exists and cannot
        // be read until they do. Not the same as "there is none": the caller tries again.
        let locked = status == errSecInteractionNotAllowed || status == errSecNotAvailable
        self.code = locked ? "UNAVAILABLE" : "FAILED"
        let text = SecCopyErrorMessageString(status, nil) as String? ?? "unknown"
        self.message = "Keychain error \(status): \(text)"
    }
}

/// The device's secrets in the iOS Keychain, as generic passwords of one service.
///
/// Each is `AfterFirstUnlockThisDeviceOnly`: encrypted with a key tied to this device's
/// hardware and to its passcode, not included in a backup or in iCloud Keychain, and readable
/// while the app runs with the screen locked (a POS syncs in the background). Never written
/// to a log: no function here prints a value.
///
/// No Capacitor in this file, so it is tested alone.
enum Keychain {
    private static func item(_ service: String, _ key: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
        ]
    }

    /// The value, or nil when there is none.
    static func get(service: String, key: String) -> Result<String?, KeychainError> {
        var query = item(service, key)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var found: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &found)
        if status == errSecItemNotFound { return .success(nil) }
        // A build that was not signed (a simulator build in CI) has no Keychain of its own.
        // It could never have saved anything, so nothing is saved: an honest "there is none".
        // Saving on such a build fails, loudly, in `set`.
        if status == errSecMissingEntitlement { return .success(nil) }
        guard status == errSecSuccess else { return .failure(KeychainError(status)) }
        guard let data = found as? Data, let value = String(data: data, encoding: .utf8) else {
            return .failure(KeychainError(errSecDecode))
        }
        return .success(value)
    }

    /// Saves the value, replacing the one that was there.
    static func set(service: String, key: String, value: String) -> Result<Void, KeychainError> {
        let data = Data(value.utf8)
        let protection = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let changes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: protection,
        ]
        var status = SecItemUpdate(item(service, key) as CFDictionary, changes as CFDictionary)
        if status == errSecItemNotFound {
            var fresh = item(service, key)
            fresh[kSecValueData as String] = data
            fresh[kSecAttrAccessible as String] = protection
            status = SecItemAdd(fresh as CFDictionary, nil)
        }
        return status == errSecSuccess ? .success(()) : .failure(KeychainError(status))
    }

    /// Removes the value. One that is not there is not an error.
    static func remove(service: String, key: String) -> Result<Void, KeychainError> {
        let status = SecItemDelete(item(service, key) as CFDictionary)
        if status == errSecSuccess || status == errSecItemNotFound { return .success(()) }
        return .failure(KeychainError(status))
    }
}
