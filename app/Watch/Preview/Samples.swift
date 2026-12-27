#if DEBUG
import SwiftUI

// compiled only into a DEBUG build, so no shipped screen ever shows made-up rooms or people
enum Samples {
  static let now = Date()
  static func ago(_ seconds: TimeInterval) -> Date { now.addingTimeInterval(-seconds) }

  static let ana = Person(name: "Ana", tag: "#i1hp", look: 1, status: "🍜 Lunch")
  static let bruno = Person(name: "Bruno", tag: "#7f2q", look: 3)
  static let me = Person(name: "You", tag: "#k9ma", look: 0)

  static let code = LinkCode(nameplate: "4821", secret: "QK7M3X")

  static let contacts: [ContactRow] = [
    ContactRow(id: "a", name: "Ana", look: 1, status: "🍜 Lunch", room: "ana"),
    ContactRow(id: "b", name: "Bruno", look: 3, room: "bruno"),
    ContactRow(id: "c", name: "Carla Mendes", look: 2, status: "🎧 Focusing"),
    ContactRow(id: "d", name: "Davi", look: 4, room: "davi"),
    ContactRow(id: "e", name: "Eva", look: 0),
    ContactRow(id: "l", name: "Lu", look: 2, status: "🏖️ Away", room: "lu"),
  ]

  static let rooms: [RoomRow] = [
    RoomRow(id: "design", name: "Design weekly", look: 0, preview: .text("Can we move the review to 15:00?"), previewBy: "Ana", at: ago(40), unread: 3, pinned: true),
    RoomRow(id: "ops", name: "Ops", look: 1, preview: .code("npm run notices"), previewBy: "Bruno", at: ago(3 * 3600), unread: 1),
    RoomRow(id: "fam", name: "Família", look: 4, preview: .photo, previewBy: "Lu", at: ago(26 * 3600)),
    RoomRow(id: "book", name: "Book club", look: 2, preview: .voice, at: ago(3 * 86400), muted: true, ),
    RoomRow(id: "hike", name: "Hike on Saturday", look: 3, preview: .call, at: ago(12 * 86400)),
    RoomRow(id: "old", name: "2025 retro", look: 1, preview: .deleted, at: ago(400 * 86400)),
  ]

  static let acme = OrgRow(id: "a1" + String(repeating: "0", count: 62), name: "Acme")
  static let northwind = OrgRow(id: "08" + String(repeating: "0", count: 62), name: "Northwind Logistics do Brasil")
  static let beta = OrgRow(id: "5e" + String(repeating: "0", count: 62), name: "Beta Studio")
  static let lume = OrgRow(id: "07" + String(repeating: "0", count: 62), name: "Lume")
  static let shared = RoomRow(
    id: "launch", name: "launch-q1", look: 2, org: beta, host: "Orbit Labs", preview: .text("Final cut is up"),
    previewBy: "Inês", at: ago(40 * 60), unread: 3)

  static let orgRooms: [RoomRow] = [
    rooms[0], rooms[2],
    RoomRow(id: "general", name: "general", look: 1, org: acme, preview: .text("Standup moved to 10:30"), previewBy: "Bruno", at: ago(90), unread: 2),
    RoomRow(id: "leadership", name: "leadership", look: 3, org: acme, preview: .voice, previewBy: "Ana", at: ago(5 * 3600)),
    RoomRow(id: "dispatch", name: "Dispatch São Paulo", look: 2, org: northwind, preview: .text("Truck 14 left the depot"), previewBy: "Carla", at: ago(20 * 60), unread: 12),
    RoomRow(id: "studio", name: "studio", look: 0, org: beta, preview: .text("Thanks, all good"), previewBy: "Eva", at: ago(27 * 3600)),
    RoomRow(id: "clients", name: "clients", look: 4, org: beta, preview: .photo, at: ago(4 * 86400), muted: true),
  ]

  static let messages: [MessageRow] = [
    MessageRow(id: "1", author: ana, mine: false, at: ago(26 * 3600), body: .text("Draft of the agenda is in Files.")),
    MessageRow(id: "2", author: ana, mine: false, at: ago(26 * 3600 - 60), body: .file(name: "agenda.pdf", size: "1.2 MB")),
    MessageRow(id: "3", author: me, mine: true, at: ago(25 * 3600), body: .text("Got it, reading tonight."), seen: true),
    MessageRow(id: "4", author: bruno, mine: false, at: ago(900), body: .text("Run `npm run notices` before the package step:\n```sh\nnpm run notices\nnpm run package\n```")),
    MessageRow(id: "5", author: ana, mine: false, at: ago(120), body: .photo(count: 2)),
    MessageRow(id: "6", author: ana, mine: false, at: ago(40), body: .text("Can we move the review to 15:00?")),
    MessageRow(id: "7", author: me, mine: true, at: ago(5), body: .text("Works for me 👍"), send: .sending),
  ]

  static let records: [MessageRow] = [
    MessageRow(id: "r0", author: ana, mine: false, at: ago(3600), body: .text(""), line: .renamed("Ana", room: "Design team")),
    MessageRow(
      id: "r1", author: ana, mine: false, at: ago(3000), body: .text("The review moved to 15:00"), pinned: ago(2900),
      reactions: [ReactionRow(emoji: "👍", count: 2, mine: true), ReactionRow(emoji: "🎉", count: 1, mine: false)]),
    MessageRow(id: "r2", author: ana, mine: false, at: ago(2400), body: .text("See you at 3 at the café"), edited: true),
    MessageRow(
      id: "r3", author: ana, mine: false, at: ago(1800), body: .text("Lunch after?"),
      poll: PollRow(question: "Lunch after?", options: ["Pizza", "Sushi", "Salad"], counts: [1, 2, 0], mine: [1], mayVote: true, closed: false)),
    MessageRow(id: "r4", author: ana, mine: false, at: ago(1200), body: .file(name: "Agenda.pdf", size: "PDF · 48 KB")),
    MessageRow(id: "r5", author: me, mine: true, at: ago(60), body: .text("On my way"), edited: true, mayEdit: true),
  ]

  static let failed: [MessageRow] = messages.dropLast() + [
    MessageRow(id: "7", author: me, mine: true, at: ago(5), body: .text("Works for me 👍"), send: .failed)
  ]
}

enum Gallery {
  static var name: String? { UserDefaults.standard.string(forKey: "gallery") }
  static var bottom: Bool { UserDefaults.standard.string(forKey: "anchor") == "bottom" }
  static var dimmed: Bool { UserDefaults.standard.bool(forKey: "dimmed") }

  @MainActor @ViewBuilder static func overlay(_ model: AppModel) -> some View {
    if let name {
      GalleryView(name: name)
        .capyTheme(Theme())
        .environment(\.locale, model.language.map { Locale(identifier: $0.rawValue) } ?? .current)
        .environment(MediaCenter.shared)
    }
  }
}

struct GalleryView: View {
  let name: String
  var body: some View {
    NavigationStack {
      screen
        .defaultScrollAnchor(Gallery.bottom ? .bottom : .top)
        .environment(\.isLuminanceReduced, Gallery.dimmed)
        .redacted(reason: Gallery.dimmed ? .privacy : [])
    }
    .background(Theme().palette.bg)
  }

  @ViewBuilder private var screen: some View {
    switch name {
    case "link-idle": LinkScreen(state: .idle)
    case "link-requesting": LinkScreen(state: .requesting)
    case "link-waiting": LinkScreen(state: .waiting(code: Samples.code, expires: Samples.now.addingTimeInterval(581)))
    case "link-wrong": LinkScreen(state: .wrongCode(code: LinkCode(nameplate: "7730", secret: "M2XQ8A"), expires: Samples.now.addingTimeInterval(598)))
    case "link-expired": LinkScreen(state: .expired)
    case "link-accepted": LinkScreen(state: .accepted(roomsSoFar: 4, total: 6))
    case "link-checking": LinkScreen(state: .waiting(code: Samples.code, expires: Samples.now.addingTimeInterval(540), step: .checking))
    case "link-confirm": LinkScreen(state: .confirm(watch: "Watch · 7dqjpz", on: "Mac · i1hp55", expires: Samples.now.addingTimeInterval(522)))
    case "link-adding": LinkScreen(state: .adding(rooms: 6))
    case "link-done": LinkScreen(state: .done(label: "Watch · 7dqjpz"))
    case "link-no-gateway": LinkScreen(state: .noGateway)
    case "link-failed": LinkScreen(state: .failed(reason: "Your other device declined, or closed the dialog."))
    case "rooms": RoomsScreen(state: .rooms(Samples.rooms))
    case "rooms-offline": RoomsScreen(state: .rooms(Samples.rooms), connection: .noNetwork)
    case "rooms-gateway": RoomsScreen(state: .rooms(Samples.rooms), connection: .gatewayUnreachable)
    case "rooms-empty": RoomsScreen(state: .empty)
    case "rooms-orgs": RoomsScreen(state: .rooms(Samples.orgRooms))
    case "rooms-orgs-long": RoomsScreen(state: .rooms(Array(Samples.orgRooms[4...6])))
    case "rooms-org-empty":
      RoomsScreen(state: .rooms(Array(Samples.orgRooms[1...3])), orgs: [Samples.acme, Samples.lume])
    case "rooms-no-map":
      RoomsScreen(state: .rooms(Samples.orgRooms.map { var row = $0; row.org = nil; return row }.sorted { $0.at! > $1.at! }))
    case "rooms-shared":
      RoomsScreen(state: .rooms([Samples.rooms[0], Samples.shared, Samples.orgRooms[5], Samples.orgRooms[6]]))
    case "room-shared": RoomScreen(room: Samples.shared, messages: Array(Samples.messages[4...5]))
    case "notification-shared":
      NotificationScreen(
        title: "launch-q1", text: "Inês: Final cut is up", opened: true,
        org: OrgRow(id: Samples.beta.id, name: "Orbit Labs"), sharedWith: Samples.beta.name)
    case "room-org": RoomScreen(room: Samples.orgRooms[2], messages: Array(Samples.messages[4...5]), firstUnread: "5")
    case "room-org-long": RoomScreen(room: Samples.orgRooms[4], messages: Array(Samples.messages[4...5]))
    case "notification-org":
      NotificationScreen(title: "general", text: "Bruno: Standup moved to 10:30", opened: true, org: Samples.acme)
    case "notification-org-long":
      NotificationScreen(title: "Dispatch São Paulo", text: "Carla: Truck 14 left the depot", opened: true, org: Samples.northwind)
    case "notification-org-locked": NotificationScreen(title: "general", text: "", opened: false, org: Samples.acme)
    case "room": RoomScreen(room: Samples.rooms[0], messages: Samples.messages, firstUnread: "5")
    case "room-failed": RoomScreen(room: Samples.rooms[0], messages: Samples.failed)
    case "room-new": RoomScreen(room: Samples.rooms[0], messages: Array(Samples.messages[4...5]), firstUnread: "5")
    case "room-code": RoomScreen(room: Samples.rooms[1], messages: [Samples.messages[3]])
    case "room-empty": RoomScreen(room: Samples.rooms[4], messages: [])
    case "contacts": ContactsScreen(state: .people(Samples.contacts, requests: 2, reached: true))
    case "contacts-one-request": ContactsScreen(state: .people(Samples.contacts, requests: 1, reached: true))
    case "contacts-search": ContactsScreen(state: .people(Samples.contacts, requests: 2, reached: true), query: "ca")
    case "contacts-none-found": ContactsScreen(state: .people(Samples.contacts, requests: 0, reached: true), query: "zé")
    case "contacts-phone": ContactsScreen(state: .people(Samples.contacts, requests: 0, reached: true), phoneOnly: Samples.contacts[2])
    case "contacts-offline": ContactsScreen(state: .people(Samples.contacts, requests: 0, reached: false))
    case "contacts-empty": ContactsScreen(state: .people([], requests: 0, reached: true))
    case "contacts-loading": ContactsScreen(state: .loading)
    case "room-records": RoomScreen(room: Samples.rooms[0], messages: Samples.records)
    case "room-pin": RoomScreen(room: Samples.rooms[0], messages: Array(Samples.records[1...2]))
    case "room-poll": RoomScreen(room: Samples.rooms[0], messages: Array(Samples.records[3...5]))
    case "room-muted": RoomScreen(room: { var r = Samples.rooms[0]; r.standing = .muted; return r }(), messages: Array(Samples.records[3...4]))
    case "room-removed": RoomScreen(room: { var r = Samples.rooms[0]; r.standing = .removed; return r }(), messages: Array(Samples.records[3...4]))
    case "message-actions": MessageActions(message: Samples.records[5], onReact: { _, _ in }, onEdit: { _ in })
    case "settings": SettingsScreen(language: nil, version: "0.1.0 (1)", linked: true)
    case "language": LanguageScreen(language: .ptBR, onPick: { _ in })
    case "remove": RemoveWatchScreen(onRemove: {}, onCancel: {})
    case "not-linked": ScrollView { StateCard(kind: .notLinked, action: {}) }
    case "no-network": ScrollView { StateCard(kind: .noNetwork, action: {}) }
    case "didnt-open": ScrollView { StateCard(kind: .didntOpen, action: {}) }
    case "notification": NotificationScreen(title: "Design weekly", text: "Ana: Can we move the review to 15:00?", opened: true)
    case "notification-locked": NotificationScreen(title: "Design weekly", text: "", opened: false)
    case "components": ComponentsSheet()
    case "room-voice": voiceRoom(Array(VoiceSamples.messages[3...4]))
    case "room-voice-play": voiceRoom(Array(VoiceSamples.messages[0...0]) + [VoiceSamples.messages[2]])
    case "room-voice-photo": voiceRoom([VoiceSamples.messages[1]])
    case "room-voice-states": voiceRoom(Array(VoiceSamples.states[0...1]))
    case "room-voice-states2": voiceRoom(Array(VoiceSamples.states[2...3]))
    case "voice-idle": voiceRoom([VoiceSamples.messages[0]])
    case "voice-downloading": voiceRoom([VoiceSamples.messages[3]])
    case "voice-locked": voiceRoom([VoiceSamples.states[0]])
    case "voice-unavailable": voiceRoom([VoiceSamples.states[2]])
    case "voice-recording": VoiceRecordScreen(recorder: sampleRecorder(.recording, elapsed: 12_400))
    case "voice-recording-limit": VoiceRecordScreen(recorder: sampleRecorder(.recording, elapsed: 52_300))
    case "voice-review": VoiceRecordScreen(recorder: sampleRecorder(.review, elapsed: 24_100, playing: 0.38))
    case "voice-review-limit": VoiceRecordScreen(recorder: sampleRecorder(.review, elapsed: 60_000, limit: true))
    case "voice-denied": VoiceRecordScreen(recorder: sampleRecorder(.denied, elapsed: 0))
    case "voice-fixture": LiveRecorderSample()
    case "photo": PhotoScreen(key: .init(room: "design", message: "v2"), photo: VoiceSamples.photo)
    case "photo-downloading":
      PhotoScreen(key: .init(room: "design", message: "v2"), photo: VoiceSamples.photo)
        .onAppear { MediaCenter.shared.show(.init(room: "design", message: "v2"), .downloading(0.64)) }
    case "photo-open":
      PhotoScreen(key: .init(room: "design", message: "v2"), photo: VoiceSamples.photo)
        .onAppear { if let url = VoiceSamples.photoFile() { MediaCenter.shared.showPhoto(.init(room: "design", message: "v2"), url) } }
    default: Text(verbatim: "No gallery screen named \(name)")
    }
  }
}

struct LiveRecorderSample: View {
  @State private var recorder = VoiceRecorder()
  var body: some View {
    VoiceRecordScreen(recorder: recorder)
      .task { recorder.start() }
  }
}

@MainActor @ViewBuilder func voiceRoom(_ messages: [MessageRow]) -> some View {
  RoomScreen(room: Samples.rooms[0], messages: messages).onAppear { VoiceSamples.stage(MediaCenter.shared, room: Samples.rooms[0].id) }
}

struct ComponentsSheet: View {
  @Environment(\.theme) private var theme
  var body: some View {
    ScrollView {
      VStack(spacing: 8) {
        CapyButton("Primary", kind: .primary, icon: .link) {}
        CapyButton("Secondary") {}
        CapyButton("Quiet", kind: .quiet) {}
        CapyButton("Danger", kind: .danger, icon: .trash) {}
        CapyButton("Join call", kind: .join) {}
        CapyButton("Off", kind: .primary, disabled: true) {}
        CapyButton("Busy", kind: .primary, busy: true) {}
        HStack(spacing: 6) {
          ForEach(0..<5) { CapyAvatar(name: ["Ana", "Bruno", "Carla", "Dani", "Eva"][$0], look: $0, size: 28) }
          CapyAvatar(name: "Muted", look: 0, size: 28, dark: true)
        }
        HStack(spacing: 6) {
          CapyChip(text: "chip")
          CapyChip(text: "3", kind: .accent)
          CapyChip(text: "npm test", kind: .code)
          CapyBadge(count: 12)
        }
        HStack(spacing: 8) {
          ForEach([IconName.pin, .bellOff, .check, .checks, .alert, .lock, .send, .reply], id: \.self) { CapyIcon($0, size: 16) }
        }
        HStack(spacing: 8) {
          ForEach([IconName.mic, .camera, .image, .document, .code, .globe, .settings, .watch], id: \.self) { CapyIcon($0, size: 16) }
        }
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 22), spacing: 8)]) {
          ForEach(Language.allCases) { Flag(language: $0, size: 22) }
        }
        CapyCard(tone: .success) { Text(verbatim: "A success card").font(Type.small) }
        CapyCard(tone: .warning) { Text(verbatim: "A warning card").font(Type.small) }
        DayPill(text: "Today")
        NewMessagesLine()
      }
      .padding(.horizontal, 4)
    }
    .navigationTitle(Text(verbatim: "Components"))
  }
}

#Preview("Link · waiting") { GalleryView(name: "link-waiting").capyTheme(Theme()) }
#Preview("Link · accepted") { GalleryView(name: "link-accepted").capyTheme(Theme()) }
#Preview("Rooms") { GalleryView(name: "rooms").capyTheme(Theme()) }
#Preview("Room") { GalleryView(name: "room").capyTheme(Theme()) }
#Preview("Room · Arabic") {
  GalleryView(name: "room").capyTheme(Theme())
    .environment(\.locale, Locale(identifier: "ar")).environment(\.layoutDirection, .rightToLeft)
}
#Preview("Settings") { GalleryView(name: "settings").capyTheme(Theme()) }
#Preview("Not linked") { GalleryView(name: "not-linked").capyTheme(Theme()) }
#Preview("Notification") { GalleryView(name: "notification").capyTheme(Theme()) }
#Preview("Components · mint") { GalleryView(name: "components").capyTheme(Theme(accent: .mint)) }
#Preview("Rooms · larger type") { GalleryView(name: "rooms").capyTheme(Theme()).dynamicTypeSize(.xxLarge) }
#endif
