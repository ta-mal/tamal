import Capacitor
import Foundation

@objc(TamalPrinterPlugin)
public class TamalPrinterPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "TamalPrinterPlugin"
    public let jsName = "TamalPrinter"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "sendTcp", returnType: CAPPluginReturnPromise)
    ]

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
}
