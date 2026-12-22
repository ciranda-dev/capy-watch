import BareKit
import Foundation
import UserNotifications
import os

// nothing of a push or a text is logged
final class NotificationService: UNNotificationServiceExtension {
  private let log = Logger(subsystem: "dev.ciranda.capy.watchkitapp.notification", category: "push")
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
    self.content = content
    self.handler = handler
    guard let payload = request.content.userInfo["payload"] as? String else { return finish() }
    Task { @MainActor in
      let opened = await open(payload)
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
      finish()
    }
  }

  override func serviceExtensionTimeWillExpire() {
    log.notice("the push wasn't opened in time")
    finish()
  }

  private func open(_ payload: String) async -> Opened? {
    guard let bundle = Bundle.main.path(forResource: "notification", ofType: "bundle") else {
      log.fault("notification.bundle is missing from the extension")
      return nil
    }
    guard let folder = Storage.folder else { return nil }
    do {
      let worklet = try Worklet()
      self.worklet = worklet
      let ipc = try IPC(worklet: worklet)
      try worklet.start(bundle, arguments: [folder.path])
      try await ipc.write(Data((payload + "\n").utf8))
      var reply = Data()
      for await chunk in ipc {
        reply.append(chunk)
        if reply.last == 0x0A { break }
      }
      worklet.terminate()
      return try JSONDecoder().decode(Opened?.self, from: reply)
    } catch let error as DecodingError {
      log.error("the worklet's reply didn't decode: \(String(describing: error), privacy: .public)")
      return nil
    } catch {
      log.error("the worklet didn't run: \(error.localizedDescription, privacy: .public)")
      return nil
    }
  }

  private func finish() {
    guard let handler, let content else { return }
    self.handler = nil
    handler(content)
  }
}
