import SwiftUI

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
      case .zhHans: china(&context)
      case .fr: columns(&context, "#0055a4", "#ffffff", "#ef4135")
      case .it: columns(&context, "#009246", "#ffffff", "#ce2b37")
      case .de: rows(&context, "#000000", "#dd0000", "#ffce00")
      case .nl: rows(&context, "#ae1c28", "#ffffff", "#21468b")
      case .pl: rows(&context, "#ffffff", "#dc143c")
      case .ru: rows(&context, "#ffffff", "#0039a6", "#d52b1e")
      case .uk: rows(&context, "#0057b7", "#ffd700")
      case .tr: turkey(&context)
      case .ja: japan(&context)
      case .ko: korea(&context)
      case .hi: india(&context)
      }
    }
    .frame(width: size, height: size)
    .clipShape(Circle())
    .accessibilityHidden(language != .ar)
    .accessibilityLabel(language == .ar ? Text(verbatim: "Arabic (Modern Standard)") : Text(verbatim: ""))
  }

  private func rows(_ c: inout GraphicsContext, _ colors: String...) {
    let height = 48 / CGFloat(colors.count)
    for (i, color) in colors.enumerated() {
      c.fill(SVGPath.rect(0, CGFloat(i) * height, 48, height), with: .color(Tokens.hex(color)))
    }
  }

  private func columns(_ c: inout GraphicsContext, _ colors: String...) {
    let width = 48 / CGFloat(colors.count)
    for (i, color) in colors.enumerated() {
      c.fill(SVGPath.rect(CGFloat(i) * width, 0, width, 48), with: .color(Tokens.hex(color)))
    }
  }

  private func china(_ c: inout GraphicsContext) {
    c.fill(SVGPath.rect(0, 0, 48, 48), with: .color(Tokens.hex("#de2910")))
    let stars = [
      "M16.0 12.4L17.7 17.7L23.2 17.7L18.8 20.9L20.5 26.1L16.0 22.9L11.5 26.1L13.2 20.9L8.8 17.7L14.3 17.7Z",
      "M27.9 8.6L27.8 10.4L29.6 11.1L27.8 11.6L27.7 13.5L26.7 11.9L24.8 12.5L26.0 11.0L25.0 9.4L26.7 10.0Z",
      "M33.3 14.2L32.5 15.8L33.8 17.2L32.0 16.9L31.1 18.6L30.8 16.7L28.9 16.4L30.6 15.5L30.3 13.7L31.7 15.0Z",
      "M31.5 19.9L32.1 21.7L34.0 21.7L32.4 22.8L33.0 24.6L31.5 23.5L30.0 24.6L30.6 22.8L29.0 21.7L30.9 21.7Z",
      "M27.9 25.1L27.8 26.9L29.6 27.6L27.8 28.1L27.7 30.0L26.7 28.4L24.8 29.0L26.0 27.5L25.0 25.9L26.7 26.5Z",
    ]
    for star in stars { c.fill(SVGPath.path(star), with: .color(Tokens.hex("#ffde00"))) }
  }

  private func turkey(_ c: inout GraphicsContext) {
    let red = Tokens.hex("#e30a17")
    c.fill(SVGPath.rect(0, 0, 48, 48), with: .color(red))
    c.fill(SVGPath.circle(19.5, 24, 10.5), with: .color(.white))
    c.fill(SVGPath.circle(22.1, 24, 8.4), with: .color(red))
    c.fill(
      SVGPath.path("M27.0 24.0L30.5 22.9L30.5 19.2L32.6 22.2L36.0 21.1L33.9 24.0L36.0 26.9L32.6 25.8L30.5 28.8L30.5 25.1Z"),
      with: .color(.white))
  }

  private func japan(_ c: inout GraphicsContext) {
    c.fill(SVGPath.rect(0, 0, 48, 48), with: .color(.white))
    c.fill(SVGPath.circle(24, 24, 12.5), with: .color(Tokens.hex("#bc002d")))
  }

  private func korea(_ c: inout GraphicsContext) {
    c.fill(SVGPath.rect(0, 0, 48, 48), with: .color(.white))
    let turned = { (context: GraphicsContext, degrees: Double) -> GraphicsContext in
      var context = context
      context.translateBy(x: 24, y: 24)
      context.rotate(by: .degrees(degrees))
      context.translateBy(x: -24, y: -24)
      return context
    }
    let middle = turned(c, 33.7)
    middle.fill(SVGPath.circle(24, 24, 9.6), with: .color(Tokens.hex("#cd2e3a")))
    middle.fill(
      SVGPath.path("M14.4 24A4.8 4.8 0 0 0 24 24A4.8 4.8 0 0 1 33.6 24A9.6 9.6 0 0 1 14.4 24Z"),
      with: .color(Tokens.hex("#0047a0")))
    let bars = [
      (33.7, "M5.6 20.2v7.6M8.1 20.2v7.6M10.6 20.2v7.6"),
      (-33.7, "M5.6 20.2v7.6M8.1 20.2v3.3M8.1 24.5v3.3M10.6 20.2v7.6"),
      (146.3, "M5.6 20.2v3.3M5.6 24.5v3.3M8.1 20.2v7.6M10.6 20.2v3.3M10.6 24.5v3.3"),
      (213.7, "M5.6 20.2v3.3M5.6 24.5v3.3M8.1 20.2v3.3M8.1 24.5v3.3M10.6 20.2v3.3M10.6 24.5v3.3"),
    ]
    for (degrees, bar) in bars {
      turned(c, degrees).stroke(SVGPath.path(bar), with: .color(.black), style: StrokeStyle(lineWidth: 1.6))
    }
  }

  private func india(_ c: inout GraphicsContext) {
    rows(&c, "#ff9933", "#ffffff", "#138808")
    let navy = Tokens.hex("#000080")
    c.stroke(SVGPath.circle(24, 24, 6), with: .color(navy), style: StrokeStyle(lineWidth: 1.3))
    let spokes = [
      "M18.0 24.0L30.0 24.0",
      "M18.8 21.0L29.2 27.0",
      "M21.0 18.8L27.0 29.2",
      "M24.0 18.0L24.0 30.0",
      "M27.0 18.8L21.0 29.2",
      "M29.2 21.0L18.8 27.0",
    ]
    for spoke in spokes { c.stroke(SVGPath.path(spoke), with: .color(navy), style: StrokeStyle(lineWidth: 0.6)) }
  }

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

  private func spain(_ c: inout GraphicsContext) {
    c.fill(SVGPath.rect(0, 0, 48, 48), with: .color(Tokens.hex("#a32a25")))
    c.fill(SVGPath.rect(0, 12, 48, 24), with: .color(Tokens.hex("#e8bc3c")))
    c.fill(SVGPath.rect(11, 18.4, 6.8, 11.8, rx: 2), with: .color(Tokens.hex("#b5432a")))
  }

  // Arabic has no country's flag (Modern Standard belongs to none): it is the Arab League's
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
