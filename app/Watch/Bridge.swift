import BareKit
import Foundation
import os

// The worklet (app/worklet.js, packed into worklet.bundle) on a thread of its own, and its IPC:
// newline-delimited JSON, requests { id, method, params } answered by id, events { event, data }.
@MainActor
final class Bridge {
  struct Failure: LocalizedError {
    let errorDescription: String?
  }

  private let worklet: Worklet
  private let ipc: IPC
  private var next = 0
  private var pending: [Int: CheckedContinuation<Data, Error>] = [:]
  private var ended = false
  private let log = Logger(subsystem: "dev.ciranda.capywatch", category: "bridge")
  var onEvent: (_ name: String, _ data: Data) -> Void = { _, _ in }
  var onEnd: () -> Void = {}

  init(arguments: [String]) throws {
    worklet = try Worklet()
    ipc = try IPC(worklet: worklet)
    try worklet.start("worklet.bundle", arguments: arguments)
    Task { await read() }
  }

  func stop() { worklet.terminate() }
  func suspend() { worklet.suspend() }
  func resume() { worklet.resume() }

  /// The method's result, decoded.
  func call<T: Decodable>(_ method: String, _ params: [String: Any] = [:], as type: T.Type = T.self) async throws -> T {
    let data = try await request(method, params)
    return try JSONDecoder().decode(T.self, from: data)
  }

  /// For a method whose result says nothing.
  func call(_ method: String, _ params: [String: Any] = [:]) async throws {
    _ = try await request(method, params)
  }

  private func request(_ method: String, _ params: [String: Any]) async throws -> Data {
    if ended { throw Self.stopped }
    next += 1
    let id = next
    var line = try JSONSerialization.data(withJSONObject: ["id": id, "method": method, "params": params])
    line.append(0x0A)
    return try await withCheckedThrowingContinuation { continuation in
      pending[id] = continuation
      Task {
        do {
          try await ipc.write(line)
        } catch {
          pending.removeValue(forKey: id)?.resume(throwing: error)
        }
      }
    }
  }

  private func read() async {
    var buffer = Data()
    for await chunk in ipc {
      buffer.append(chunk)
      while let end = buffer.firstIndex(of: 0x0A) {
        let line = buffer[buffer.startIndex..<end]
        buffer.removeSubrange(buffer.startIndex...end)
        receive(Data(line))
      }
    }
    log.error("the worklet stopped")
    ended = true
    let waiting = pending.values
    pending = [:]
    for continuation in waiting { continuation.resume(throwing: Self.stopped) }
    onEnd()
  }

  private static let stopped = Failure(errorDescription: "The worklet stopped")

  private func receive(_ line: Data) {
    guard let message = try? JSONSerialization.jsonObject(with: line) as? [String: Any] else {
      log.error("a line from the worklet that isn't JSON (\(line.count, privacy: .public) bytes)")
      return
    }
    if let event = message["event"] as? String {
      onEvent(event, Self.json(message["data"]))
    } else if let id = message["id"] as? Int, let continuation = pending.removeValue(forKey: id) {
      if let error = message["error"] as? String {
        continuation.resume(throwing: Failure(errorDescription: error))
      } else {
        continuation.resume(returning: Self.json(message["result"]))
      }
    }
  }

  private static func json(_ value: Any?) -> Data {
    (try? JSONSerialization.data(withJSONObject: value ?? NSNull(), options: .fragmentsAllowed)) ?? Data("null".utf8)
  }
}
