import SwiftUI

// Chips (buttons.css: --chip-bg, --chip-line, --chip-ink): a small pill of words. The accent one
// is a count (the standard's .chip--accent: the room list's unread badge, Tasks' count); the
// code one is a piece of code in the mono font on the code surface (code.css), as a quote or the
// room list draws it, without backticks
enum ChipKind { case plain, accent, code, success, warning, danger }

struct CapyChip: View {
  let text: String
  var kind: ChipKind = .plain
  var icon: IconName? = nil
  @Environment(\.theme) private var theme

  var body: some View {
    let p = theme.palette
    HStack(spacing: 4) {
      if let icon { CapyIcon(icon, size: 12) }
      Text(verbatim: text)
        .font(kind == .code ? Type.monoSmall : Type.pill)
        .lineLimit(1)
    }
    .padding(.horizontal, kind == .accent ? 6 : 8)
    .frame(minWidth: kind == .accent ? 20 : nil, minHeight: 20)
    .foregroundStyle(ink(p))
    .background(bg(p), in: Capsule())
    .overlay(Capsule().strokeBorder(line(p), lineWidth: 1))
  }

  private func bg(_ p: Palette) -> Color {
    switch kind {
    case .plain: return p.chipBg
    case .accent: return p.accent
    case .code: return p.codeBg
    case .success: return p.successSoft
    case .warning: return p.warningSoft
    case .danger: return p.dangerSoft
    }
  }
  private func line(_ p: Palette) -> Color {
    switch kind {
    case .plain: return p.chipLine
    case .accent: return .clear
    case .code: return p.codeLine
    case .success: return p.successBorder
    case .warning: return p.warning.opacity(0.4)
    case .danger: return p.dangerBorder
    }
  }
  private func ink(_ p: Palette) -> Color {
    switch kind {
    case .plain: return p.chipInk
    case .accent: return p.onAccent
    case .code: return p.text2
    case .success: return p.success
    case .warning: return p.warning
    case .danger: return p.danger
    }
  }
}

// The unread count of a room row (chat.css .badge: 20 high, 12/700, the accent; a muted room's
// in the border's grey with text-2)
struct CapyBadge: View {
  let count: Int
  var muted = false
  @Environment(\.theme) private var theme

  var body: some View {
    let p = theme.palette
    Text(count, format: .number)
      .font(Type.badge)
      .foregroundStyle(muted ? p.text2 : p.onAccent)
      .padding(.horizontal, 5)
      .frame(minWidth: 18, minHeight: 18)
      .background(muted ? p.borderMuted : p.accent, in: Capsule())
      .accessibilityLabel(Text("\(count) unread"))
  }
}

// A day's pill between messages (chat.css .day): 12/600 in text-4 on the surface
struct DayPill: View {
  let text: String
  @Environment(\.theme) private var theme

  var body: some View {
    Text(verbatim: text)
      .font(Type.pill)
      .foregroundStyle(theme.palette.text4)
      .padding(.horizontal, 10)
      .padding(.vertical, 3)
      .background(theme.palette.surface, in: Capsule())
      .overlay(Capsule().strokeBorder(theme.palette.border, lineWidth: 1))
  }
}

// The NEW MESSAGES line (chat.css .new-divider): the words in the accent, 12/700, spaced, a
// hairline of the strong accent either side
struct NewMessagesLine: View {
  @Environment(\.theme) private var theme

  var body: some View {
    HStack(spacing: 8) {
      Rectangle().fill(theme.palette.accentStrong).frame(height: 1)
      Text("NEW MESSAGES")
        .font(CapyFont.sans(11, .bold, style: .caption2))
        .kerning(0.6)
        .foregroundStyle(theme.palette.accent)
        .lineLimit(1)
        .fixedSize()
      Rectangle().fill(theme.palette.accentStrong).frame(height: 1)
    }
    .padding(.vertical, 4)
  }
}

// A history line (chat.css .joined-divider): the words centred in the
// faintest text, 12/600, a hairline of the strong border either side; what Capy's other devices show
// between messages and nothing more. The words are Capy's own, in the app's language
struct HistoryLine: View {
  let line: LineRow
  let at: Date
  @Environment(\.theme) private var theme
  @Environment(\.locale) private var locale

  var body: some View {
    HStack(spacing: 8) {
      Rectangle().fill(theme.palette.borderStrong).frame(minWidth: 8, maxWidth: .infinity, maxHeight: 1)
      words
        .font(CapyFont.sans(12, .semibold, style: .caption1))
        .foregroundStyle(theme.palette.text4)
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
        .layoutPriority(1)
      Rectangle().fill(theme.palette.borderStrong).frame(minWidth: 8, maxWidth: .infinity, maxHeight: 1)
    }
    .padding(.top, 8)
    .padding(.bottom, 4)
    .accessibilityElement(children: .combine)
  }

  private var words: Text {
    let time = When.time(at, locale: locale)
    switch line {
    case .joined:
      let day = When.day(at, locale: locale)
      return Text("You joined · \(day), \(time)")
    case .left(let name): return Text("\(who(name)) left · \(time)")
    case .renamed(let name, let room): return Text("\(who(name)) renamed the room to \(room) · \(time)")
    case .pictured(let name): return Text("\(who(name)) changed the room’s picture · \(time)")
    case .unpictured(let name): return Text("\(who(name)) removed the room’s picture · \(time)")
    case .askOn(let name): return Text("\(who(name)) turned on Ask to join for calls · \(time)")
    case .askOff(let name): return Text("\(who(name)) turned off Ask to join for calls · \(time)")
    case .start(let room): return Text("This is the start of \(room).")
    }
  }

  /// The person's name in the room, else "Someone" in the app's language.
  private func who(_ name: String?) -> Text {
    if let name, !name.isEmpty { return Text(verbatim: name) }
    return Text("Someone")
  }
}

// "Updating…": older pages of the history on their way. A quiet line, never in front of what can
// be read
struct UpdatingNote: View {
  @Environment(\.theme) private var theme

  var body: some View {
    Text("Updating…")
      .font(Type.meta)
      .foregroundStyle(theme.palette.text4)
      .frame(maxWidth: .infinity)
      .accessibilityAddTraits(.updatesFrequently)
  }
}

// A message's reactions (chat.css .reactions): each emoji with its count, yours in the accent
struct ReactionsRow: View {
  let reactions: [ReactionRow]
  let mine: Bool
  @Environment(\.theme) private var theme

  var body: some View {
    HStack(spacing: 4) {
      if mine { Spacer(minLength: 0) }
      ForEach(reactions, id: \.emoji) { r in
        HStack(spacing: 2) {
          Text(verbatim: r.emoji).font(Type.meta)
          Text(verbatim: "\(r.count)").font(Type.metaStrong).foregroundStyle(r.mine ? theme.palette.accent : theme.palette.text3)
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(r.mine ? theme.palette.accentSoft : theme.palette.surface, in: Capsule())
        .overlay(Capsule().strokeBorder(r.mine ? theme.palette.accentBorder : theme.palette.border, lineWidth: 1))
      }
      if !mine { Spacer(minLength: 0) }
    }
    .padding(.horizontal, 4)
  }
}
