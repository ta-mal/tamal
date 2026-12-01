import Capacitor
import Foundation

@objc(TamalPrinterPlugin)
public class TamalPrinterPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "TamalPrinterPlugin"
    public let jsName = "TamalPrinter"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "sendTcp", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "write", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "read", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "close", returnType: CAPPluginReturnPromise),
    ]

    private let connections = TcpConnectionTable()

    private static func seconds(_ call: CAPPluginCall, default milliseconds: Int = 5000) -> TimeInterval {
        TimeInterval(max(1, call.getInt("timeoutMs") ?? milliseconds)) / 1000
    }

    @objc func sendTcp(_ call: CAPPluginCall) {
        guard let host = call.getString("host"), !host.isEmpty else {
            call.reject("host is required", "INVALID_ARGUMENT")
            return
        }
        guard let encoded = call.getString("data"), let data = Data(base64Encoded: encoded) else {
            call.reject("data must be base64", "INVALID_ARGUMENT")
            return
        }
        let port = call.getInt("port") ?? 9100
        let timeout = TimeInterval(call.getInt("timeoutMs") ?? 5000) / 1000

        TcpSender.send(host: host, port: port, data: data, timeout: timeout) { result in
            switch result {
            case .success(let bytesSent):
                call.resolve(["bytesSent": bytesSent])
            case .failure(let error):
                call.reject(error.message, error.code)
            }
        }
    }

    /// Opens a connection that stays open: `write`, `read` and `close` take the id it gives.
    @objc func open(_ call: CAPPluginCall) {
        guard let host = call.getString("host"), !host.isEmpty else {
            call.reject("host is required", "INVALID_ARGUMENT")
            return
        }
        let port = call.getInt("port") ?? 9100
        TcpConnection.open(host: host, port: port, timeout: Self.seconds(call)) { result in
            switch result {
            case .success(let connection):
                call.resolve(["id": self.connections.add(connection)])
            case .failure(let error):
                call.reject(error.message, error.code)
            }
        }
    }

    @objc func write(_ call: CAPPluginCall) {
        guard let connection = connections.get(call.getString("id") ?? "") else {
            call.reject("This connection is not open.", "CLOSED")
            return
        }
        guard let encoded = call.getString("data"), let data = Data(base64Encoded: encoded) else {
            call.reject("data must be base64", "INVALID_ARGUMENT")
            return
        }
        connection.write(data, timeout: Self.seconds(call)) { result in
            switch result {
            case .success(let bytesSent):
                call.resolve(["bytesSent": bytesSent])
            case .failure(let error):
                call.reject(error.message, error.code)
            }
        }
    }

    @objc func read(_ call: CAPPluginCall) {
        guard let connection = connections.get(call.getString("id") ?? "") else {
            call.reject("This connection is not open.", "CLOSED")
            return
        }
        let maxBytes = call.getInt("maxBytes") ?? 256
        connection.read(maxBytes: maxBytes, timeout: Self.seconds(call, default: 1000)) { result in
            switch result {
            case .success(let data):
                call.resolve(["data": data.base64EncodedString()])
            case .failure(let error):
                call.reject(error.message, error.code)
            }
        }
    }

    @objc func close(_ call: CAPPluginCall) {
        connections.remove(call.getString("id") ?? "")?.close()
        call.resolve()
    }
}
