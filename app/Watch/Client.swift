import Foundation
import UserNotifications
import WatchKit
import os

// nothing of a message, a key or a token is logged
@MainActor
final class Client {
  static let shared = Client()

  private static let relay = setting("relay", "CapyRelayURL")
  private static let blindPeers = setting("blindPeers", "CapyBlindPeers")
  private static let page = 50

  private var started: Bridge?
  private weak var model: AppModel?
  private var rooms: [Room] = []
  private var limits: [String: Int] = [:]
  private var code: LinkCode?
  private var expires = Date()
  private var label = ""
  private var wrong = false
  private var backgrounded = false
  private var suspended = false
  private var inFlight = 0 // sends and replies: the worklet isn't suspended under them
  private var stopped = false // the last worklet stopped: the next one is told the APNs token again
  private var restartedAt: ContinuousClock.Instant?
  private var answered = false
  private var again: LinkCode?
  private var token: String?
  private var gateways: String?
  private var polling: Task<Void, Never>?
  private var pushFailed = false {
    didSet { model?.pushFailed = pushFailed }
  }
  private let log = Logger(subsystem: "dev.ciranda.capy.watchkitapp", category: "client")

  private init() {}

  private var bridge: Bridge? {
    if started == nil, !Self.relay.isEmpty, let folder = Storage.folder {
      do {
        let bridge = try Bridge(arguments: [folder.path, Self.relay, Self.blindPeers])
        bridge.onEvent = { [weak self] name, data in self?.event(name, data) }
        bridge.onEnd = { [weak self, weak bridge] in
          if let self, self.started === bridge { self.ended() }
        }
        started = bridge
        if stopped {
          stopped = false
          sendToken()
        }
        if model?.phase == .broken(.didntStart) { open() }
      } catch {
        log.error("the worklet didn't start: \(error.localizedDescription, privacy: .public)")
      }
    }
    return started
  }

  private func worklet() throws -> Bridge {
    guard let bridge else { throw Bridge.Failure(errorDescription: "The worklet didn't start") }
    return bridge
  }

  // A new worklet for the next call: one whose watch didn't open stays that way
  private func restart() {
    started?.stop()
    started = nil
    suspended = false
  }

  private func ended() {
    started = nil
    suspended = false
    stopped = true
    if linking { model?.link = .failed(reason: String(localized: "The link was stopped: start again")) }
    settle()
    // once in 30 s at most, so a worklet that stops as it starts doesn't loop
    if !backgrounded, model?.phase == .linked, restartedAt.map({ ContinuousClock.now - $0 > .seconds(30) }) ?? true {
      restartedAt = .now
      Task { await reconnect() }
    }
  }

  func start(_ model: AppModel) {
    guard self.model == nil else { return }
    self.model = model
    model.pushFailed = pushFailed
    if Self.relay.isEmpty {
      model.phase = .notLinked
      model.connection = .noGateway
      model.startLink = { [weak model] in model?.link = .noGateway }
      return
    }
    model.startLink = { [weak self] in self?.startLink() }
    Phone.shared.onLink = { [weak self] code, again in
      if again { self?.linkAgain(code) } else { self?.linkFromPhone(code) }
    }
    Phone.shared.onGateways = { [weak self] gateways in self?.setGateways(gateways) }
    Phone.shared.start()
    model.cancelLink = { [weak self] in Task { await self?.cancelLink() } }
    model.send = { [weak self] room, text in self?.send(room, text) }
    model.retry = { [weak self] room, id in self?.retry(room, id) }
    model.removeWatch = { [weak self] in self?.erase() }
    model.reconnect = { [weak self] in Task { await self?.reconnect() } }
    model.loadOlder = { [weak self] room in self?.older(room) }
    model.startRecording = { recorder in recorder.start() }
    model.sendRecording = { [weak self] room, recorder in self?.sendVoice(room, recorder) }
    model.tryAgain = { [weak self] in self?.open() }
    MediaCenter.shared.fetchPhoto = { [weak self] key in try await self?.photo(key) }
    MediaCenter.shared.fetchVoice = { [weak self] key in try await self?.voice(key) }
    // from what is kept, not the worklet, which takes seconds to start on a watch
    model.phase = Storage.folder.map(Storage.linked(in:)) == true ? .linked : .notLinked
    open()
  }

  private func open() {
    guard let model else { return }
    guard bridge != nil else {
      model.phase = .broken(.didntStart)
      return
    }
    let shown = model.phase
    Task {
      var state: State?
      // the notification extension's worklet may hold the store a moment
      for delay in [0, 1, 3] where state == nil && model.phase == shown {
        if delay > 0 {
          restart()
          try? await Task.sleep(for: .seconds(delay))
        }
        state = await call("state")
      }
      if let state, shown == .linked || shown == .notLinked, state.linked != (shown == .linked) {
        log.error("watch.json and the worklet disagree on the link")
      }
      let before = model.phase
      if before.known(state?.linked, asked: shown) { answered = true }
      model.phase = before.after(state?.linked, asked: shown)
      guard before == shown, let state else { return }
      if state.linked {
        await reload()
        if let code = again { linkAgain(code) }
      }
      again = nil
      #if DEBUG
      // a simulator can't be tapped: `-autoLink 1` presses "Link to my account"
      if UserDefaults.standard.bool(forKey: "autoLink"), !state.linked {
        model.phase = .linking
        startLink()
      }
      #endif
    }
  }

  func foreground() {
    backgrounded = false
    wake()
    guard model != nil, !Self.relay.isEmpty else { return }
    Task { await reconnect() }
    pollHeld()
  }

  func background() {
    backgrounded = true
    polling?.cancel()
    polling = nil
    settle()
  }

  private func settle() {
    guard backgrounded, !suspended, inFlight == 0, !linking, let started else { return }
    started.suspend()
    suspended = true
  }

  private func wake() {
    guard suspended else { return }
    started?.resume()
    suspended = false
  }

  private func busy<T>(_ work: () async throws -> T) async rethrows -> T {
    inFlight += 1
    wake()
    defer {
      inFlight -= 1
      settle()
    }
    return try await work()
  }

  private func reconnect() async {
    guard answered else { return }
    let restarted = started == nil
    do {
      try await worklet().call("reconnect")
    } catch {
      log.error("reconnect: \(error.localizedDescription, privacy: .public)")
      return
    }
    guard model?.phase == .linked else { return }
    if restarted || model?.connection != .ok {
      await reload()
    } else {
      await checkHeld()
    }
  }

  private func linkFromPhone(_ code: LinkCode) {
    guard let model, model.phase != .linked, !linking else { return }
    model.phase = .linking
    startLink(code)
  }

  // nothing is shown: the rooms the account joined since the link come into the list
  private func linkAgain(_ code: LinkCode) {
    guard model?.phase == .linked else { return }
    // a code that woke the app comes before the worklet's first answer: open() runs it then
    guard answered else {
      again = code
      return
    }
    again = nil
    Task {
      do {
        let params = ["nameplate": code.nameplate, "secret": code.secret]
        let link: Joined = try await busy { try await self.worklet().call("linkAgain", params) }
        if link.ended != "linked" { log.notice("linked again: \(link.ended, privacy: .public)") }
        if !link.joined.isEmpty { await busy { await self.reload() } }
      } catch {
        log.error("linkAgain: \(error.localizedDescription, privacy: .public)")
      }
    }
  }

  private func startLink(_ given: LinkCode? = nil) {
    model?.link = .requesting
    let params: [String: Any] = given.map { ["nameplate": $0.nameplate, "secret": $0.secret] } ?? [:]
    Task {
      do {
        let shown: Code = try await worklet().call("startLink", params)
        let code = LinkCode(nameplate: shown.nameplate, secret: shown.secret)
        self.code = code
        expires = Date(timeIntervalSince1970: shown.expires / 1000)
        label = shown.label
        model?.link = wrong ? .wrongCode(code: code, expires: expires) : .waiting(code: code, expires: expires)
        wrong = false
      } catch {
        log.error("startLink: \(error.localizedDescription, privacy: .public)")
        model?.link = .failed(reason: String(localized: "Couldn't start linking. Try again."))
        settle()
      }
    }
  }

  private func cancelLink() async {
    do {
      try await worklet().call("cancelLink")
    } catch {
      log.error("cancelLink: \(error.localizedDescription, privacy: .public)")
    }
  }

  private var linking: Bool {
    switch model?.link {
    case .requesting, .waiting, .wrongCode, .confirm, .accepted, .adding: return true
    default: return false
    }
  }

  private func linkEvent(_ state: String, _ data: Any?) {
    defer { if state != "linked" { settle() } } // after linked, once its rooms are read
    guard let model, let code else { return }
    switch state {
    case "dialed": model.link = .waiting(code: code, expires: expires, step: .checking)
    case "matched": model.link = .waiting(code: code, expires: expires, step: .matched)
    case "asked":
      let on = (data as? [String: Any])?["name"] as? String ?? ""
      model.link = .confirm(watch: label, on: on, expires: expires)
    case "welcome": model.link = .accepted(roomsSoFar: data as? Int ?? 0, total: data as? Int)
    case "adding": model.link = .adding(rooms: data as? Int ?? 0)
    case "linked":
      model.link = .done(label: label)
      Task {
        await busy { await self.reload() }
        #if DEBUG
        if UserDefaults.standard.bool(forKey: "autoLink") {
          try? await Task.sleep(for: .seconds(5))
          model.phase = .linked
        }
        #endif
      }
    case "expired": model.link = .expired
    case "wrong":
      wrong = true
      startLink()
    case "refused": model.link = .failed(reason: String(localized: "It was declined on your other device"))
    case "cancelled": break
    case "gone": model.link = .failed(reason: String(localized: "The link was stopped: start again"))
    default: model.link = .failed(reason: String(localized: "Something went wrong between the two devices: start again"))
    }
  }

  // the rooms and whose each is, as the iPhone's map names them
  private func list() async -> Bool {
    guard let model, let rooms: [Room] = await call("rooms") else { return false }
    guard let orgs: [Org] = await call("orgs") else { return false }
    self.rooms = rooms
    model.orgs = orgs.map { OrgRow(id: $0.id, name: $0.name) }
    showRooms()
    return true
  }

  private func reload() async {
    guard let model, await list() else {
      model?.connection = .gatewayUnreachable
      return
    }
    var reached = rooms.isEmpty
    for room in rooms {
      if await load(room.id) { reached = true }
    }
    model.connection = reached ? .ok : .gatewayUnreachable
    await checkHeld()
  }

  private func pollHeld() {
    guard polling == nil, !backgrounded, waiting else { return }
    polling = Task {
      while !backgrounded, waiting {
        try? await Task.sleep(for: .seconds(15))
        if Task.isCancelled { return }
        await checkHeld()
      }
      polling = nil
    }
  }

  private var waiting: Bool {
    model?.messages.values.contains { $0.contains { $0.send == .waiting } } == true
  }

  private func checkHeld() async {
    guard let model else { return }
    for (room, list) in model.messages where list.contains(where: { $0.send == .waiting }) {
      let answer: Held? = await call("held", ["room": room])
      if answer?.held == true { allHeld(room) }
    }
  }

  // false when no peer had the room (or the worklet failed): offline, not an empty room
  private func load(_ room: String) async -> Bool {
    let limit = limits[room, default: Self.page]
    guard let page: [Decoded<Message>] = await call("page", ["room": room, "limit": limit]) else { return false }
    for message in page {
      switch message.result {
      case .success(let message): put(room, row(message))
      case .failure(let error): log.error("a message of a page didn't decode: \(String(describing: error), privacy: .public)")
      }
    }
    model?.messages[room]?.sort { $0.at < $1.at }
    showRooms()
    #if DEBUG
    // a simulator can't be tapped: `-openRoom 1` opens the room once its page is read
    if UserDefaults.standard.bool(forKey: "openRoom") { model?.openRoom = room }
    #endif
    return true
  }

  private func older(_ room: String) {
    limits[room, default: Self.page] += Self.page
    model?.updating = true
    Task {
      if await load(room) == false { model?.connection = .gatewayUnreachable }
      model?.updating = false
    }
  }

  private func put(_ room: String, _ row: MessageRow) {
    guard let model else { return }
    var list = model.messages[room] ?? []
    if let i = list.firstIndex(where: { $0.id == row.id }) {
      var row = row
      if list[i].send == .waiting { row.send = .waiting } // a page doesn't know if a blind peer has it
      list[i] = row
    } else {
      list.append(row)
    }
    model.messages[room] = list
  }

  private func showRooms() {
    guard let model else { return }
    let rows = rooms.map { room in
      let list = model.messages[room.id] ?? []
      let last = list.last { $0.body != .locked }
      return RoomRow(
        id: room.id, name: room.name, look: Self.look(room.id), org: room.org.map { OrgRow(id: $0.id, name: $0.name) },
        preview: last.map { Self.preview($0.body) } ?? .none,
        previewBy: last.flatMap { $0.mine ? nil : $0.author.name }, at: list.last?.at, muted: room.muted)
    }
    model.rooms = rows.isEmpty ? .empty : .rooms(rows.sorted { ($0.at ?? .distantPast) > ($1.at ?? .distantPast) })
  }

  private func event(_ name: String, _ data: Data) {
    let value = try? JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed)
    switch name {
    case "link":
      guard let link = value as? [String: Any], let state = link["state"] as? String else { return }
      linkEvent(state, link["data"])
    case "message":
      do {
        let heard = try JSONDecoder().decode(Heard.self, from: data)
        put(heard.room, row(heard.message))
        showRooms()
      } catch {
        log.error("a message event didn't decode: \(String(describing: error), privacy: .public)")
      }
    case "deleted":
      guard let deleted = value as? [String: String], let room = deleted["room"], let id = deleted["id"],
        var row = model?.messages[room]?.first(where: { $0.id == id })
      else { return }
      row.body = .deleted
      row.media = nil
      put(room, row)
      showRooms()
    default:
      let message = (value as? [String: Any])?["message"] as? String ?? name
      log.error("worklet: \(message, privacy: .public)")
    }
  }

  private func send(_ room: String, _ text: String) {
    let row = MessageRow(id: "local-" + UUID().uuidString, author: Self.me, mine: true, at: Date(), body: .text(text), send: .sending)
    put(room, row)
    deliver(room, row)
  }

  private func retry(_ room: String, _ id: String) {
    guard var row = model?.messages[room]?.first(where: { $0.id == id }), case .text = row.body else { return }
    row.send = .sending
    put(room, row)
    deliver(room, row)
  }

  private func deliver(_ room: String, _ row: MessageRow) {
    guard case .text(let text) = row.body else { return }
    Task {
      var sent = row
      do {
        let result: Sent = try await busy { try await self.worklet().call("send", ["room": room, "text": text]) }
        model?.messages[room]?.removeAll { $0.id == row.id }
        sent.id = result.id
        sent.send = result.held ? .sent : .waiting
        if result.held { allHeld(room) }
        pollHeld()
      } catch {
        log.error("send: \(error.localizedDescription, privacy: .public)")
        sent.send = .failed
      }
      put(room, sent)
      showRooms()
    }
  }

  private func sendVoice(_ room: String, _ recorder: VoiceRecorder) {
    Task {
      var held = false
      let sent = await busy {
        await recorder.send { webm, duration, waveform in
          let result: Sent = try await self.worklet().call(
            "sendVoice", ["room": room, "webm": webm.base64EncodedString(), "duration": duration, "waveform": waveform])
          held = result.held
          let voice = VoiceRow(duration: duration, waveform: waveform, bytes: UInt64(webm.count), state: .ready)
          self.put(
            room,
            MessageRow(
              id: result.id, author: Self.me, mine: true, at: Date(), body: .voice(length: When.clock(ms: duration)),
              send: held ? .sent : .waiting, media: .voice(voice)))
          if held { self.allHeld(room) }
          self.showRooms()
          self.pollHeld()
        }
      }
      WKInterfaceDevice.current().play(!sent ? .failure : held ? .success : .retry)
    }
  }

  // A blind peer holds the room's writer to its end: every message written before it too
  private func allHeld(_ room: String) {
    guard var list = model?.messages[room] else { return }
    for i in list.indices where list[i].send == .waiting { list[i].send = .sent }
    model?.messages[room] = list
  }

  // kept by the worklet; sent again once an erase drops it
  private func setGateways(_ json: String) {
    gateways = json
    guard let map = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any] else {
      log.error("the iPhone's gateways aren't a JSON object")
      return
    }
    Task {
      await busy {
        do {
          try await self.worklet().call("setGateways", map)
        } catch {
          self.log.error("setGateways: \(error.localizedDescription, privacy: .public)")
        }
        // the map is kept before its rooms are moved: the names are read even when moving one failed
        if self.answered, self.model?.phase == .linked { _ = await self.list() }
      }
    }
  }

  private func erase() {
    rooms = []
    limits = [:]
    model?.messages = [:]
    model?.orgs = []
    model?.rooms = .loading
    Task {
      do {
        try await busy { try await self.worklet().call("erase") }
        if let gateways { setGateways(gateways) }
      } catch {
        log.error("erase: \(error.localizedDescription, privacy: .public)")
        model?.phase = .broken(.notErased)
      }
    }
  }

  private func photo(_ key: MediaCenter.Key) async throws -> URL {
    let file: File = try await worklet().call("file", ["room": key.room, "message": key.message, "index": key.part])
    guard let bytes = Data(base64Encoded: file.data) else { throw Bridge.Failure(errorDescription: "Not base64") }
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(key.message)-\(key.part)")
    try bytes.write(to: url, options: .completeFileProtection)
    return url
  }

  private func voice(_ key: MediaCenter.Key) async throws -> Data {
    let file: File = try await worklet().call("voice", ["room": key.room, "message": key.message])
    guard let bytes = Data(base64Encoded: file.data) else { throw Bridge.Failure(errorDescription: "Not base64") }
    return bytes
  }

  func registerPush(_ deviceToken: Data) {
    guard !Self.relay.isEmpty else { return }
    token = deviceToken.map { String(format: "%02x", $0) }.joined()
    sendToken()
  }

  private func sendToken() {
    guard let token else { return }
    Task {
      for delay in [0, 5, 30, 120] {
        try? await Task.sleep(for: .seconds(delay))
        do {
          try await busy { try await self.worklet().call("registerPush", ["token": token]) }
          pushFailed = false
          return
        } catch {
          log.error("registerPush: \(error.localizedDescription, privacy: .public)")
        }
      }
      pushFailed = true
    }
  }

  func registerFailed(_ error: Error) {
    log.error("no APNs token: \(error.localizedDescription, privacy: .public)")
    pushFailed = true
  }

  func reply(room: String, text: String, title: String) async {
    guard !text.isEmpty else { return }
    let content = UNMutableNotificationContent()
    do {
      let sent: Sent = try await busy { try await self.worklet().call("send", ["room": room, "text": text]) }
      if sent.held { return }
      put(room, MessageRow(id: sent.id, author: Self.me, mine: true, at: Date(), body: .text(text), send: .waiting))
      showRooms()
      pollHeld()
      content.title = String(localized: "Your reply isn't sent yet")
      content.body = String(localized: "It goes to \(title) the next time you open Capy")
    } catch {
      log.error("reply: \(error.localizedDescription, privacy: .public)")
      content.title = String(localized: "Couldn't send your reply")
      content.body = String(localized: "Tap to open \(title) and try again")
    }
    content.threadIdentifier = room
    content.userInfo = ["roomId": room]
    do {
      try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "reply-\(room)", content: content, trigger: nil))
    } catch {
      log.error("the reply's notification: \(error.localizedDescription, privacy: .public)")
    }
  }

  func open(room: String) {
    guard let model, answered, model.phase == .linked else { return }
    model.openRoom = room
  }

  private static func setting(_ argument: String, _ key: String) -> String {
    #if DEBUG
    if let value = UserDefaults.standard.string(forKey: argument) { return value }
    #endif
    return Bundle.main.object(forInfoDictionaryKey: key) as? String ?? ""
  }

  private func call<T: Decodable>(_ method: String, _ params: [String: Any] = [:]) async -> T? {
    do {
      return try await worklet().call(method, params, as: T.self)
    } catch {
      log.error("\(method, privacy: .public): \(error.localizedDescription, privacy: .public)")
      return nil
    }
  }

  private struct State: Decodable { let linked: Bool }
  private struct Code: Decodable { let nameplate, secret, label: String; let expires: Double }
  private struct Org: Decodable { let id, name: String }
  private struct Room: Decodable { let id, name: String; let muted: Bool; let org: Org? }
  private struct Joined: Decodable { let joined: [String]; let ended: String }
  private struct Sent: Decodable { let id: String; let held: Bool }
  private struct Held: Decodable { let held: Bool }
  private struct File: Decodable { let data: String }
  private struct Heard: Decodable { let room: String; let message: Message }

  private struct Message: Decodable {
    let id, author, tag, kind: String
    let at: Double
    let name, text, status: String?
    let clears: Double?
    let meeting: Double?
    let mine, locked: Bool
    let files: [Attachment]?
    let voice: Voice?
  }

  private struct Voice: Decodable {
    let duration: Int?
    let waveform: [Int]
    let bytes: UInt64
    let state: String
  }

  private static let voiceStates: [String: VoiceRow.State] = ["ready": .ready, "tooLong": .tooLong, "tooBig": .tooBig]

  // one message that doesn't decode is logged and skipped, not the room blanked
  private struct Decoded<T: Decodable>: Decodable {
    let result: Result<T, Error>
    init(from decoder: Decoder) throws { result = Result { try T(from: decoder) } }
  }

  // Each field on its own: one odd field doesn't hide the message
  private struct Attachment: Decodable {
    let index: Int?
    let name, type, preview: String?
    let size: Int64?
    let width, height: Int?
    let fetchable: Bool

    private enum CodingKeys: String, CodingKey { case index, name, type, preview, size, width, height, fetchable }

    init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      index = try? c.decode(Int.self, forKey: .index)
      name = try? c.decode(String.self, forKey: .name)
      type = try? c.decode(String.self, forKey: .type)
      preview = try? c.decode(String.self, forKey: .preview)
      size = try? c.decode(Int64.self, forKey: .size)
      width = try? c.decode(Int.self, forKey: .width)
      height = try? c.decode(Int.self, forKey: .height)
      fetchable = (try? c.decode(Bool.self, forKey: .fetchable)) ?? false
    }
  }

  private static let me = Person(name: "", tag: "", look: 0)

  private func row(_ m: Message) -> MessageRow {
    let author = Person(
      name: m.name ?? String(localized: "Someone"), tag: "#" + m.tag, look: Self.look(m.author), status: m.status,
      statusEnds: m.clears.map { Date(timeIntervalSince1970: $0 / 1000) }, meetingEnds: m.meeting.map { Date(timeIntervalSince1970: $0 / 1000) })
    var row = MessageRow(id: m.id, author: author, mine: m.mine, at: Date(timeIntervalSince1970: m.at / 1000), body: .locked)
    if m.locked { return row }
    let files = m.files ?? []
    let photos = files.enumerated().filter { $0.element.type?.hasPrefix("image/") == true }
    if m.kind == "voice" {
      row.body = .voice(length: m.voice?.duration.map { When.clock(ms: $0) } ?? "")
      row.media = m.voice.map {
        .voice(VoiceRow(duration: $0.duration, waveform: $0.waveform, bytes: $0.bytes, state: Self.voiceStates[$0.state] ?? .incomplete))
      }
    } else if !photos.isEmpty {
      row.body = .photo(count: photos.count)
      row.media = .photos(
        photos.map { place, file in
          PhotoRow(
            index: file.index ?? place, name: file.name ?? "", size: file.size, width: file.width, height: file.height,
            preview: file.preview.flatMap(WatchImage.dataURL), fetchable: file.fetchable)
        })
    } else if let file = files.first {
      row.body = .file(name: file.name ?? "", size: file.size.map(When.size) ?? "")
    } else {
      row.body = .text(m.text ?? "")
    }
    return row
  }

  private static func look(_ id: String) -> Int {
    id.unicodeScalars.reduce(0) { $0 + Int($1.value) } % 5
  }

  private static func preview(_ body: Body) -> Preview {
    switch body {
    case .text(let s):
      if case .block(let code, _) = MessageText.runs(s).first { return .code(code.components(separatedBy: "\n").first ?? code) }
      return .text(s)
    case .photo: return .photo
    case .video: return .video
    case .file(let name, _): return .file(name)
    case .voice: return .voice
    case .videoMessage: return .videoMessage
    case .sticker: return .sticker
    case .deleted: return .deleted
    case .locked: return .none
    }
  }
}
