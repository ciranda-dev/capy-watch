import SwiftUI

struct CapyAvatar: View {
  var name: String
  var look: Int = 0
  var photo: Data? = nil
  var size: CGFloat = 34
  var dark = false
  var online: Bool? = nil

  @Environment(\.theme) private var theme

  static func initial(_ name: String) -> String {
    let first = name.trimmingCharacters(in: .whitespaces).first.map(String.init) ?? "?"
    return first.uppercased()
  }

  var body: some View {
    let p = theme.palette
    let fill = dark ? p.surface2 : p.looks[((look % 5) + 5) % 5]
    ZStack(alignment: .bottomTrailing) {
      ZStack {
        Circle().fill(fill)
        if let photo, let image = UIImage(data: photo) {
          Image(uiImage: image)
            .resizable()
            .scaledToFill()
            .frame(width: size, height: size)
            .clipShape(Circle())
            .opacity(dark ? 0.55 : 1)
        } else {
          Text(Self.initial(name))
            .font(CapyFont.sans(size * 0.41, .bold))
            .foregroundStyle(dark ? p.text3 : p.avatarInk)
        }
      }
      .frame(width: size, height: size)
      if let online {
        let dot = max(9, size * 0.27)
        Circle()
          .fill(online ? p.success : p.text4)
          .frame(width: dot, height: dot)
          .overlay(Circle().strokeBorder(p.bg, lineWidth: 2))
          .offset(x: 1, y: 1)
      }
    }
    .accessibilityHidden(true)
  }
}
