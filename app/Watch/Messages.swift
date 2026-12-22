import Foundation

// the worklet's messages as the rows the screens show
extension Client {
  struct Message: Decodable {
    let id, author, tag, kind: String
    let at: Double
    let name, text, status: String?
    let clears: Double?
    let meeting: Double?
    let mine, locked: Bool
    let files: [Attachment]?
    let voice: Voice?
  }

  struct Voice: Decodable {
    let duration: Int?
    let waveform: [Int]
    let bytes: UInt64
    let state: String
  }

  private static let voiceStates: [String: VoiceRow.State] = ["ready": .ready, "tooLong": .tooLong, "tooBig": .tooBig]

  // one message that doesn't decode is logged and skipped, not the room blanked
  struct Decoded<T: Decodable>: Decodable {
    let result: Result<T, Error>
    init(from decoder: Decoder) throws { result = Result { try T(from: decoder) } }
  }

  // Each field on its own: one odd field doesn't hide the message
  struct Attachment: Decodable {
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

  func row(_ m: Message) -> MessageRow {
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

  static func look(_ id: String) -> Int {
    id.unicodeScalars.reduce(0) { $0 + Int($1.value) } % 5
  }

  static func preview(_ body: Body) -> Preview {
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
