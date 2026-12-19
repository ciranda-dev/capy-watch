import Foundation
import Observation
import SwiftUI

// What the app shows, as plain values, and the hooks Client.swift fills in over the worklet. The
// screens read this through RootView and never the network. Nothing here is sample data: a fresh
// model is a watch that isn't linked, with no rooms
@Observable
final class AppModel {
  enum Phase: Hashable {
    case notLinked
    case linking
    case linked
    case broken(StateKind) // the worklet didn't start, what it keeps didn't open, or an erase failed
  }

  var phase: Phase = .notLinked
  var link: LinkState = .idle
  var connection: Connection = .ok
  var rooms: RoomsState = .loading
  var messages: [String: [MessageRow]] = [:] // by room id
  var firstUnread: [String: String] = [:] // by room id: the message the NEW MESSAGES line goes before
  var updating = false // older pages of the history are on their way: said quietly, never in the way
  var pushFailed = false // the APNs token didn't reach the gateway: said in Settings
  var language: Language? = Settings.language {
    didSet { Settings.language = language }
  }

  // Filled in by the link and the client; no-ops until then, so every screen works without them
  var startLink: () -> Void = {}
  var cancelLink: () -> Void = {}
  var send: (_ roomId: String, _ text: String) -> Void = { _, _ in }
  var retry: (_ roomId: String, _ messageId: String) -> Void = { _, _ in }
  var removeWatch: () -> Void = {}
  var reconnect: () -> Void = {}
  var tryAgain: () -> Void = {} // what the watch keeps, read again after it didn't open
  var openedRoom: (_ roomId: String) -> Void = { _ in } // the NEW MESSAGES line moves on
  var loadOlder: (_ roomId: String) -> Void = { _ in } // the room's older messages, from its history
  // a voice message: the mic's tap (the microphone is asked for then), and Send in the review
  var startRecording: (_ recorder: VoiceRecorder) -> Void = { _ in }
  var sendRecording: (_ roomId: String, _ recorder: VoiceRecorder) -> Void = { _, _ in }
  var openRoom: String? = nil // a room to open (a notification's tap, a DEBUG launch's -openRoom)
  var replyFocus: ReplyFocus? = nil // the room opened from a notification: its reply in view, a failed reply's words back
  var showRoomList = 0 // bumped by a tap on a notification for a room this watch doesn't hold

  var version: String {
    let short = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
    let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "0"
    return "\(short) (\(build))"
  }
}

// A room opened from a notification: the reply is brought into view, with the words of a reply
// that couldn't go back in it (kept on the watch until then, never in the notification)
struct ReplyFocus: Equatable {
  let roomId: String
  let draft: String?
  let id = UUID()
}

// The watch's own settings: the language picked here (nil: match the watch). Kept in the
// app's defaults, never in the account
enum Settings {
  private static let languageKey = "capy.language"
  static var language: Language? {
    get { UserDefaults.standard.string(forKey: languageKey).flatMap(Language.init(rawValue:)) }
    set {
      if let newValue { UserDefaults.standard.set(newValue.rawValue, forKey: languageKey) } else {
        UserDefaults.standard.removeObject(forKey: languageKey)
      }
    }
  }
}

// The one place the phase picks a screen. The language picked in Settings applies in place: the
// locale and the layout direction go into the environment
struct RootView: View {
  @Environment(AppModel.self) private var model
  @State private var path = NavigationPath()
  @State private var removing = false

  var body: some View {
    let theme = Theme()
    Group {
      switch model.phase {
      case .notLinked, .linking:
        NavigationStack {
          LinkScreen(
            state: model.link,
            onStart: { model.phase = .linking; model.startLink() },
            onCancel: { model.cancelLink(); model.phase = .notLinked; model.link = .idle },
            onNewCode: { model.phase = .linking; model.startLink() },
            onOpenRooms: { model.phase = .linked })
        }
      case .broken(let kind):
        NavigationStack {
          ScrollView {
            StateCard(
              kind: kind, action: kind == .didntStart ? nil : { removing = true },
              retry: kind == .didntOpen ? { model.tryAgain() } : nil)
          }
          .navigationDestination(isPresented: $removing) {
            RemoveWatchScreen(onRemove: { removing = false; remove() }, onCancel: { removing = false })
          }
        }
      case .linked:
        NavigationStack(path: $path) {
          RoomsScreen(
            state: model.rooms, connection: model.connection, updating: model.updating,
            onOpen: { path.append(Route.room($0.id)) },
            onSettings: { path.append(Route.settings) }
          )
          .navigationDestination(for: Route.self) { route in
            switch route {
            case .room(let id):
              if case .rooms(let rows) = model.rooms, let room = rows.first(where: { $0.id == id }) {
                RoomScreen(
                  room: room, messages: model.messages[id] ?? [], firstUnread: model.firstUnread[id],
                  focus: model.replyFocus?.roomId == id ? model.replyFocus : nil,
                  onSend: { model.send(id, $0) }, onRetry: { model.retry(id, $0.id) },
                  onFocused: { if model.replyFocus?.roomId == id { model.replyFocus = nil } },
                  onRecord: { model.startRecording($0) }, onSendVoice: { model.sendRecording(id, $0) },
                  updating: model.updating, onOlder: { model.loadOlder(id) })
                  .onDisappear { model.openedRoom(id) }
              }
            case .settings:
              SettingsScreen(
                language: model.language, version: model.version, linked: true, pushFailed: model.pushFailed,
                onLanguage: { model.language = $0 },
                onRemove: {
                  path = NavigationPath()
                  remove()
                })
            }
          }
        }
        .onChange(of: model.openRoom) { _, id in open(id) }
        .onChange(of: model.showRoomList) { _, _ in path = NavigationPath() }
        .onAppear { open(model.openRoom) }
      }
    }
    .capyTheme(theme)
    .background(theme.palette.bg)
    .environment(\.locale, model.language.map { Locale(identifier: $0.rawValue) } ?? .current)
    .environment(\.layoutDirection, direction)
  }

  private func remove() {
    model.removeWatch()
    model.phase = .notLinked
    model.link = .idle
  }

  private func open(_ id: String?) {
    guard let id else { return }
    path = NavigationPath()
    path.append(Route.room(id))
    model.openRoom = nil
  }

  private var direction: LayoutDirection {
    if let language = model.language { return language.isRTL ? .rightToLeft : .leftToRight }
    return Locale.current.language.characterDirection == .rightToLeft ? .rightToLeft : .leftToRight
  }

  enum Route: Hashable {
    case room(String)
    case settings
  }
}
