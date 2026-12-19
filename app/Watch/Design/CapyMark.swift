import SwiftUI

// The capybara: brand/capy-logo-gradient.svg (the UI's mark) and capy-logo-brown.svg, drawn
// shape by shape from the brand's own SVG on their 400 × 400 board. Lilac in the UI, as the
// desktop's onboarding and empty room; brown where the desktop shows the brown one
struct CapyMark: View {
  var size: CGFloat = 64
  var brown = false

  var body: some View {
    Canvas { context, box in
      let k = box.width / 400
      context.scaleBy(x: k, y: k)
      if brown { drawBrown(&context) } else { drawGradient(&context) }
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }

  private func drawGradient(_ c: inout GraphicsContext) {
    let grad = GraphicsContext.Shading.linearGradient(
      Gradient(stops: [
        .init(color: Tokens.hex("#E9D5FF"), location: 0),
        .init(color: Tokens.hex("#C084FC"), location: 0.55),
        .init(color: Tokens.hex("#7C3AED"), location: 1),
      ]),
      startPoint: CGPoint(x: 80, y: 82), endPoint: CGPoint(x: 320, y: 342))
    let ink = Tokens.hex("#17111F")
    c.fill(SVGPath.circle(120, 112, 30), with: grad)
    c.fill(SVGPath.circle(280, 112, 30), with: grad)
    c.fill(SVGPath.rect(80, 92, 240, 250, rx: 110), with: grad)
    c.fill(SVGPath.ellipse(200, 266, 96, 64), with: .color(.white.opacity(0.18)))
    let brow = StrokeStyle(lineWidth: 8, lineCap: .round)
    c.stroke(SVGPath.path("M134 176 Q150 158 166 176"), with: .color(ink), style: brow)
    c.stroke(SVGPath.path("M234 176 Q250 158 266 176"), with: .color(ink), style: brow)
    c.fill(SVGPath.ellipse(124, 214, 17, 10), with: .color(Tokens.hex("#A855F7").opacity(0.7)))
    c.fill(SVGPath.ellipse(276, 214, 17, 10), with: .color(Tokens.hex("#A855F7").opacity(0.7)))
    c.fill(SVGPath.ellipse(200, 240, 38, 20), with: .color(ink))
    c.fill(SVGPath.ellipse(188, 234, 8, 4), with: .color(.white.opacity(0.3)))
    c.stroke(
      SVGPath.path("M200 260 V270 M200 270 Q190 282 179 275 M200 270 Q210 282 221 275"),
      with: .color(ink), style: StrokeStyle(lineWidth: 5, lineCap: .round, lineJoin: .round))
  }

  private func drawBrown(_ c: inout GraphicsContext) {
    let fur = Tokens.hex("#B07A4F")
    let dark = Tokens.hex("#2B1A10")
    c.fill(SVGPath.circle(112, 102, 32), with: .color(fur))
    c.fill(SVGPath.circle(288, 102, 32), with: .color(fur))
    c.fill(SVGPath.circle(110, 100, 16), with: .color(.black.opacity(0.2)))
    c.fill(SVGPath.circle(290, 100, 16), with: .color(.black.opacity(0.2)))
    c.fill(SVGPath.rect(78, 82, 244, 258, rx: 112), with: .color(fur))
    c.fill(SVGPath.ellipse(200, 264, 100, 68), with: .color(.black.opacity(0.13)))
    c.fill(SVGPath.ellipse(128, 214, 17, 10), with: .color(Tokens.hex("#F0907A").opacity(0.6)))
    c.fill(SVGPath.ellipse(272, 214, 17, 10), with: .color(Tokens.hex("#F0907A").opacity(0.6)))
    c.fill(SVGPath.circle(150, 168, 13), with: .color(dark))
    c.fill(SVGPath.circle(250, 168, 13), with: .color(dark))
    c.fill(SVGPath.circle(146, 163, 4.5), with: .color(.white))
    c.fill(SVGPath.circle(246, 163, 4.5), with: .color(.white))
    c.fill(SVGPath.ellipse(200, 240, 46, 24), with: .color(Tokens.hex("#4A2E1E")))
    var nostril = c
    nostril.translateBy(x: 183, y: 239)
    nostril.rotate(by: .degrees(-18))
    nostril.fill(SVGPath.ellipse(0, 0, 6, 10), with: .color(Tokens.hex("#22140B")))
    var nostril2 = c
    nostril2.translateBy(x: 217, y: 239)
    nostril2.rotate(by: .degrees(18))
    nostril2.fill(SVGPath.ellipse(0, 0, 6, 10), with: .color(Tokens.hex("#22140B")))
    c.stroke(
      SVGPath.path("M200 264 V276 M200 276 Q189 290 176 281 M200 276 Q211 290 224 281"),
      with: .color(dark), style: StrokeStyle(lineWidth: 5, lineCap: .round, lineJoin: .round))
  }
}

// The puddle the capybara wakes up from in the desktop's splash and sits over in an empty room
// (chat.css .empty-room__mark): a soft accent glow under the mark, nothing more on a watch
struct CapyOverPuddle: View {
  @Environment(\.theme) private var theme
  var size: CGFloat = 64

  var body: some View {
    ZStack(alignment: .bottom) {
      Ellipse()
        .fill(
          RadialGradient(
            colors: [theme.palette.accent.opacity(0.28), theme.palette.accent.opacity(0)],
            center: .center, startRadius: 0, endRadius: size * 0.6)
        )
        .frame(width: size * 1.7, height: size * 0.42)
        .offset(y: size * 0.14)
      CapyMark(size: size)
    }
    .frame(height: size * 1.1, alignment: .bottom)
  }
}
