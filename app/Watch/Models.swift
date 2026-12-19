import Foundation

// Plain values the screens draw. Nothing here knows the worklet: Client.swift fills these in. No
// sample data lives in this file: the previews and the DEBUG gallery (Preview/Samples.swift) make
// their own

// Capy's four languages, as the desktop's i18n.js lists them (Arabic is right to left)
enum Language: String, CaseIterable, Identifiable {
  case en, ptBR = "pt-BR", es, ar
  var id: String { rawValue }
  var isRTL: Bool { self == .ar }
  // Each language in its own words, never translated (the way back is readable in any language)
  var nativeName: String {
    switch self {
    case .en: return "English"
    case .ptBR: return "Português"
    case .es: return "Español"
    case .ar: return "العربية"
    }
  }
}

// A person as a room names them: their nickname and the #tag from their key (the first four z32
// characters, as the desktop's avatar.js whoIs cuts it), their look (0-4) and a profile photo
// the worker checked, if any
struct Person: Hashable {
  var name: String
  var tag: String // "#i1hp"
  var look: Int
  var photo: Data? = nil
}

// What the room list shows of the last message, as the desktop's sidebar shows it: the words,
// or what kind of thing it was when it isn't words
enum Preview: Hashable {
  case none
  case text(String)
  case code(String) // a chip without backticks (a block: its first line)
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
  var photo: Data? = nil
  var preview: Preview = .none
  var previewBy: String? = nil // who wrote it ("Ana:"), nil for you or nobody
  var at: Date? = nil
  var unread: Int = 0
  var pinned = false
  var muted = false
  var hasOlder = false // older messages are in the room's history on this watch, not loaded yet
}

// What a message holds. The watch shows text (and code in it); a photo, file, voice or video
// message is a small card that says it opens on another device
enum Body: Hashable {
  case text(String)
  case photo(count: Int)
  case video
  case file(name: String, size: String)
  case voice(length: String)
  case videoMessage(length: String)
  case sticker(name: String)
  case deleted
  case locked // its key hasn't come yet
}

enum SendState: Hashable {
  case sent
  case sending
  case waiting // written on the watch, no blind peer has it yet: it goes the next time Capy runs
  case failed
}

struct MessageRow: Identifiable, Hashable {
  var id: String
  var author: Person
  var mine: Bool
  var at: Date
  var body: Body
  var seen = false // only on your own: someone read it
  var send: SendState = .sent
  var pinned = false
  var media: MediaRow? = nil // a voice message or photos the watch can open on a tap
  var line: LineRow? = nil // a history line, drawn centred instead of a bubble
  var reactions: [ReactionRow] = []
}

// What Capy's other devices show between messages (messages.js), and
// nothing more: a name is the person's in the room, nil for none ("Someone")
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

// A voice message's or photos' media, as the light client read it (no key, nothing fetched): what
// the bubble draws before anything is downloaded
enum MediaRow: Hashable {
  case voice(VoiceRow)
  case photos([PhotoRow])
}

struct VoiceRow: Hashable {
  enum State: Hashable {
    case ready
    case waitingForKey // its secret hasn't reached the watch
    case incomplete // its end hasn't come
    case tooLong // every device refuses it: past 5 minutes
    case tooBig // or heavier than its length allows
  }
  var duration: Int? // ms
  var waveform: [Int] // 0–100, up to 64 bars
  var bytes: UInt64 // what a download brings
  var state: State
}

struct PhotoRow: Hashable {
  var index = 0 // its place in the message's files, what the worklet fetches it by
  var name: String
  var size: Int64?
  var width: Int?
  var height: Int?
  var preview: Data? // the picture's 256 px preview, from the message's box
  var fetchable: Bool // a tap can bring the full picture (an image of at most 10 MB)
}

// The link's code: four digits that name the link's mailbox and six characters the watch made
// (lib/link.js). Shown as "4821 · QK7M3X". The secret is only ever on screen: never logged,
// never kept
struct LinkCode: Hashable {
  var nameplate: String
  var secret: String
  var display: String { "\(nameplate) · \(secret)" }
  // VoiceOver reads it one character at a time: "4 8 2 1, Q K 7 M 3 X"
  var spoken: String { Self.spell(nameplate) + ", " + Self.spell(secret) }
  static func spell(_ s: String) -> String { s.map(String.init).joined(separator: " ") }
}

// Where the code stands while it is up (lib/link.js's steps)
enum LinkStep: Hashable {
  case code // shown, nobody typed it yet
  case checking // another device claimed it: SPAKE2 runs
  case matched // the code matched: the two devices connect
}

// The link's states as the screen shows them
enum LinkState: Hashable {
  case idle // "Link to my account" not pressed yet
  case requesting // the worklet makes a code
  case waiting(code: LinkCode, expires: Date, step: LinkStep = .code)
  case wrongCode(code: LinkCode, expires: Date) // someone tried a wrong code: a new one
  case confirm(watch: String, on: String, expires: Date) // "Accept Watch · 7dqjpz on Mac · i1hp55"
  case expired
  case accepted(roomsSoFar: Int, total: Int?) // the account is on its way, rooms counted as they come
  case adding(rooms: Int) // the watch's writers sent: its devices add it to the rooms
  case done(label: String) // "Watch · 7dqjpz"
  case failed(reason: String) // one plain sentence
  case noGateway // this build names no relay (CAPY_RELAY_URL is empty)
}

// What the watch can reach, for the states screen and the rooms list's note
enum Connection: Hashable {
  case ok
  case noNetwork // "Capy can't reach the network"
  case gatewayUnreachable // the network answers, the team's gateway doesn't
  case noGateway // this build names no relay: nothing is reached
}

enum RoomsState: Hashable {
  case loading
  case empty
  case rooms([RoomRow])
}

// MARK: formatting

// Times and days in the app's language with the watch's clock, the desktop's views/chat/format.js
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

  // For the room list, as chat apps do: now (under a minute), 23:14 today, Yesterday, Fri in the
  // last week, Oct 3 this year, 10/3/25 before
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

  // For the day dividers in a room: Today, Yesterday, Friday, October 3, 2025
  static func day(_ at: Date, now: Date = Date(), locale: Locale = .current, calendar: Calendar = .current) -> String {
    let ago = daysAgo(at, now: now, calendar: calendar)
    if ago <= 0 { return String(localized: "Today") }
    if ago == 1 { return String(localized: "Yesterday") }
    let f = DateFormatter()
    f.locale = locale
    f.setLocalizedDateFormatFromTemplate(ago < 7 ? "EEEE" : "MMMMdyyyy")
    return f.string(from: at).capitalized(with: locale)
  }

  static func sameDay(_ a: Date, _ b: Date, calendar: Calendar = .current) -> Bool {
    calendar.isDate(a, inSameDayAs: b)
  }

  // A voice message's length as the desktop's clock says it: 0:07, 1:00, 12:30
  static func clock(ms: Int) -> String {
    let s = max(0, ms) / 1000
    return String(format: "%d:%02d", s / 60, s % 60)
  }

  // A download's size: 376 KB, 2.4 MB
  static func size(_ bytes: Int64) -> String {
    ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
  }

  // "9:41 left" for the link's ten minutes, by the minute and under one by the second
  static func left(until: Date, now: Date = Date()) -> String {
    let s = max(0, Int(until.timeIntervalSince(now).rounded(.down)))
    return String(format: "%d:%02d", s / 60, s % 60)
  }
}

// Code in a message, as the desktop's renderer/js/code.js reads it: inline between
// backticks and blocks between triple ones (a fence left open runs to the end). The watch draws
// the same runs; the message stays its plain text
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
