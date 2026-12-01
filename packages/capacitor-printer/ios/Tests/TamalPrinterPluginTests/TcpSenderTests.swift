import Network
import XCTest

@testable import TamalPrinterPlugin

/// Stands in for a printer: listens on a free local port and keeps what one client sends.
final class FakePrinter {
    private let listener: NWListener
    private let queue = DispatchQueue(label: "mx.tamal.printer.fake")
    private var received = Data()
    let jobFinished = XCTestExpectation(description: "the printer got the whole job")

    init() throws {
        listener = try NWListener(using: .tcp, on: .any)
    }

    /// Starts listening and returns the port the system assigned.
    func start() throws -> Int {
        let ready = XCTestExpectation(description: "listening")
        listener.stateUpdateHandler = { state in
            if case .ready = state { ready.fulfill() }
        }
        listener.newConnectionHandler = { [weak self] connection in
            guard let self else { return }
            connection.start(queue: self.queue)
            self.read(from: connection)
        }
        listener.start(queue: queue)
        guard XCTWaiter().wait(for: [ready], timeout: 5) == .completed,
            let port = listener.port
        else {
            throw XCTSkip("could not open a local port")
        }
        return Int(port.rawValue)
    }

    private func read(from connection: NWConnection) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) {
            [weak self] data, _, isComplete, error in
            guard let self else { return }
            if let data { self.received.append(data) }
            if isComplete || error != nil {
                connection.cancel()
                self.jobFinished.fulfill()
            } else {
                self.read(from: connection)
            }
        }
    }

    var bytes: Data { queue.sync { received } }

    func stop() { listener.cancel() }
}

final class TcpSenderTests: XCTestCase {
    func testSendsEveryByteAndClosesTheConnection() throws {
        let printer = try FakePrinter()
        let port = try printer.start()
        defer { printer.stop() }

        // ESC @, "Piña" in PC850, line feed, partial cut, drawer kick.
        let job = Data([0x1B, 0x40, 0x50, 0x69, 0xA4, 0x61, 0x0A, 0x1D, 0x56, 0x42, 0x00, 0x1B, 0x70, 0x00, 0x19, 0xFA])
        let sent = expectation(description: "send completed")
        var outcome: Result<Int, TcpSendError>?
        TcpSender.send(host: "127.0.0.1", port: port, data: job, timeout: 5) { result in
            outcome = result
            sent.fulfill()
        }

        wait(for: [sent, printer.jobFinished], timeout: 10)
        XCTAssertEqual(outcome, .success(job.count))
        XCTAssertEqual(printer.bytes, job)
    }

    func testSendsAJobLargerThanOnePacket() throws {
        let printer = try FakePrinter()
        let port = try printer.start()
        defer { printer.stop() }

        let job = Data((0..<200_000).map { UInt8($0 % 251) })
        let sent = expectation(description: "send completed")
        TcpSender.send(host: "127.0.0.1", port: port, data: job, timeout: 5) { _ in sent.fulfill() }

        wait(for: [sent, printer.jobFinished], timeout: 10)
        XCTAssertEqual(printer.bytes, job)
    }

    func testFailsFastWhenNothingListens() throws {
        // Open a port to learn a free number, then close it so nothing answers there.
        let printer = try FakePrinter()
        let port = try printer.start()
        printer.stop()
        Thread.sleep(forTimeInterval: 0.2)

        let done = expectation(description: "send failed")
        var outcome: Result<Int, TcpSendError>?
        let started = Date()
        TcpSender.send(host: "127.0.0.1", port: port, data: Data([0x0A]), timeout: 5) { result in
            outcome = result
            done.fulfill()
        }

        wait(for: [done], timeout: 10)
        XCTAssertEqual(outcome, .failure(.refused))
        XCTAssertLessThan(Date().timeIntervalSince(started), 3, "a refused connection must not wait for the timeout")
    }

    func testRejectsAnImpossiblePort() {
        let done = expectation(description: "send failed")
        TcpSender.send(host: "127.0.0.1", port: 70000, data: Data([0x0A]), timeout: 1) { result in
            XCTAssertEqual(result, .failure(.invalidPort))
            done.fulfill()
        }
        wait(for: [done], timeout: 2)
    }
}
