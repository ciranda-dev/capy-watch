import Foundation
import Observation
import SwiftUI

@Observable
final class AppModel {
  enum Phase: Hashable {
    case opening
    case notLinked
    case linking
    case linked
    case broken(StateKind)
  }

  var phase: Phase = .opening
  var link: LinkState = .idle
  var connection: Connection = .ok
  var rooms: RoomsState = .loading
  var orgs: [OrgRow] = []
  var contacts: ContactsState = .loading
  var messages: [String: [MessageRow]] = [:]
  var firstUnread: [String: String] = [:]
  var loadingOlder: Set<String> = [] // the rooms whose older page is on its way
  var pushFailed = false
  var language: Language? = Settings.language {
    didSet { Settings.language = language }
  }

  // no-ops until the link and the client fill them in, so every screen works without them
  var startLink: () -> Void = {}
  var cancelLink: () -> Void = {}
  var send: (_ roomId: String, _ text: String) -> Void = { _, _ in }
  var retry: (_ roomId: String, _ messageId: String) -> Void = { _, _ in }
  var removeWatch: () -> Void = {}
  var reconnect: () -> Void = {}
  var tryAgain: () -> Void = {}
  var openedRoom: (_ roomId: String) -> Void = { _ in }
  var loadContacts: () -> Void = {}
  var loadOlder: (_ roomId: String) -> Void = { _ in }
  var react: (_ roomId: String, _ message: MessageRow, _ emoji: String, _ on: Bool) -> Void = { _, _, _, _ in }
  var edit: (_ roomId: String, _ message: MessageRow, _ text: String) -> Void = { _, _, _ in }
  var vote: (_ roomId: String, _ message: MessageRow, _ option: Int) -> Void = { _, _, _ in }
  var startRecording: (_ recorder: VoiceRecorder) -> Void = { _ in }
  var sendRecording: (_ roomId: String, _ recorder: VoiceRecorder) -> Void = { _, _ in }
  var openRoom: String? = nil
  var replyFocus: ReplyFocus? = nil
  var showRoomList = 0

  var version: String {
    let short = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
    let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "0"
    return "\(short) (\(build))"
  }
}

extension AppModel.Phase {
  // the worklet's answer (nil: none) to the phase shown when it was asked; one the person left meanwhile stays left
  func after(_ linked: Bool?, asked shown: Self, unmoved: Bool = false) -> Self {
    guard self == shown else { return self }
    guard let linked else { return .broken(unmoved ? .storeUnmoved : .didntOpen) }
    return linked ? .linked : .notLinked
  }

  // past watch.json's guess: the worklet answered, or the person left it for a link or a removal that asks it again
  func known(_ linked: Bool?, asked shown: Self) -> Bool {
    linked != nil || self != shown
  }
}

struct ReplyFocus: Equatable {
  let roomId: String
  let draft: String?
  let id = UUID()
}

enum Settings {
  private static let languageKey = "capy.language"
  static var language: Language? {
    get { UserDefaults.standard.string(forKey: languageKey).flatMap(Language.init(rawValue:)) }
    set {
      // AppleLanguages is what String(localized:) reads, from the next launch
      if let newValue {
        UserDefaults.standard.set(newValue.rawValue, forKey: languageKey)
        UserDefaults.standard.set([newValue.rawValue], forKey: "AppleLanguages")
      } else {
        UserDefaults.standard.removeObject(forKey: languageKey)
        UserDefaults.standard.removeObject(forKey: "AppleLanguages")
      }
    }
  }
}

struct RootView: View {
  @Environment(AppModel.self) private var model
  @State private var path = NavigationPath()
  @State private var removing = false

  var body: some View {
    let theme = Theme()
    Group {
      switch model.phase {
      case .opening:
        Color.clear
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
              retry: kind == .didntOpen || kind == .storeUnmoved ? { model.tryAgain() } : nil)
          }
          .navigationDestination(isPresented: $removing) {
            RemoveWatchScreen(onRemove: { removing = false; remove() }, onCancel: { removing = false })
          }
        }
      case .linked:
        NavigationStack(path: $path) {
          RoomsScreen(
            state: model.rooms, orgs: model.orgs, connection: model.connection, updating: !model.loadingOlder.isEmpty,
            onOpen: { path.append(Route.room($0.id)) },
            onContacts: { path.append(Route.contacts) },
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
                  updating: model.loadingOlder.contains(id), onOlder: { model.loadOlder(id) },
                  onReact: { model.react(id, $0, $1, $2) }, onEdit: { model.edit(id, $0, $1) },
                  onVote: { model.vote(id, $0, $1) })
                  .onDisappear { model.openedRoom(id) }
              }
            case .contacts:
              ContactsScreen(state: model.contacts, connection: model.connection, onOpen: { path.append(Route.room($0)) })
                .onAppear { model.loadContacts() }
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
    case contacts
    case settings
  }
}
