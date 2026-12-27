import Foundation

enum Language: String, CaseIterable, Identifiable {
  case en, ptBR = "pt-BR", es, ar, zhHans = "zh-Hans", fr, it, de, nl, pl, ru, uk, tr, ja, ko, hi
  var id: String { rawValue }
  var isRTL: Bool { self == .ar }
  // Each language in its own words, never translated (the way back is readable in any language)
  var nativeName: String {
    switch self {
    case .en: return "English"
    case .ptBR: return "Português"
    case .es: return "Español"
    case .ar: return "العربية"
    case .zhHans: return "简体中文"
    case .fr: return "Français"
    case .it: return "Italiano"
    case .de: return "Deutsch"
    case .nl: return "Nederlands"
    case .pl: return "Polski"
    case .ru: return "Русский"
    case .uk: return "Українська"
    case .tr: return "Türkçe"
    case .ja: return "日本語"
    case .ko: return "한국어"
    case .hi: return "हिन्दी"
    }
  }
}

struct Person: Hashable {
  var name: String
  var tag: String
  var look: Int
  var photo: Data? = nil
  var status: String? = nil
  var statusEnds: Date? = nil
}

struct OrgRow: Identifiable, Hashable, Decodable {
  var id: String
  var name: String
}

enum Preview: Hashable {
  case none
  case text(String)
  case code(String)
  case photo
  case video
  case file(String)
  case voice
  case videoMessage
  case sticker
  case deleted
  case call
}

struct RoomRow: Identifiable, Hashable {
  var id: String
  var name: String
  var look: Int
  var org: OrgRow? = nil
  var host: String? = nil // a room another organization shares with org
  var photo: Data? = nil
  var preview: Preview = .none
  var previewBy: String? = nil
  var at: Date? = nil
  var unread: Int = 0
  var pinned = false
  var muted = false
  var standing: Standing = .member
}

enum Standing: Hashable {
  case member
  case muted
  case removed
}

enum Body: Hashable {
  case text(String)
  case photo(count: Int)
  case video
  case file(name: String, size: String)
  case voice(length: String)
  case videoMessage(length: String)
  case sticker(name: String)
  case deleted
  case locked
}

enum SendState: Hashable {
  case sent
  case sending
  case waiting
  case failed
}

struct MessageRow: Identifiable, Hashable {
  var id: String
  var author: Person
  var mine: Bool
  var at: Date
  var body: Body
  var seen = false
  var send: SendState = .sent
  var pinned: Date? = nil
  var edited = false
  var mayEdit = false
  var media: MediaRow? = nil
  var line: LineRow? = nil
  var reactions: [ReactionRow] = []
  var poll: PollRow? = nil
  var local: String? = nil // the pending row this watch showed it as while it was sent
}

struct PollRow: Hashable {
  var question: String
  var options: [String]
  var counts: [Int]
  var mine: [Int]
  var mayVote: Bool
  var closed: Bool
  var multiple = false
}

enum LineRow: Hashable {
  case joined
  case left(String?)
  case renamed(String?, room: String)
  case pictured(String?)
  case unpictured(String?)
  case askOn(String?)
  case askOff(String?)
  case start(room: String)
}

struct ReactionRow: Hashable {
  var emoji: String
  var count: Int
  var mine: Bool
}

enum MediaRow: Hashable {
  case voice(VoiceRow)
  case photos([PhotoRow])
}

struct VoiceRow: Hashable {
  enum State: Hashable {
    case ready
    case waitingForKey
    case incomplete
    case tooLong
    case tooBig
  }
  var duration: Int?
  var waveform: [Int]
  var bytes: UInt64
  var state: State
}

struct PhotoRow: Hashable {
  var index = 0
  var name: String
  var size: Int64?
  var width: Int?
  var height: Int?
  var preview: Data?
  var fetchable: Bool
}

// the six characters are the link's SPAKE2 secret: only ever on screen, never logged, never kept
struct LinkCode: Hashable {
  var nameplate: String
  var secret: String
  var display: String { "\(nameplate) · \(secret)" }
  // VoiceOver reads it one character at a time: "4 8 2 1, Q K 7 M 3 X"
  var spoken: String { Self.spell(nameplate) + ", " + Self.spell(secret) }
  static func spell(_ s: String) -> String { s.map(String.init).joined(separator: " ") }
}

enum LinkStep: Hashable {
  case code
  case checking
  case matched
}

enum LinkState: Hashable {
  case idle
  case requesting
  case waiting(code: LinkCode, expires: Date, step: LinkStep = .code)
  case wrongCode(code: LinkCode, expires: Date)
  case confirm(watch: String, on: String, expires: Date)
  case expired
  case accepted(roomsSoFar: Int, total: Int?)
  case adding(rooms: Int)
  case done(label: String)
  case failed(reason: String)
  case noGateway
}

enum Connection: Hashable {
  case ok
  case noNetwork
  case gatewayUnreachable
  case noGateway
}

enum RoomsState: Hashable {
  case loading
  case empty
  case rooms([RoomRow])
}

struct ContactRow: Identifiable, Hashable {
  var id: String
  var name: String
  var look: Int
  var status: String? = nil
  var room: String? = nil
}

enum ContactsState: Hashable {
  case loading
  // reached: false when nobody had the account's writers, one wasn't read to its end, or the worklet didn't answer
  case people([ContactRow], requests: Int, reached: Bool)
}

enum When {
  private static let minute: TimeInterval = 60

  private static func daysAgo(_ at: Date, now: Date, calendar: Calendar) -> Int {
    let a = calendar.startOfDay(for: at)
    let b = calendar.startOfDay(for: now)
    return calendar.dateComponents([.day], from: a, to: b).day ?? 0
  }

  static func time(_ at: Date, locale: Locale = .current) -> String {
    let f = DateFormatter()
    f.locale = locale
    f.setLocalizedDateFormatFromTemplate("jmm")
    return f.string(from: at)
  }

  static func short(_ at: Date, now: Date = Date(), locale: Locale = .current, calendar: Calendar = .current) -> String {
    if abs(now.timeIntervalSince(at)) < minute { return String(localized: "now") }
    let ago = daysAgo(at, now: now, calendar: calendar)
    if ago <= 0 { return time(at, locale: locale) }
    if ago == 1 { return String(localized: "Yesterday") }
    let f = DateFormatter()
    f.locale = locale
    if ago < 7 {
      f.setLocalizedDateFormatFromTemplate("EEE")
      return f.string(from: at).capitalized(with: locale)
    }
    if calendar.component(.year, from: at) == calendar.component(.year, from: now) {
      f.setLocalizedDateFormatFromTemplate("MMMd")
      return f.string(from: at)
    }
    f.setLocalizedDateFormatFromTemplate("yyMd")
    return f.string(from: at)
  }

  static func day(_ at: Date, now: Date = Date(), locale: Locale = .current, calendar: Calendar = .current) -> String {
    let ago = daysAgo(at, now: now, calendar: calendar)
    if ago <= 0 { return String(localized: "Today") }
    if ago == 1 { return String(localized: "Yesterday") }
    let f = DateFormatter()
    f.locale = locale
    f.setLocalizedDateFormatFromTemplate(ago < 7 ? "EEEE" : "MMMMdyyyy")
    let day = f.string(from: at)
    return ago < 7 ? day.capitalized(with: locale) : day
  }

  static func sameDay(_ a: Date, _ b: Date, calendar: Calendar = .current) -> Bool {
    calendar.isDate(a, inSameDayAs: b)
  }

  static func clock(ms: Int) -> String {
    let s = max(0, ms) / 1000
    return String(format: "%d:%02d", s / 60, s % 60)
  }

  static func size(_ bytes: Int64) -> String {
    ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
  }

  static func left(until: Date, now: Date = Date()) -> String {
    let s = max(0, Int(until.timeIntervalSince(now).rounded(.down)))
    return String(format: "%d:%02d", s / 60, s % 60)
  }
}

enum MessageText {
  enum Run: Hashable {
    case text(String)
    case code(String)
    case block(String, language: String?)
  }

  static func runs(_ s: String) -> [Run] {
    var out: [Run] = []
    var text = ""
    let chars = Array(s)
    var i = 0
    func flush() {
      if !text.isEmpty { out.append(.text(text)); text = "" }
    }
    while i < chars.count {
      if i + 2 < chars.count, chars[i] == "`", chars[i + 1] == "`", chars[i + 2] == "`" {
        flush()
        var j = i + 3
        var lang = ""
        while j < chars.count, chars[j] != "\n", chars[j] != "`" { lang.append(chars[j]); j += 1 }
        if j < chars.count, chars[j] == "\n" { j += 1 }
        var body = ""
        var closed = false
        while j < chars.count {
          if j + 2 < chars.count, chars[j] == "`", chars[j + 1] == "`", chars[j + 2] == "`" {
            closed = true
            j += 3
            break
          }
          body.append(chars[j])
          j += 1
        }
        if body.hasSuffix("\n") { body.removeLast() }
        let trimmed = lang.trimmingCharacters(in: .whitespaces)
        out.append(.block(body, language: trimmed.isEmpty ? nil : trimmed))
        i = closed ? j : chars.count
        continue
      }
      if chars[i] == "`" {
        var j = i + 1
        var body = ""
        var closed = false
        while j < chars.count, chars[j] != "\n" {
          if chars[j] == "`" { closed = true; break }
          body.append(chars[j])
          j += 1
        }
        if closed, !body.isEmpty {
          flush()
          out.append(.code(body))
          i = j + 1
          continue
        }
      }
      text.append(chars[i])
      i += 1
    }
    flush()
    return out
  }
}
