import Foundation

final class Output {
    private let lock = NSLock()
    private let encoder = JSONEncoder()

    init() {
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    }

    func response<T: Encodable>(id: String, result: T) {
        write(BridgeResponse(id: id, result: result))
    }

    func emptyResponse(id: String) {
        write(EmptyBridgeResponse(id: id))
    }

    func error(id: String, message: String) {
        write(BridgeErrorResponse(id: id, error: message))
    }

    func event(_ event: BridgeEvent) {
        write(BridgeEventEnvelope(event: event))
    }

    private func write<T: Encodable>(_ value: T) {
        lock.lock()
        defer { lock.unlock() }

        do {
            let data = try encoder.encode(value)
            FileHandle.standardOutput.write(data)
            FileHandle.standardOutput.write(Data([0x0A]))
        } catch {
            FileHandle.standardError.write(Data("encode failed: \(error)\n".utf8))
        }
    }
}
