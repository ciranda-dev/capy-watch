import Foundation
import WatchConnectivity
import os

// Capy on the iPhone this watch is the companion of: a link's code (again: for a watch already linked, to take the
// rooms joined since), and the gateway of each organization's rooms
@MainActor
final class Phone: NSObject, WCSessionDelegate {
  static let shared = Phone()

  var onLink: (LinkCode, _ again: Bool) -> Void = { _, _ in }
  var onGateways: (String) -> Void = { _ in }
  private let log = Logger(subsystem: "dev.ciranda.capy.watchkitapp", category: "phone")

  func start() {
    guard WCSession.isSupported() else { return }
    WCSession.default.delegate = self
    WCSession.default.activate()
  }

  nonisolated func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
    let gateways = session.receivedApplicationContext["gateways"] as? String
    let failed = error?.localizedDescription
    Task { @MainActor in
      if let failed { self.log.error("WatchConnectivity: \(failed, privacy: .public)") }
      if let gateways { self.onGateways(gateways) }
    }
  }

  nonisolated func session(_ session: WCSession, didReceiveApplicationContext context: [String: Any]) {
    guard let gateways = context["gateways"] as? String else { return }
    Task { @MainActor in self.onGateways(gateways) }
  }

  nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
    link(message)
  }

  nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any]) {
    link(userInfo)
  }

  private nonisolated func link(_ payload: [String: Any]) {
    guard let nameplate = payload["nameplate"] as? String, let secret = payload["secret"] as? String else { return }
    let again = payload["again"] as? String == "1"
    Task { @MainActor in self.onLink(LinkCode(nameplate: nameplate, secret: secret), again) }
  }
}
