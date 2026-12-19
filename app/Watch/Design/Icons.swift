import SwiftUI

// The desktop's icon set (renderer/js/ui/icons.js, from the design mockup): each is drawn on a
// 24 × 24 board with a 1.8 stroke, round caps and joins, in the current colour, and none is
// filled unless the desktop fills it. The path data is the desktop's, copied as it is. An icon
// is decorative: the control it sits in says what it does
enum IconName {
  case pin, bellOff, bell, chevronRight, chevronLeft, check, checks, alert, info, lock, x, send, reply
  case paperclip, mic, code, globe, settings, devices, smartphone, laptop, shield, clock, search
  case plus, more, trash, logout, camera, video, volume, play, message, users, link, document
  case download, repeat_, eye, watch, image, sticker, refresh, offline, pause, stop, playFilled
}

private enum Part {
  case path(String)
  case circle(CGFloat, CGFloat, CGFloat)
  case rect(CGFloat, CGFloat, CGFloat, CGFloat, CGFloat)
  case dot(CGFloat, CGFloat, CGFloat) // filled (the desktop's fill="currentColor" ones)
  case fill(String) // a filled path
  case block(CGFloat, CGFloat, CGFloat, CGFloat, CGFloat) // a filled rect
}

private let parts: [IconName: [Part]] = [
  .pin: [.path("M9 4h6M10 4v5l-3 4h10l-3-4V4M12 13v7")],
  .bellOff: [
    .path("M8.7 4.4A6 6 0 0 1 18 9.5c0 3 .7 5 1.5 6.5M6.3 6.3A6 6 0 0 0 6 9.5c0 4-2 6.5-2 6.5h12"),
    .path("M10 20a2 2 0 0 0 4 0M3 3l18 18"),
  ],
  .bell: [.path("M6 9.5a6 6 0 0 1 12 0c0 4 2 6.5 2 6.5H4s2-2.5 2-6.5"), .path("M10 20a2 2 0 0 0 4 0")],
  .chevronRight: [.path("M9 5l7 7-7 7")],
  .chevronLeft: [.path("M15 5l-7 7 7 7")],
  .check: [.path("M5 12.5l4.5 4.5L19 7.5")],
  .checks: [.path("M2 12.5l4.5 4.5L15 8.5M10.5 16l1 1L21 7.5")],
  .alert: [
    .path("M12 8v5M12 16.5h.01"),
    .path("M10.3 3.9L2.6 17.4A2 2 0 0 0 4.3 20.4h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"),
  ],
  .info: [.circle(12, 12, 9), .path("M12 11v5M12 7.5h.01")],
  .lock: [.rect(5, 11, 14, 9, 2.5), .path("M8 11V8a4 4 0 0 1 8 0v3")],
  .x: [.path("M6 6l12 12M18 6L6 18")],
  .send: [.path("M5 12h14M13 6l6 6-6 6")],
  .reply: [.path("M9 7l-5 5 5 5"), .path("M4 12h10a6 6 0 0 1 6 6v1")],
  .paperclip: [.path("M21 11l-8.5 8.5a5 5 0 0 1-7-7L14 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L15 7")],
  .mic: [.rect(9, 3, 6, 11, 3), .path("M5 11a7 7 0 0 0 14 0M12 18v3")],
  .code: [.path("M8 7.5L3.5 12 8 16.5M16 7.5l4.5 4.5-4.5 4.5M13.5 5l-3 14")],
  .globe: [.circle(12, 12, 9), .path("M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18")],
  .settings: [
    .circle(12, 12, 3),
    .path(
      "M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"
    ),
  ],
  .devices: [.rect(2, 5, 13, 10, 1.5), .rect(17, 8, 5, 11, 1.5), .path("M6 19h6")],
  .smartphone: [.rect(7, 3, 10, 18, 2.5), .path("M11 17.5h2")],
  .laptop: [.rect(4, 5, 16, 11, 2), .path("M2 19h20")],
  .shield: [.path("M12 3l7 3v5c0 5-3.5 8.5-7 10-3.5-1.5-7-5-7-10V6z")],
  .clock: [.circle(12, 12, 8.5), .path("M12 7.5V12l3 2")],
  .search: [.circle(11, 11, 7), .path("M20 20l-3.5-3.5")],
  .plus: [.path("M12 5v14M5 12h14")],
  .more: [.circle(5.5, 12, 1.2), .circle(12, 12, 1.2), .circle(18.5, 12, 1.2)],
  .trash: [.path("M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14")],
  .logout: [.path("M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9")],
  .camera: [
    .path("M3 9.5A2.5 2.5 0 0 1 5.5 7h2.3l1.5-2.5h5.4L16.2 7h2.3A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z"),
    .circle(12, 13, 3.5),
  ],
  .video: [.rect(2, 6, 14, 12, 2.5), .path("M16 10.5l6-3.5v10l-6-3.5")],
  .volume: [.path("M11 5L6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14")],
  .play: [.path("M7 4l13 8-13 8z")],
  .message: [.path("M5 18.5V6.5A2.5 2.5 0 0 1 7.5 4h9A2.5 2.5 0 0 1 19 6.5v7a2.5 2.5 0 0 1-2.5 2.5H9z")],
  .users: [.circle(9, 8, 3.5), .path("M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5a6.5 6.5 0 0 1 3.5 5.5")],
  .link: [
    .path("M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1"),
    .path("M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"),
  ],
  .document: [.path("M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"), .path("M14 3v5h5M9.5 13h6M9.5 17h4")],
  .download: [.path("M12 4v11M7 10l5 5 5-5M5 20h14")],
  .repeat_: [.path("M17 3l3 3-3 3"), .path("M4 11V9.5A3.5 3.5 0 0 1 7.5 6H20M7 21l-3-3 3-3"), .path("M20 13v1.5a3.5 3.5 0 0 1-3.5 3.5H4")],
  .eye: [.path("M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"), .circle(12, 12, 3)],
  // The watch's own, in the same hand as the desktop's devices (a case with its crown and band)
  .watch: [.rect(7, 7, 10, 10, 3), .path("M9 7l.6-3.5h4.8L15 7M9 17l.6 3.5h4.8L15 17M17 11h1.5")],
  // A photo (the desktop's attach menu has none of its own: a frame, a sun and a hill, in the same hand)
  .image: [.rect(3.5, 4.5, 17, 15, 2.5), .circle(9, 9.5, 1.5), .path("M20.5 15.5l-4.5-4.5-7 7")],
  // A capybara sticker's card: the mark's rounded face in one line
  .sticker: [.rect(4, 4, 16, 16, 7), .circle(6.5, 4.5, 1.6), .circle(17.5, 4.5, 1.6), .path("M9 14.5c1.5 1.5 4.5 1.5 6 0")],
  .refresh: [.path("M20 11.5A8 8 0 0 0 6.3 6.3L4 8.5M4 4v4.5h4.5"), .path("M4 12.5a8 8 0 0 0 13.7 5.2l2.3-2.2M20 20v-4.5h-4.5")],
  // The desktop's filled ones (icons.js play, pause, stop: fill="currentColor"), for the voice player
  .playFilled: [.fill("M7 4l13 8-13 8z")],
  .pause: [.block(6, 4.5, 4, 15, 1), .block(14, 4.5, 4, 15, 1)],
  .stop: [.block(6, 6, 12, 12, 2.5)],
  .offline: [.path("M2 8.5a16 16 0 0 1 20 0M5.5 12.2a11 11 0 0 1 13 0M9 15.8a6 6 0 0 1 6 0M12 19.5h.01M3 3l18 18")],
]

struct CapyIcon: View {
  let name: IconName
  var size: CGFloat = 18
  var weight: CGFloat = 1.8

  init(_ name: IconName, size: CGFloat = 18, weight: CGFloat = 1.8) {
    self.name = name
    self.size = size
    self.weight = weight
  }

  var body: some View {
    Canvas { context, box in
      let k = box.width / 24
      context.scaleBy(x: k, y: k)
      let style = StrokeStyle(lineWidth: weight, lineCap: .round, lineJoin: .round)
      for part in parts[name] ?? [] {
        switch part {
        case .path(let d): context.stroke(SVGPath.path(d), with: .foreground, style: style)
        case .circle(let cx, let cy, let r): context.stroke(SVGPath.circle(cx, cy, r), with: .foreground, style: style)
        case .rect(let x, let y, let w, let h, let rx): context.stroke(SVGPath.rect(x, y, w, h, rx: rx), with: .foreground, style: style)
        case .dot(let cx, let cy, let r): context.fill(SVGPath.circle(cx, cy, r), with: .foreground)
        case .fill(let d): context.fill(SVGPath.path(d), with: .foreground)
        case .block(let x, let y, let w, let h, let rx): context.fill(SVGPath.rect(x, y, w, h, rx: rx), with: .foreground)
        }
      }
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }
}

// The icons that point somewhere turn in an Arabic window (css/rtl.css); the watch's layout
// direction mirrors them the same way
struct Mirrored: ViewModifier {
  @Environment(\.layoutDirection) private var direction
  func body(content: Content) -> some View {
    content.scaleEffect(x: direction == .rightToLeft ? -1 : 1, y: 1)
  }
}

extension View {
  func mirrored() -> some View { modifier(Mirrored()) }
}
