import Foundation
import Network

public enum TcpSendError: Error, Equatable {
    case invalidPort
    /// Something answered at that address and said no: it is on, and it is not a printer port.
    case refused
    /// Nothing answered in time.
    case timedOut(String)
    /// There is no way to that address from here: no Wi-Fi, another network, a wrong address.
    case unreachable(String)
    /// The connection was open and the other side ended it.
    case closed
    case failed(String)

    /// A stable code the app can branch on, and a message for the log.
    public var code: String {
        switch self {
        case .invalidPort: return "INVALID_PORT"
        case .refused: return "REFUSED"
        case .timedOut: return "TIMEOUT"
        case .unreachable: return "UNREACHABLE"
        case .closed: return "CLOSED"
        case .failed: return "FAILED"
        }
    }

    public var message: String {
        switch self {
        case .invalidPort: return "The port must be between 1 and 65535."
        case .refused: return "The printer refused the connection."
        case .timedOut(let detail): return "No answer from the printer in time. \(detail)"
        case .unreachable(let detail): return "The printer cannot be reached. \(detail)"
        case .closed: return "The printer closed the connection."
        case .failed(let detail): return detail
        }
    }
}

/// Writes bytes to a TCP port and closes the connection: all a network thermal printer needs.
///
/// Network.framework is Apple's supported API for this. The first connection to a local address
/// makes iOS ask the user for local network access (`NSLocalNetworkUsageDescription`); until
/// they answer, the connection waits, which is why a waiting connection is not an error yet.
public enum TcpSender {
    public static func send(
        host: String,
        port: Int,
        data: Data,
        timeout: TimeInterval,
        completion: @escaping (Result<Int, TcpSendError>) -> Void
    ) {
        guard (1...65535).contains(port), let nwPort = NWEndpoint.Port(rawValue: UInt16(port)) else {
            completion(.failure(.invalidPort))
            return
        }

        let queue = DispatchQueue(label: "mx.tamal.printer.tcp")
        let connection = NWConnection(host: NWEndpoint.Host(host), port: nwPort, using: .tcp)
        // Only touched on `queue`.
        var finished = false
        var lastProblem = ""

        func finish(_ result: Result<Int, TcpSendError>) {
            if finished { return }
            finished = true
            connection.stateUpdateHandler = nil
            connection.cancel()
            completion(result)
        }

        connection.stateUpdateHandler = { state in
            switch state {
            case .ready:
                // `isComplete` closes our side after the last byte, so the printer sees the end
                // of the job. The completion runs once the system has taken all the data.
                connection.send(
                    content: data,
                    contentContext: .finalMessage,
                    isComplete: true,
                    completion: .contentProcessed { error in
                        if let error {
                            finish(.failure(.failed(error.localizedDescription)))
                        } else {
                            finish(.success(data.count))
                        }
                    })
            case .waiting(let error):
                if case .posix(let code) = error, code == .ECONNREFUSED {
                    finish(.failure(.refused))
                } else {
                    // No route yet, or the local network question is still on screen.
                    lastProblem = error.localizedDescription
                }
            case .failed(let error):
                if case .posix(let code) = error, code == .ECONNREFUSED {
                    finish(.failure(.refused))
                } else {
                    finish(.failure(.failed(error.localizedDescription)))
                }
            default:
                break
            }
        }

        connection.start(queue: queue)
        queue.asyncAfter(deadline: .now() + timeout) {
            finish(.failure(.timedOut(lastProblem)))
        }
    }
}
