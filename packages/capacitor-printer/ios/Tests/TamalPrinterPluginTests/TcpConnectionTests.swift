import Network
import XCTest

@testable import TamalPrinterPlugin

/// Stands in for a printer that answers: it keeps what it is sent and replies to the two
/// questions the app asks, `DLE EOT n` (status, one byte) and `GS r 1` (job finished, one byte).
final class AnsweringPrinter {
    private let listener: NWListener
    private let queue = DispatchQueue(label: "mx.tamal.printer.answering")
    private var received = Data()
    private var clients: [NWConnection] = []
    /// When false the printer takes the bytes and says nothing, like the cheapest ones.
    var answers = true

    init() throws {
        listener = try NWListener(using: .tcp, on: .any)
    }

    func start() throws -> Int {
        let ready = XCTestExpectation(description: "listening")
        listener.stateUpdateHandler = { state in
            if case .ready = state { ready.fulfill() }
        }
        listener.newConnectionHandler = { [weak self] connection in
            guard let self else { return }
            self.clients.append(connection)
            connection.start(queue: self.queue)
            self.read(from: connection)
        }
        listener.start(queue: queue)
        guard XCTWaiter().wait(for: [ready], timeout: 5) == .completed, let port = listener.port
        else {
            throw XCTSkip("could not open a local port")
        }
        return Int(port.rawValue)
    }

    private func read(from connection: NWConnection) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) {
            [weak self] data, _, isComplete, error in
            guard let self else { return }
            if let data {
                self.received.append(data)
                if self.answers { self.answer(data, on: connection) }
            }
            if isComplete || error != nil {
                connection.cancel()
            } else {
                self.read(from: connection)
            }
        }
    }

    private func answer(_ data: Data, on connection: NWConnection) {
        let bytes = [UInt8](data)
        var reply = Data()
        for (index, byte) in bytes.enumerated() where index + 2 < bytes.count {
            if byte == 0x10, bytes[index + 1] == 0x04 { reply.append(0x12) }
            if byte == 0x1D, bytes[index + 1] == 0x72, bytes[index + 2] == 0x01 { reply.append(0x00) }
        }
        if !reply.isEmpty {
            connection.send(content: reply, completion: .contentProcessed { _ in })
        }
    }

    /// Hangs up on every client, as a printer does when it is switched off.
    func hangUp() {
        queue.sync {
            for client in clients { client.cancel() }
            clients.removeAll()
        }
    }

    var bytes: Data { queue.sync { received } }

    func stop() { listener.cancel() }
}

final class TcpConnectionTests: XCTestCase {
    private func open(port: Int, timeout: TimeInterval = 5) throws -> TcpConnection {
        let done = expectation(description: "opened")
        var outcome: Result<TcpConnection, TcpSendError>?
        TcpConnection.open(host: "127.0.0.1", port: port, timeout: timeout) { result in
            outcome = result
            done.fulfill()
        }
        wait(for: [done], timeout: timeout + 5)
        return try XCTUnwrap(outcome).get()
    }

    private func write(_ bytes: [UInt8], to connection: TcpConnection) -> Result<Int, TcpSendError>? {
        let done = expectation(description: "written")
        var outcome: Result<Int, TcpSendError>?
        connection.write(Data(bytes), timeout: 5) { result in
            outcome = result
            done.fulfill()
        }
        wait(for: [done], timeout: 10)
        return outcome
    }

    private func read(from connection: TcpConnection, timeout: TimeInterval) -> Result<Data, TcpSendError>? {
        let done = expectation(description: "read")
        var outcome: Result<Data, TcpSendError>?
        connection.read(maxBytes: 64, timeout: timeout) { result in
            outcome = result
            done.fulfill()
        }
        wait(for: [done], timeout: timeout + 5)
        return outcome
    }

    func testAsksForTheStatusAndReadsTheAnswerOnTheSameConnection() throws {
        let printer = try AnsweringPrinter()
        let port = try printer.start()
        defer { printer.stop() }
        let connection = try open(port: port)
        defer { connection.close() }

        // DLE EOT 2: how are you?
        XCTAssertEqual(write([0x10, 0x04, 0x02], to: connection), .success(3))
        XCTAssertEqual(read(from: connection, timeout: 5), .success(Data([0x12])))

        // A job, then GS r 1: tell me when you are done.
        let job: [UInt8] = [0x1B, 0x40, 0x50, 0x69, 0xA4, 0x61, 0x0A, 0x1D, 0x56, 0x42, 0x00, 0x1D, 0x72, 0x01]
        XCTAssertEqual(write(job, to: connection), .success(job.count))
        XCTAssertEqual(read(from: connection, timeout: 5), .success(Data([0x00])))
        XCTAssertEqual(printer.bytes, Data([0x10, 0x04, 0x02] + job))
    }

    func testSilenceIsAnEmptyReadAndTheConnectionStaysUsable() throws {
        let printer = try AnsweringPrinter()
        printer.answers = false
        let port = try printer.start()
        defer { printer.stop() }
        let connection = try open(port: port)
        defer { connection.close() }

        XCTAssertEqual(write([0x10, 0x04, 0x02], to: connection), .success(3))
        let started = Date()
        XCTAssertEqual(read(from: connection, timeout: 0.3), .success(Data()))
        XCTAssertGreaterThan(Date().timeIntervalSince(started), 0.25)

        // The job still goes out after a read that got nothing.
        XCTAssertEqual(write([0x0A], to: connection), .success(1))
    }

    func testSaysSoWhenThePrinterHangsUp() throws {
        let printer = try AnsweringPrinter()
        let port = try printer.start()
        defer { printer.stop() }
        let connection = try open(port: port)
        defer { connection.close() }

        XCTAssertEqual(write([0x10, 0x04, 0x02], to: connection), .success(3))
        XCTAssertEqual(read(from: connection, timeout: 5), .success(Data([0x12])))
        printer.hangUp()
        XCTAssertEqual(read(from: connection, timeout: 5), .failure(.closed))
    }

    func testFailsFastWhenNothingListens() throws {
        let printer = try AnsweringPrinter()
        let port = try printer.start()
        printer.stop()
        Thread.sleep(forTimeInterval: 0.2)

        let done = expectation(description: "refused")
        var failure: TcpSendError?
        let started = Date()
        TcpConnection.open(host: "127.0.0.1", port: port, timeout: 5) { result in
            if case .failure(let error) = result { failure = error }
            done.fulfill()
        }
        wait(for: [done], timeout: 10)
        XCTAssertEqual(failure, .refused)
        XCTAssertLessThan(Date().timeIntervalSince(started), 3)
    }

    func testAClosedConnectionRefusesToWrite() throws {
        let printer = try AnsweringPrinter()
        let port = try printer.start()
        defer { printer.stop() }
        let connection = try open(port: port)
        connection.close()
        XCTAssertEqual(write([0x0A], to: connection), .failure(.closed))
    }

    func testTheTableClosesTheOldestConnectionBeyondItsLimit() throws {
        let printer = try AnsweringPrinter()
        let port = try printer.start()
        defer { printer.stop() }
        let table = TcpConnectionTable()

        var ids: [String] = []
        for _ in 0...TcpConnectionTable.limit {
            ids.append(table.add(try open(port: port)))
        }
        XCTAssertEqual(table.count, TcpConnectionTable.limit)
        XCTAssertNil(table.get(ids[0]))
        XCTAssertNotNil(table.get(ids[1]))
        for id in ids { table.remove(id)?.close() }
        XCTAssertEqual(table.count, 0)
    }
}
