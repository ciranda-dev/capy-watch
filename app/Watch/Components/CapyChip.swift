import SwiftUI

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

  private func who(_ name: String?) -> Text {
    if let name, !name.isEmpty { return Text(verbatim: name) }
    return Text("Someone")
  }
}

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

struct ReactionsRow: View {
  let reactions: [ReactionRow]
  let mine: Bool
  var onTap: ((ReactionRow) -> Void)? = nil
  @Environment(\.theme) private var theme

  var body: some View {
    HStack(spacing: 4) {
      if mine { Spacer(minLength: 0) }
      ForEach(reactions, id: \.emoji) { r in
        Button { onTap?(r) } label: { chip(r) }
          .buttonStyle(.plain)
          .disabled(onTap == nil)
          .accessibilityLabel(Text(verbatim: r.emoji))
          .accessibilityValue(Text(verbatim: "\(r.count)"))
          .accessibilityAddTraits(r.mine ? .isSelected : [])
      }
      if !mine { Spacer(minLength: 0) }
    }
    .padding(.horizontal, 4)
  }

  private func chip(_ r: ReactionRow) -> some View {
    HStack(spacing: 2) {
      Text(verbatim: r.emoji).font(Type.meta)
      Text(verbatim: "\(r.count)").font(Type.metaStrong).foregroundStyle(r.mine ? theme.palette.accent : theme.palette.text3)
    }
    .padding(.horizontal, 6)
    .padding(.vertical, 2)
    .background(r.mine ? theme.palette.accentSoft : theme.palette.surface, in: Capsule())
    .overlay(Capsule().strokeBorder(r.mine ? theme.palette.accentBorder : theme.palette.border, lineWidth: 1))
  }
}
