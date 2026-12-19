import SwiftUI

// The language flags of Settings → Appearance (renderer/js/views/settings/flags.js):
// Capy's own art, drawn here shape by shape from the desktop's SVG on its 48 × 48 board and
// clipped to a circle. Never a flag emoji and never an image from the web. Arabic has no
// country's flag (Modern Standard belongs to none): it is the Arab League's, and it says what it
// stands for, in English as the desktop does
struct Flag: View {
  let language: Language
  var size: CGFloat = 22

  var body: some View {
    Canvas { context, box in
      let k = box.width / 48
      context.scaleBy(x: k, y: k)
      switch language {
      case .en: us(&context)
      case .ptBR: brazil(&context)
      case .es: spain(&context)
      case .ar: arabLeague(&context)
      }
    }
    .frame(width: size, height: size)
    .clipShape(Circle())
    .accessibilityHidden(language != .ar)
    .accessibilityLabel(language == .ar ? Text(verbatim: "Arabic (Modern Standard)") : Text(verbatim: ""))
  }

  // The United States: stripes 5.4 high, a blue canton with stars
  private func us(_ c: inout GraphicsContext) {
    c.fill(SVGPath.rect(0, 0, 48, 48), with: .color(.white))
    let red = Tokens.hex("#b22234")
    for y in [0, 10.8, 21.6, 32.4, 43.2] as [CGFloat] {
      c.fill(SVGPath.rect(0, y, 48, 5.4), with: .color(red))
    }
    c.fill(SVGPath.rect(0, 0, 24, 26.8), with: .color(Tokens.hex("#3c3b6e")))
    let stars: [(CGFloat, CGFloat)] = [
      (12, 5), (19.1, 5), (8.6, 10), (15.5, 10), (5, 14.8), (12, 14.8), (19.1, 14.8), (8.6, 19.8), (15.5, 19.8),
    ]
    for (x, y) in stars { c.fill(SVGPath.circle(x, y, 1.45), with: .color(.white)) }
  }

  // Brazil: a yellow diamond and a blue disc with its band, on green
  private func brazil(_ c: inout GraphicsContext) {
    c.fill(SVGPath.rect(0, 0, 48, 48), with: .color(Tokens.hex("#439e49")))
    let yellow = Tokens.hex("#fcdd48")
    let diamond = SVGPath.path("M4.3 24 24 7.3 43.7 24 24 40.7Z")
    c.fill(diamond, with: .color(yellow))
    c.stroke(diamond, with: .color(yellow), style: StrokeStyle(lineWidth: 1, lineJoin: .round))
    c.fill(SVGPath.circle(24, 24.2, 9.5), with: .color(Tokens.hex("#12307a")))
    c.stroke(
      SVGPath.path("M14.8 21.6Q24.5 17.4 33.6 24.6"), with: .color(.white),
      style: StrokeStyle(lineWidth: 1.5, lineCap: .round))
  }

  // Spain: red, yellow, red in a 1 : 2 : 1 ratio, with a small shield mark
  private func spain(_ c: inout GraphicsContext) {
    c.fill(SVGPath.rect(0, 0, 48, 48), with: .color(Tokens.hex("#a32a25")))
    c.fill(SVGPath.rect(0, 12, 48, 24), with: .color(Tokens.hex("#e8bc3c")))
    c.fill(SVGPath.rect(11, 18.4, 6.8, 11.8, rx: 2), with: .color(Tokens.hex("#b5432a")))
  }

  // The Arab League's flag: the green field and the white seal (22 links, two olive branches, a
  // crescent and a line of script; the name itself isn't drawn)
  private func arabLeague(_ c: inout GraphicsContext) {
    c.fill(SVGPath.rect(0, 0, 48, 48), with: .color(Tokens.hex("#1f7a4d")))
    c.stroke(
      SVGPath.circle(24, 24, 14.6), with: .color(.white), style: StrokeStyle(lineWidth: 2, dash: [2.5, 1.6]))
    let thin = StrokeStyle(lineWidth: 1.1, lineCap: .round)
    c.stroke(SVGPath.path("M23.2 34.8A10.8 10.8 0 0 1 14.6 20.8"), with: .color(.white), style: thin)
    c.stroke(SVGPath.path("M24.8 34.8A10.8 10.8 0 0 0 33.4 20.8"), with: .color(.white), style: thin)
    let leaves: [(CGFloat, CGFloat, Double)] = [
      (19.6, 34.9, -123), (15.2, 31.9, -97), (12.7, 27.3, -71), (12.4, 22.0, -45), (14.5, 17.1, -19),
      (28.4, 34.9, -57), (32.8, 31.9, -83), (35.3, 27.3, -109), (35.6, 22.0, -135), (33.5, 17.1, -161),
    ]
    for (x, y, deg) in leaves {
      var leaf = c
      leaf.translateBy(x: x, y: y)
      leaf.rotate(by: .degrees(deg))
      leaf.fill(SVGPath.ellipse(0, 0, 2, 0.9), with: .color(.white))
    }
    c.fill(SVGPath.path("M16 22.4A8.6 8.6 0 0 0 32 22.4A10.6 10.6 0 0 1 16 22.4Z"), with: .color(.white))
    c.stroke(
      SVGPath.path("M18.6 22.2Q21.4 18.8 23.8 21.6T29.4 19.4M26.2 14.8V20M20.6 17.6V20.4"), with: .color(.white),
      style: StrokeStyle(lineWidth: 1.5, lineCap: .round))
  }
}
