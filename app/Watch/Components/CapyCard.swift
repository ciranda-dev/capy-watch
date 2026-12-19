import SwiftUI

// A card: the sidebar's quiet cards (the words reminder, "Add this device?", the reach note) and
// a dialog's body: the surface with a hairline, 12 radius. A toned one says its state in the
// state's soft fill and border (success, warning, danger), as the desktop's status rows do
enum CardTone { case plain, raised, accent, success, warning, danger }

struct CapyCard<Content: View>: View {
  var tone: CardTone = .plain
  var padding: CGFloat = 10
  @ViewBuilder let content: () -> Content
  @Environment(\.theme) private var theme

  var body: some View {
    let p = theme.palette
    content()
      .padding(padding)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(bg(p), in: RoundedRectangle(cornerRadius: Theme.Radius.md))
      .overlay(RoundedRectangle(cornerRadius: Theme.Radius.md).strokeBorder(line(p), lineWidth: 1))
  }

  private func bg(_ p: Palette) -> Color {
    switch tone {
    case .plain: return p.surface
    case .raised: return p.surfaceRaised
    case .accent: return p.accentSoft
    case .success: return p.successSoft
    case .warning: return p.warningSoft
    case .danger: return p.dangerSoft
    }
  }
  private func line(_ p: Palette) -> Color {
    switch tone {
    case .plain: return p.border
    case .raised: return p.borderStrong
    case .accent: return p.accentBorder
    case .success: return p.successBorder
    case .warning: return p.warning.opacity(0.35)
    case .danger: return p.dangerBorder
    }
  }
}

// A row of a settings list or a menu (buttons.css menu rows): an icon, a label, a value or a
// chevron at the end, pressed as a fill. Capy's own rows instead of the system's list cells so
// the watch reads as Capy and not as a settings app
struct CapyRow<Trailing: View>: View {
  var icon: IconName? = nil
  let title: LocalizedStringKey
  var subtitle: LocalizedStringKey? = nil
  var danger = false
  var action: (() -> Void)? = nil
  @ViewBuilder var trailing: () -> Trailing
  @Environment(\.theme) private var theme

  init(
    icon: IconName? = nil, _ title: LocalizedStringKey, subtitle: LocalizedStringKey? = nil, danger: Bool = false,
    action: (() -> Void)? = nil, @ViewBuilder trailing: @escaping () -> Trailing = { EmptyView() }
  ) {
    self.icon = icon
    self.title = title
    self.subtitle = subtitle
    self.danger = danger
    self.action = action
    self.trailing = trailing
  }

  var body: some View {
    let p = theme.palette
    let row = HStack(spacing: 8) {
      if let icon {
        CapyIcon(icon, size: 16).foregroundStyle(danger ? p.btnDangerInk : p.text3)
      }
      VStack(alignment: .leading, spacing: 1) {
        Text(title).font(Type.bodyStrong).foregroundStyle(danger ? p.btnDangerInk : p.text).lineLimit(2)
        if let subtitle {
          Text(subtitle).font(Type.meta).foregroundStyle(p.text4).lineLimit(2)
        }
      }
      Spacer(minLength: 4)
      trailing()
      if action != nil, Trailing.self == EmptyView.self {
        CapyIcon(.chevronRight, size: 14).foregroundStyle(p.text4).mirrored()
      }
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 8)
    .frame(maxWidth: .infinity, alignment: .leading)
    if let action {
      Button(action: action) { row }
        .buttonStyle(RowStyle(danger: danger))
    } else {
      row
        .background(p.surface, in: RoundedRectangle(cornerRadius: Theme.Radius.md))
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.md).strokeBorder(p.border, lineWidth: 1))
    }
  }
}

// A row while a finger is on it: a fill, never a fade (the phone's M6·b2)
struct RowStyle: ButtonStyle {
  var danger = false
  @Environment(\.theme) private var theme
  func makeBody(configuration: Configuration) -> some View {
    let p = theme.palette
    configuration.label
      .background(
        configuration.isPressed ? (danger ? p.btnDangerBgActive : p.btn2BgActive) : (danger ? p.btnDangerBg : p.surface),
        in: RoundedRectangle(cornerRadius: Theme.Radius.md)
      )
      .overlay(
        RoundedRectangle(cornerRadius: Theme.Radius.md).strokeBorder(danger ? p.btnDangerLine : p.border, lineWidth: 1)
      )
      .contentShape(RoundedRectangle(cornerRadius: Theme.Radius.md))
  }
}

// A section's heading in Settings (settings.css: 11/600 in text-4, spaced, over its rows)
struct SectionHead: View {
  let text: LocalizedStringKey
  @Environment(\.theme) private var theme
  var body: some View {
    Text(text)
      .font(Type.metaStrong)
      .kerning(0.4)
      .textCase(.uppercase)
      .foregroundStyle(theme.palette.text4)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 4)
      .padding(.top, 6)
  }
}
