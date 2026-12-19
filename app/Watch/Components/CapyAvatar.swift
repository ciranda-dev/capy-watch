import SwiftUI

// Avatars (ui/avatar.js): a circle in one of five looks (lilac, mint, honey, sky, rose) with the
// first letter of the name in Figtree 700 on the avatar's ink, or the profile photo the worker
// checked. A room's look comes from its invite, so it has the same colour on every device; the
// watch is given the look, never works it out. A muted room's avatar is dimmed as the sidebar
// dims it (.avatar--dark: the surface's grey, the letter in text-3)
struct CapyAvatar: View {
  var name: String
  var look: Int = 0
  var photo: Data? = nil
  var size: CGFloat = 34
  var dark = false
  var online: Bool? = nil // a dot: green while online (a room of two); nil for none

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
