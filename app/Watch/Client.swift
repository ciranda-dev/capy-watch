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

  private var started: Bridge?
  private weak var model: AppModel?
  private var rooms: [Room] = []
  private var paging = Paging()
  private var changing: Set<String> = []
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
  private var listing = false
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
      // never the App Group's store instead: once moved out, a store there would fork this watch's writers
      guard let store = Storage.store() else {
        log.fault("the worklet didn't start: the store has no folder out of the App Group")
        return nil
      }
      do {
        let bridge = try Bridge(arguments: [folder.path, Self.relay, Self.blindPeers, store.path])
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
    model.react = { [weak self] room, row, emoji, on in self?.react(room, row, emoji, on) }
    model.edit = { [weak self] room, row, text in self?.edit(room, row, text) }
    model.vote = { [weak self] room, row, option in self?.vote(room, row, option) }
    model.startRecording = { recorder in recorder.start() }
    model.sendRecording = { [weak self] room, recorder in self?.sendVoice(room, recorder) }
    model.tryAgain = { [weak self] in self?.open() }
    model.loadContacts = { [weak self] in self?.contacts() }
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
      var unmoved = false // the store couldn't move out of the App Group
      // the extension never holds the store: this only starts again a worklet that didn't answer as it started
      for delay in [0, 1, 3] where state == nil && model.phase == shown {
        if delay > 0 {
          restart()
          try? await Task.sleep(for: .seconds(delay))
        }
        do {
          state = try await worklet().call("state", as: State.self)
        } catch {
          unmoved = (error as? Bridge.Failure)?.code == "STORE_UNMOVED"
          log.error("state: \(error.localizedDescription, privacy: .public)")
        }
      }
      if let state, shown == .linked || shown == .notLinked, state.linked != (shown == .linked) {
        log.error("watch.json and the worklet disagree on the link")
      }
      let before = model.phase
      let code = again
      again = nil // a code the first answer doesn't run is stale by the next
      if before.known(state?.linked, asked: shown) { answered = true }
      model.phase = before.after(state?.linked, asked: shown, unmoved: unmoved)
      guard before == shown, let state else { return }
      if state.linked {
        await reload()
        if let code { linkAgain(code) }
      }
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
    guard model?.phase == .linked else {
      log.notice("a code to link again while not linked: dropped")
      return
    }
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
        await busy { await self.reload() } // the rooms that opened before one failed are kept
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
    let orgs: [OrgRow] = await call("orgs") ?? [] // the rooms show without their organizations' names
    self.rooms = rooms
    model.orgs = orgs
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
  private func load(_ room: String, limit: Int? = nil) async -> Bool {
    let limit = limit ?? paging.limit(room)
    guard let page: Page = await call("page", ["room": room, "limit": limit]) else { return false }
    // a page shorter than one taken since may hold what changed after that one was read
    guard paging.took(room, limit: limit, more: page.more) else { return await load(room) }
    var read: [MessageRow] = []
    for message in page.messages {
      switch message.result {
      case .success(let message): read.append(row(message))
      case .failure(let error): log.error("a message of a page didn't decode: \(String(describing: error), privacy: .public)")
      }
    }
    model?.messages[room] = Self.rows(model?.messages[room] ?? [], read)
    showRooms()
    #if DEBUG
    // a simulator can't be tapped: `-openRoom 1` opens the room once its page is read
    if UserDefaults.standard.bool(forKey: "openRoom") { model?.openRoom = room }
    #endif
    return true
  }

  // read again each time the list opens: the account's other devices change it
  private func contacts() {
    Task {
      guard let model else { return }
      guard let read: Contacts = await call("contacts") else {
        if case .people(let rows, let requests, _) = model.contacts {
          model.contacts = .people(rows, requests: requests, reached: false)
        } else {
          model.contacts = .people([], requests: 0, reached: false)
        }
        return
      }
      let rows = read.people.map {
        ContactRow(
          id: $0.key, name: $0.name.isEmpty ? String(localized: "Someone") : $0.name, look: Self.look($0.key),
          status: $0.status, room: $0.room)
      }
      model.contacts = .people(
        rows.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }, requests: read.requests,
        reached: read.reached)
    }
  }

  private func older(_ room: String) {
    guard let limit = paging.older(room) else { return }
    model?.updating = true
    Task {
      // asked by scrolling, not by the person: the next return to the top asks again
      if await load(room, limit: limit) == false { log.error("an older page didn't come: \(room, privacy: .private) at \(limit, privacy: .public)") }
      paging.ended(room)
      model?.updating = false
    }
  }

  private func put(_ room: String, _ row: MessageRow) {
    guard let model else { return }
    var list = model.messages[room] ?? []
    Self.place(row, in: &list)
    model.messages[room] = list
  }

  private func showRooms() {
    guard let model else { return }
    let rows = rooms.map { room in
      let list = model.messages[room.id] ?? []
      let last = list.last { $0.body != .locked && $0.line == nil }
      return RoomRow(
        id: room.id, name: room.name, look: Self.look(room.id), org: room.org.map { OrgRow(id: $0.id, name: $0.name) },
        host: room.org?.host, photo: room.photo.flatMap { Data(base64Encoded: $0) },
        preview: last.map { Self.preview($0.body) } ?? .none,
        previewBy: last.flatMap { $0.mine ? nil : $0.author.name }, at: list.last { $0.line == nil }?.at,
        pinned: room.pinned != nil, muted: room.muted, standing: Self.standings[room.standing ?? ""] ?? .member)
    }
    let pins = rooms.reduce(into: [String: Double]()) { $0[$1.id] = $1.pinned }
    model.rooms = rows.isEmpty ? .empty : .rooms(Self.ordered(rows, pins: pins))
  }

  // the pinned ones first, the newest pin on top as on the phone, then the newest message first
  nonisolated static func ordered(_ rows: [RoomRow], pins: [String: Double]) -> [RoomRow] {
    rows.sorted {
      let (a, b) = (pins[$0.id] ?? -1, pins[$1.id] ?? -1)
      return a != b ? a > b : ($0.at ?? .distantPast) > ($1.at ?? .distantPast)
    }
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
    case "changed":
      // a burst of reactions or votes is read back once
      guard let room = (value as? [String: String])?["room"], changing.insert(room).inserted else { return }
      Task {
        try? await Task.sleep(for: .milliseconds(300))
        changing.remove(room)
        _ = await list()
        _ = await load(room)
      }
    case "rooms":
      // a pin or a mute from another device: the list again, and no room's page
      guard !listing else { return }
      listing = true
      Task {
        try? await Task.sleep(for: .milliseconds(300))
        listing = false
        _ = await list()
      }
    case "fault":
      let message = (value as? [String: Any])?["message"] as? String ?? name
      log.fault("worklet: \(message, privacy: .public)")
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
      do {
        let result: Sent = try await busy { try await self.worklet().call("send", ["room": room, "text": text]) }
        // its record may have come first and taken the pending row's place
        model?.messages[room]?.removeAll { $0.id == row.id }
        var sent = row
        sent.id = result.id
        sent.send = result.held ? .sent : .waiting
        if let i = model?.messages[room]?.firstIndex(where: { $0.id == result.id }) {
          model?.messages[room]?[i].send = sent.send
        } else {
          model?.messages[room, default: []].append(sent)
        }
        // another device's record of the same words took the pending row's place: it is sent, as its page says
        if let i = model?.messages[room]?.firstIndex(where: { $0.id != result.id && Self.sentFrom($0, row) }) {
          model?.messages[room]?[i].send = .sent
        }
        // once its row says it waits, so the polling sees it
        if result.held { allHeld(room) }
        pollHeld()
      } catch {
        log.error("send: \(error.localizedDescription, privacy: .public)")
        if let i = model?.messages[room]?.firstIndex(where: { $0.id == row.id }) {
          model?.messages[room]?[i].send = .failed
        } else if let i = model?.messages[room]?.firstIndex(where: { Self.sentFrom($0, row) }) {
          // its record came while it was sent, so it was written: a blind peer may not have it yet
          model?.messages[room]?[i].send = .waiting
          pollHeld()
        }
      }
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

  // shown at once, then the page as the worklet reads it back, or as it was when the worklet refused it
  private func change(_ room: String, _ row: MessageRow, _ method: String, _ params: [String: Any], _ shown: (inout MessageRow) -> Void) {
    var now = row
    shown(&now)
    put(room, now)
    Task {
      do {
        let result: Held = try await busy { try await self.worklet().call(method, params.merging(["room": room, "message": row.id]) { a, _ in a }) }
        if result.held { allHeld(room) }
      } catch {
        log.error("\(method, privacy: .public): \(error.localizedDescription, privacy: .public)")
        WKInterfaceDevice.current().play(.failure)
      }
      _ = await load(room)
    }
  }

  private func react(_ room: String, _ row: MessageRow, _ emoji: String, _ on: Bool) {
    change(room, row, "react", ["emoji": emoji, "on": on]) { row in
      if let i = row.reactions.firstIndex(where: { $0.emoji == emoji }) {
        row.reactions[i].count += on ? 1 : -1
        row.reactions[i].mine = on
        if row.reactions[i].count <= 0 { row.reactions.remove(at: i) }
      } else if on {
        row.reactions.append(ReactionRow(emoji: emoji, count: 1, mine: true))
      }
    }
  }

  private func edit(_ room: String, _ row: MessageRow, _ text: String) {
    change(room, row, "edit", ["text": text]) { row in
      row.body = .text(text)
      row.edited = true
    }
  }

  // one answer, or with many allowed, the person's others and this one in or out
  private func vote(_ room: String, _ row: MessageRow, _ option: Int) {
    guard let poll = row.poll else { return }
    let chosen = poll.multiple ? (poll.mine.contains(option) ? poll.mine.filter { $0 != option } : (poll.mine + [option]).sorted()) : [option]
    change(room, row, "vote", ["choices": chosen]) { row in
      guard var poll = row.poll else { return }
      for i in poll.mine where poll.counts.indices.contains(i) { poll.counts[i] -= 1 }
      for i in chosen where poll.counts.indices.contains(i) { poll.counts[i] += 1 }
      poll.mine = chosen
      row.poll = poll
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
    paging = Paging()
    model?.messages = [:]
    model?.orgs = []
    model?.rooms = .loading
    model?.contacts = .loading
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
  private struct Org: Decodable { let id, name: String; let host: String? }
  private struct Room: Decodable { let id, name: String; let muted: Bool; let org: Org?; let photo, standing: String?; let pinned: Double? }
  private struct Contact: Decodable { let key, name: String; let status, room: String? }
  private struct Contacts: Decodable { let people: [Contact]; let requests: Int; let reached: Bool }
  private struct Joined: Decodable { let joined: [String]; let ended: String }
  private struct Sent: Decodable { let id: String; let held: Bool }
  private struct Held: Decodable { let held: Bool }
  private struct File: Decodable { let data: String }
  private struct Heard: Decodable { let room: String; let message: Message }

  private static let me = Person(name: "", tag: "", look: 0)
}

extension Client {
  // what a room shows once a page is read: what isn't sent yet, then the page; what apply refused since, or
  // someone deleted, leaves it. Built once: a room read back to its first message holds thousands of rows
  static func rows(_ before: [MessageRow], _ page: [MessageRow]) -> [MessageRow] {
    let waiting = Set(before.filter { $0.send == .waiting }.map(\.id))
    let newest = newestShown(before)
    var list = before.filter { $0.send == .sending || $0.send == .failed }
    let kept = list.count
    var at = Dictionary(list.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { first, _ in first })
    for var row in page {
      if waiting.contains(row.id) { row.send = .waiting }
      if let i = at[row.id] ?? pending(row, in: list[..<kept], after: newest) {
        replace(&list, i, row)
        at[row.id] = i
      } else {
        at[row.id] = list.count
        list.append(row)
      }
    }
    return list.sorted { $0.at < $1.at }
  }

  // a row over the one of its id, or over the pending row it was sent from
  static func place(_ row: MessageRow, in list: inout [MessageRow]) {
    if let i = list.firstIndex(where: { $0.id == row.id }) ?? pending(row, in: list[...], after: newestShown(list)) {
      replace(&list, i, row)
    } else {
      list.append(row)
    }
  }

  // the row a message of this watch shows as while it is sent, before the worklet has said its id: only a record
  // after every one the room showed takes it, never an older one with the same words; in a room that showed none,
  // its send replaces it
  private static func pending(_ row: MessageRow, in rows: ArraySlice<MessageRow>, after newest: String) -> Int? {
    guard row.mine, row.line == nil, !newest.isEmpty, row.id > newest else { return nil }
    return rows.firstIndex { $0.id.hasPrefix("local-") && $0.send == .sending && $0.body == row.body }
  }

  // ids are in the order the room's records give them
  private static func newestShown(_ rows: [MessageRow]) -> String {
    rows.filter { $0.line == nil && !$0.id.hasPrefix("local-") }.map(\.id).max() ?? ""
  }

  // the record that took a pending row's place
  static func sentFrom(_ record: MessageRow, _ pending: MessageRow) -> Bool {
    record.mine && record.send == .sending && !record.id.hasPrefix("local-") && record.body == pending.body
  }

  // a page doesn't know if a blind peer has it, and only its send says when one is sent
  private static func replace(_ list: inout [MessageRow], _ i: Int, _ row: MessageRow) {
    var row = row
    if list[i].send == .waiting || list[i].send == .sending { row.send = list[i].send }
    list[i] = row
  }
}

extension Client {
  // how much of each room is asked for: a page more each time its top comes into sight, while older messages are left
  struct Paging {
    static let page = 50
    private var limits: [String: Int] = [:]
    private var more: Set<String> = []
    private var asking: Set<String> = []

    func limit(_ room: String) -> Int { limits[room, default: Self.page] }

    // the next page's limit, kept once that page comes; nil once the room's first message is shown, or while it is asked
    mutating func older(_ room: String) -> Int? {
      guard more.contains(room), !asking.contains(room) else { return nil }
      asking.insert(room)
      return limit(room) + Self.page
    }

    mutating func ended(_ room: String) { asking.remove(room) }

    // false for a page shorter than one taken since, which shows instead
    mutating func took(_ room: String, limit: Int, more: Bool) -> Bool {
      guard limit >= self.limit(room) else { return false }
      limits[room] = limit
      if more { self.more.insert(room) } else { self.more.remove(room) }
      return true
    }
  }
}
