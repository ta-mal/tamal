import Foundation
import Network

/// A conversation with a printer over one TCP connection: write the job, read what the printer
/// answers (its status, the confirmation that it finished), close.
///
/// `TcpSender` only writes, which cannot tell a printed ticket from one a printer with no paper
/// swallowed. This keeps the connection open so the app can ask.
///
/// Everything the printer sends is collected as it arrives, so an answer that comes while the
/// app is not reading is not lost, and a read that times out leaves the connection usable.
public final class TcpConnection {
    private let connection: NWConnection
    private let queue: DispatchQueue
    // Only touched on `queue`.
    private var received = Data()
    private var ended: TcpSendError?
    private var pendingRead: (() -> Void)?

    private init(connection: NWConnection, queue: DispatchQueue) {
        self.connection = connection
        self.queue = queue
    }

    /// What a system error means for a person trying to print.
    static func classify(_ error: NWError) -> TcpSendError {
        switch error {
        case .posix(let code):
            switch code {
            case .ECONNREFUSED:
                return .refused
            case .ETIMEDOUT:
                return .timedOut(error.localizedDescription)
            case .EHOSTUNREACH, .ENETUNREACH, .ENETDOWN, .EHOSTDOWN, .EADDRNOTAVAIL:
                return .unreachable(error.localizedDescription)
            case .ECONNRESET, .EPIPE, .ENOTCONN, .ECONNABORTED:
                return .closed
            default:
                return .failed(error.localizedDescription)
            }
        case .dns:
            return .unreachable(error.localizedDescription)
        default:
            return .failed(error.localizedDescription)
        }
    }

    /// Opens the connection. The completion runs once, with the connection or with why not.
    public static func open(
        host: String,
        port: Int,
        timeout: TimeInterval,
        completion: @escaping (Result<TcpConnection, TcpSendError>) -> Void
    ) {
        guard (1...65535).contains(port), let nwPort = NWEndpoint.Port(rawValue: UInt16(port)) else {
            completion(.failure(.invalidPort))
            return
        }

        let queue = DispatchQueue(label: "mx.tamal.printer.connection")
        let connection = NWConnection(host: NWEndpoint.Host(host), port: nwPort, using: .tcp)
        let opened = TcpConnection(connection: connection, queue: queue)
        // Only touched on `queue`.
        var finished = false
        var lastProblem: TcpSendError?

        func finish(_ result: Result<TcpConnection, TcpSendError>) {
            if finished { return }
            finished = true
            if case .failure = result {
                connection.stateUpdateHandler = nil
                connection.cancel()
            }
            completion(result)
        }

        connection.stateUpdateHandler = { state in
            switch state {
            case .ready:
                opened.watch()
                opened.receiveNext()
                finish(.success(opened))
            case .waiting(let error):
                let problem = classify(error)
                if problem == .refused {
                    finish(.failure(.refused))
                } else {
                    // No route yet, or the local network question is still on screen: keep
                    // waiting, and say what was wrong if the time runs out.
                    lastProblem = problem
                }
            case .failed(let error):
                finish(.failure(classify(error)))
            default:
                break
            }
        }

        connection.start(queue: queue)
        queue.asyncAfter(deadline: .now() + timeout) {
            if case .unreachable(let detail)? = lastProblem {
                finish(.failure(.unreachable(detail)))
            } else {
                finish(.failure(.timedOut("")))
            }
        }
    }

    /// After the connection is open: a failure from here on ends every read and write.
    private func watch() {
        connection.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            switch state {
            case .failed(let error):
                self.end(TcpConnection.classify(error))
            case .cancelled:
                self.end(.closed)
            default:
                break
            }
        }
    }

    private func end(_ error: TcpSendError) {
        if ended == nil { ended = error }
        let waiting = pendingRead
        pendingRead = nil
        waiting?()
    }

    private func receiveNext() {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) {
            [weak self] data, _, isComplete, error in
            guard let self else { return }
            if let data, !data.isEmpty { self.received.append(data) }
            if let error {
                self.end(TcpConnection.classify(error))
            } else if isComplete {
                // The printer closed its side.
                self.end(.closed)
            } else {
                let waiting = self.pendingRead
                self.pendingRead = nil
                waiting?()
                self.receiveNext()
            }
        }
    }

    /// Writes every byte. The completion runs once the system has taken all of them.
    public func write(
        _ data: Data,
        timeout: TimeInterval,
        completion: @escaping (Result<Int, TcpSendError>) -> Void
    ) {
        queue.async {
            if let ended = self.ended {
                completion(.failure(ended))
                return
            }
            var finished = false
            func finish(_ result: Result<Int, TcpSendError>) {
                if finished { return }
                finished = true
                completion(result)
            }
            self.connection.send(
                content: data,
                completion: .contentProcessed { error in
                    self.queue.async {
                        if let error {
                            finish(.failure(TcpConnection.classify(error)))
                        } else {
                            finish(.success(data.count))
                        }
                    }
                })
            self.queue.asyncAfter(deadline: .now() + timeout) {
                finish(.failure(.timedOut("")))
            }
        }
    }

    /// Gives what the printer has sent, up to `maxBytes`. Waits up to `timeout` for the first
    /// byte and gives empty data when none came: silence is an answer, not an error. Fails
    /// with `.closed` only when the printer hung up and nothing is left to read.
    public func read(
        maxBytes: Int,
        timeout: TimeInterval,
        completion: @escaping (Result<Data, TcpSendError>) -> Void
    ) {
        queue.async {
            var finished = false
            func deliver() {
                if finished { return }
                if !self.received.isEmpty {
                    finished = true
                    let count = min(max(1, maxBytes), self.received.count)
                    let chunk = self.received.prefix(count)
                    self.received.removeFirst(count)
                    completion(.success(Data(chunk)))
                } else if let ended = self.ended {
                    finished = true
                    completion(.failure(ended))
                }
            }
            deliver()
            if finished { return }
            self.pendingRead = deliver
            self.queue.asyncAfter(deadline: .now() + timeout) {
                if finished { return }
                finished = true
                self.pendingRead = nil
                completion(.success(Data()))
            }
        }
    }

    /// Closes the connection. Safe to call twice.
    public func close() {
        queue.async {
            self.connection.stateUpdateHandler = nil
            self.connection.cancel()
            self.end(.closed)
        }
    }
}

/// The open connections of the app, by the id the web side holds.
///
/// A web page can be reloaded while a connection is open, and then nobody closes it. So the
/// table is small on purpose: opening one more than `limit` closes the oldest.
public final class TcpConnectionTable {
    public static let limit = 8

    private let lock = NSLock()
    private var connections: [String: TcpConnection] = [:]
    private var order: [String] = []

    public init() {}

    public func add(_ connection: TcpConnection) -> String {
        let id = UUID().uuidString
        var evicted: TcpConnection?
        lock.lock()
        connections[id] = connection
        order.append(id)
        if order.count > TcpConnectionTable.limit {
            evicted = connections.removeValue(forKey: order.removeFirst())
        }
        lock.unlock()
        evicted?.close()
        return id
    }

    public func get(_ id: String) -> TcpConnection? {
        lock.lock()
        defer { lock.unlock() }
        return connections[id]
    }

    public func remove(_ id: String) -> TcpConnection? {
        lock.lock()
        defer { lock.unlock() }
        order.removeAll { $0 == id }
        return connections.removeValue(forKey: id)
    }

    public var count: Int {
        lock.lock()
        defer { lock.unlock() }
        return connections.count
    }
}
