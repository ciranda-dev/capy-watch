import BareKit
import Foundation
import UserNotifications
import os

// nothing of a push or a text is logged
// the system calls it on any thread: the worklet, the content and its handler are behind the lock
final class NotificationService: UNNotificationServiceExtension, @unchecked Sendable {
  private let log = Logger(subsystem: "dev.ciranda.capy.watchkitapp.notification", category: "push")
  private let lock = NSLock()
  private var worklet: Worklet?
  private var content: UNMutableNotificationContent?
  private var handler: ((UNNotificationContent) -> Void)?

  struct Opened: Decodable {
    let roomId: String
    let room: String?
    let author: String?
    let text: String?
    let org: Org?
    let orgError: String?
  }

  struct Org: Decodable {
    let id: String
    let name: String
    let host: String?
  }

  override func didReceive(_ request: UNNotificationRequest, withContentHandler handler: @escaping (UNNotificationContent) -> Void) {
    let content = (request.content.mutableCopy() as? UNMutableNotificationContent) ?? UNMutableNotificationContent()
    content.categoryIdentifier = "" // room_message, with its Reply, only once the push names a room
    content.body = String(localized: "New messages")
    content.userInfo["opened"] = false
    lock.withLock {
      self.content = content
      self.handler = handler
    }
    guard let payload = request.content.userInfo["payload"] as? String else { return finish(nil) }
    Task { finish(await open(payload)) }
  }

  override func serviceExtensionTimeWillExpire() {
    log.notice("the push wasn't opened in time")
    finish(nil)
  }

  private func open(_ payload: String) async -> Opened? {
    guard let bundle = Bundle.main.path(forResource: "notification", ofType: "bundle") else {
      log.fault("notification.bundle is missing from the extension")
      return nil
    }
    guard let folder = Storage.folder else { return nil }
    do {
      let worklet = try Worklet()
      let ipc = try IPC(worklet: worklet)
      guard lock.withLock({ handler != nil }) else { return nil }
      // started out of the lock, so the time running out can finish meanwhile: then nothing else terminates it
      try worklet.start(bundle, arguments: [folder.path])
      let kept = lock.withLock { () -> Bool in
        guard handler != nil else { return false }
        self.worklet = worklet
        return true
      }
      guard kept else {
        worklet.terminate()
        return nil
      }
      try await ipc.write(Data((payload + "\n").utf8))
      var reply = Data()
      for await chunk in ipc {
        reply.append(chunk)
        if reply.last == 0x0A { break }
      }
      return try JSONDecoder().decode(Opened?.self, from: reply)
    } catch let error as DecodingError {
      log.error("the worklet's reply didn't decode: \(String(describing: error), privacy: .public)")
      return nil
    } catch {
      log.error("the worklet didn't run: \(error.localizedDescription, privacy: .public)")
      return nil
    }
  }

  // once, by the first of the push opened and the time running out
  private func finish(_ opened: Opened?) {
    let pending = lock.withLock { () -> (UNMutableNotificationContent, (UNNotificationContent) -> Void, Worklet?)? in
      guard let handler, let content else { return nil }
      defer {
        self.handler = nil
        self.worklet = nil
      }
      return (content, handler, worklet)
    }
    guard let (content, handler, worklet) = pending else { return }
    worklet?.terminate()
    if let opened {
      if let room = opened.room { content.title = room }
      if let failed = opened.orgError { log.error("the organizations' map: \(failed, privacy: .public)") }
      if let org = opened.org {
        content.subtitle = org.host ?? org.name
        content.userInfo["orgId"] = org.id
        if org.host != nil { content.userInfo["sharedWith"] = org.name }
      }
      content.threadIdentifier = opened.roomId
      content.userInfo["roomId"] = opened.roomId
      content.categoryIdentifier = "room_message"
      if let text = opened.text {
        content.body = opened.author.map { "\($0): \(text)" } ?? text
        content.userInfo["opened"] = true
      }
    }
    handler(content)
  }
}
