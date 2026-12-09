import Security
import XCTest

@testable import TamalDevicePlugin

/// The Keychain of the simulator the tests run in. A test bundle with no app around it may be
/// refused by the Keychain (it has no entitlement to its own access group): those runs are
/// skipped, not failed, and the hardware check H14 covers a real device.
final class KeychainTests: XCTestCase {
    private let service = "mx.tamal.device.tests"
    private let key = "deviceCredential"

    private func skipIfKeychainIsClosed(_ error: KeychainError) throws {
        if error.status == errSecMissingEntitlement || error.status == errSecNotAvailable {
            throw XCTSkip("This test bundle may not use the Keychain: \(error.message)")
        }
    }

    private func save(_ value: String, as name: String? = nil) throws {
        if case .failure(let error) = Keychain.set(service: service, key: name ?? key, value: value) {
            try skipIfKeychainIsClosed(error)
            XCTFail(error.message)
        }
    }

    override func tearDown() {
        _ = Keychain.remove(service: service, key: key)
        _ = Keychain.remove(service: service, key: "other")
        super.tearDown()
    }

    func testAValueThatWasNeverSavedIsNilAndNotAnError() throws {
        // Also in a bundle that may not use the Keychain: it never saved anything.
        XCTAssertNil(try Keychain.get(service: service, key: "never-saved").get())
    }

    func testSavesReadsReplacesAndRemoves() throws {
        try save("{\"token\":\"first\"}")
        XCTAssertEqual(try Keychain.get(service: service, key: key).get(), "{\"token\":\"first\"}")

        // Saving again replaces: there is never a second item with the same name.
        try save("segundo: áéíóú ñ")
        XCTAssertEqual(try Keychain.get(service: service, key: key).get(), "segundo: áéíóú ñ")

        XCTAssertNoThrow(try Keychain.remove(service: service, key: key).get())
        XCTAssertNil(try Keychain.get(service: service, key: key).get())
        // Removing what is not there is not an error.
        XCTAssertNoThrow(try Keychain.remove(service: service, key: key).get())
    }

    func testEachNameHasItsOwnValue() throws {
        try save("one")
        try save("two", as: "other")
        XCTAssertEqual(try Keychain.get(service: service, key: key).get(), "one")
        XCTAssertEqual(try Keychain.get(service: service, key: "other").get(), "two")
    }

    func testTheItemNeverLeavesThisDevice() throws {
        try save("stays-here")
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
            kSecReturnAttributes as String: true,
        ]
        var found: CFTypeRef?
        XCTAssertEqual(SecItemCopyMatching(query as CFDictionary, &found), errSecSuccess)
        let attributes = found as? [String: Any]
        XCTAssertEqual(
            attributes?[kSecAttrAccessible as String] as? String,
            kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
        // Not in iCloud Keychain.
        XCTAssertNotEqual(attributes?[kSecAttrSynchronizable as String] as? Bool, true)
    }

    func testALockedKeychainIsToldApartFromAMissingValue() {
        XCTAssertEqual(KeychainError(errSecInteractionNotAllowed).code, "UNAVAILABLE")
        XCTAssertEqual(KeychainError(errSecAuthFailed).code, "FAILED")
    }
}
