import SwiftUI
import UserNotifications
import WatchKit
import os

@main
struct CapyWatchApp: App {
  @WKApplicationDelegateAdaptor(AppDelegate.self) var delegate
  @Environment(\.scenePhase) private var scenePhase
  @State private var model = AppModel()

  var body: some Scene {
    WindowGroup {
      RootView()
        .environment(model)
        .environment(MediaCenter.shared)
        #if DEBUG
        .overlay { Gallery.overlay(model) }
        #endif
        .task {
          #if DEBUG
          // a gallery screenshot draws samples, and a test run starts nothing
          if Gallery.name != nil || hostsTests { return }
          #endif
          // a language picked before 0.1.4 isn't in AppleLanguages yet
          if let picked = Settings.language { Settings.language = picked }
          Client.shared.start(model)
        }
    }
    // Not on .inactive (the wrist down, Always On): a link or a send runs on through it
    .onChange(of: scenePhase) { _, phase in
      switch phase {
      case .active: Client.shared.foreground()
      case .background:
        Client.shared.background()
        MediaCenter.shared.background()
      default: break
      }
    }
    WKNotificationScene(controller: RoomMessageNotificationController.self, category: "room_message")
  }
}

#if DEBUG
// XCTest runs the unit tests in this app and exit()s it at their end, which crashes a worklet still running
private let hostsTests = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
#endif

final class AppDelegate: NSObject, WKApplicationDelegate, UNUserNotificationCenterDelegate {
  private let log = Logger(subsystem: "dev.ciranda.capy.watchkitapp", category: "notifications")

  func applicationDidFinishLaunching() {
    #if DEBUG
    if Gallery.name != nil || hostsTests { return }
    #endif
    let center = UNUserNotificationCenter.current()
    center.delegate = self
    let reply = UNTextInputNotificationAction(
      identifier: "reply", title: String(localized: "Reply"), options: [.authenticationRequired],
      textInputButtonTitle: String(localized: "Send"), textInputPlaceholder: String(localized: "Message"))
    center.setNotificationCategories([
      UNNotificationCategory(identifier: "room_message", actions: [reply], intentIdentifiers: []),
      UNNotificationCategory(identifier: "reply_failed", actions: [], intentIdentifiers: []),
    ])
    // async: a completion handler made on the main actor traps when the system calls it off the main thread
    Task {
      do {
        let granted = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge, .provisional])
        if !granted { log.notice("notifications aren't allowed") }
      } catch {
        log.error("notifications weren't authorized: \(error.localizedDescription, privacy: .public)")
      }
      WKApplication.shared().registerForRemoteNotifications()
    }
  }

  func didRegisterForRemoteNotifications(withDeviceToken deviceToken: Data) {
    Task { @MainActor in Client.shared.registerPush(deviceToken) }
  }

  func didFailToRegisterForRemoteNotificationsWithError(_ error: Error) {
    Task { @MainActor in Client.shared.registerFailed(error) }
  }

  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async
    -> UNNotificationPresentationOptions
  {
    [.banner, .sound]
  }

  // Reply is sent before this returns, in the background if need be
  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
    let content = response.notification.request.content
    guard let room = content.userInfo["roomId"] as? String else {
      log.error("a notification's \(response.actionIdentifier, privacy: .public) with no room")
      return
    }
    switch response.actionIdentifier {
    case "reply":
      guard let input = response as? UNTextInputNotificationResponse else { return }
      await Client.shared.reply(room: room, text: input.userText, title: content.title)
    case UNNotificationDefaultActionIdentifier:
      await Client.shared.open(room: room)
    default:
      break
    }
  }
}
