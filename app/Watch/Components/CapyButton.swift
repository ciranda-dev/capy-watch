import SwiftUI

// The desktop's buttons (css/buttons.css): one family, the secondary by default and the
// variants --primary (one per screen, the flat accent), --quiet (the ways out: Cancel, Back, Not
// now), --danger (destroys or removes: a tonal red, never solid) and --join (solid green, a call's
// only). Pressed is a fill, never a fade; off recolours, never fades; busy hides the label in
// place under a ring, so the box keeps its width. On a watch a button is 40 high (the desktop's
// md), 10 radius, 15/600, or small: 32, 8, 13/600; the label is one line and shrinks a little
// before it is cut
enum ButtonKind { case secondary, primary, quiet, danger, join }

struct CapyButton: View {
  let title: LocalizedStringKey
  var kind: ButtonKind = .secondary
  var icon: IconName? = nil
  var small = false
  var wide = true
  var disabled = false
  var busy = false
  let action: () -> Void

  @Environment(\.theme) private var theme

  init(
    _ title: LocalizedStringKey, kind: ButtonKind = .secondary, icon: IconName? = nil, small: Bool = false,
    wide: Bool = true, disabled: Bool = false, busy: Bool = false, action: @escaping () -> Void
  ) {
    self.title = title
    self.kind = kind
    self.icon = icon
    self.small = small
    self.wide = wide
    self.disabled = disabled
    self.busy = busy
    self.action = action
  }

  var body: some View {
    Button(action: action) {
      ZStack {
        HStack(spacing: small ? 6 : 8) {
          if let icon { CapyIcon(icon, size: small ? 14 : 16) }
          Text(title)
            .font(small ? Type.buttonSm : Type.button)
            .lineLimit(1)
            .minimumScaleFactor(0.8)
        }
        .opacity(busy ? 0 : 1)
        if busy { ProgressView().controlSize(.small) }
      }
      .padding(.horizontal, small ? 10 : 14)
      .frame(maxWidth: wide ? .infinity : nil, minHeight: small ? 32 : 40)
    }
    .buttonStyle(CapyButtonStyle(kind: kind, small: small, off: disabled || busy))
    .disabled(disabled || busy)
    .accessibilityAddTraits(busy ? .updatesFrequently : [])
  }
}

struct CapyButtonStyle: ButtonStyle {
  let kind: ButtonKind
  var small = false
  var off = false
  @Environment(\.theme) private var theme

  func makeBody(configuration: Configuration) -> some View {
    let p = theme.palette
    let look = looks(p, pressed: configuration.isPressed)
    configuration.label
      .foregroundStyle(look.ink)
      .background(look.bg, in: RoundedRectangle(cornerRadius: small ? Theme.Radius.controlSm : Theme.Radius.control))
      .overlay(
        RoundedRectangle(cornerRadius: small ? Theme.Radius.controlSm : Theme.Radius.control)
          .strokeBorder(look.line, lineWidth: 1)
      )
      .contentShape(RoundedRectangle(cornerRadius: small ? Theme.Radius.controlSm : Theme.Radius.control))
  }

  private struct Look {
    var bg, line, ink: Color
  }

  private func looks(_ p: Palette, pressed: Bool) -> Look {
    switch kind {
    case .primary:
      if off { return Look(bg: p.btnPrimaryBgOff, line: p.btnPrimaryBgOff, ink: p.btnPrimaryInkOff) }
      let bg = pressed ? p.btnPrimaryBgActive : p.accent
      return Look(bg: bg, line: bg, ink: p.onAccent)
    case .quiet:
      if off { return Look(bg: .clear, line: .clear, ink: p.btnQuietInkOff) }
      return Look(bg: pressed ? p.btn2BgActive : .clear, line: .clear, ink: p.btnQuietInk)
    case .danger:
      if off { return Look(bg: p.btnDangerBgOff, line: p.btnDangerBgOff, ink: p.btnDangerInkOff) }
      return Look(bg: pressed ? p.btnDangerBgActive : p.btnDangerBg, line: p.btnDangerLine, ink: p.btnDangerInk)
    case .join:
      if off { return Look(bg: p.btn2BgOff, line: p.btn2LineOff, ink: p.btn2InkOff) }
      return Look(bg: pressed ? Tokens.hex("#45bf8a") : p.success, line: .clear, ink: p.onSuccess)
    case .secondary:
      if off { return Look(bg: p.btn2BgOff, line: p.btn2LineOff, ink: p.btn2InkOff) }
      return Look(bg: pressed ? p.btn2BgActive : p.btn2Bg, line: p.btn2Line, ink: p.text)
    }
  }
}

// A square icon button (.btn--icon): the header's Settings, the composer's Send
struct CapyIconButton: View {
  let icon: IconName
  let label: LocalizedStringKey
  var kind: ButtonKind = .secondary
  var size: CGFloat = 32
  var disabled = false
  var mirrored = false
  let action: () -> Void
  @Environment(\.theme) private var theme

  var body: some View {
    Button(action: action) {
      Group {
        if mirrored { CapyIcon(icon, size: size * 0.5).mirrored() } else { CapyIcon(icon, size: size * 0.5) }
      }
      .frame(width: size, height: size)
    }
    .buttonStyle(CapyButtonStyle(kind: kind, small: size <= 32, off: disabled))
    .disabled(disabled)
    .accessibilityLabel(Text(label))
  }
}
