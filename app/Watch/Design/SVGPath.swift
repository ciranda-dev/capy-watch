import SwiftUI

// Reads SVG path data (M L H V C S Q T A Z, absolute and relative) into a SwiftUI Path, so the
// icons, the capybara and the flags are the desktop's own shapes (renderer/js/ui/icons.js,
// brand/capy-logo-*.svg, views/settings/flags.js) and never a redrawing of them. Arcs are turned
// into cubic curves (the SVG implementation notes' centre parameterization, F.6.5)
enum SVGPath {
  static func path(_ d: String) -> Path {
    var p = Path()
    var scanner = Scanner(d)
    var cmd: Character = "M"
    var cur = CGPoint.zero
    var start = CGPoint.zero
    var lastControl: CGPoint? = nil // for S and T
    var lastCmd: Character = "M"

    func rel(_ c: Character) -> Bool { c.isLowercase }

    while !scanner.atEnd() {
      if let c = scanner.command() { cmd = c }
      let r = rel(cmd)
      let u = Character(cmd.uppercased())
      switch u {
      case "M":
        guard let x = scanner.number(), let y = scanner.number() else { return p }
        cur = r ? CGPoint(x: cur.x + x, y: cur.y + y) : CGPoint(x: x, y: y)
        p.move(to: cur)
        start = cur
        cmd = r ? "l" : "L" // further pairs are lines
        lastControl = nil
      case "L":
        guard let x = scanner.number(), let y = scanner.number() else { return p }
        cur = r ? CGPoint(x: cur.x + x, y: cur.y + y) : CGPoint(x: x, y: y)
        p.addLine(to: cur)
        lastControl = nil
      case "H":
        guard let x = scanner.number() else { return p }
        cur = CGPoint(x: r ? cur.x + x : x, y: cur.y)
        p.addLine(to: cur)
        lastControl = nil
      case "V":
        guard let y = scanner.number() else { return p }
        cur = CGPoint(x: cur.x, y: r ? cur.y + y : y)
        p.addLine(to: cur)
        lastControl = nil
      case "C":
        guard let x1 = scanner.number(), let y1 = scanner.number(), let x2 = scanner.number(),
          let y2 = scanner.number(), let x = scanner.number(), let y = scanner.number()
        else { return p }
        let o = r ? cur : .zero
        let c1 = CGPoint(x: o.x + x1, y: o.y + y1)
        let c2 = CGPoint(x: o.x + x2, y: o.y + y2)
        cur = CGPoint(x: o.x + x, y: o.y + y)
        p.addCurve(to: cur, control1: c1, control2: c2)
        lastControl = c2
      case "S":
        guard let x2 = scanner.number(), let y2 = scanner.number(), let x = scanner.number(),
          let y = scanner.number()
        else { return p }
        let o = r ? cur : .zero
        let c1: CGPoint
        if let lc = lastControl, "CcSs".contains(lastCmd) {
          c1 = CGPoint(x: 2 * cur.x - lc.x, y: 2 * cur.y - lc.y)
        } else { c1 = cur }
        let c2 = CGPoint(x: o.x + x2, y: o.y + y2)
        cur = CGPoint(x: o.x + x, y: o.y + y)
        p.addCurve(to: cur, control1: c1, control2: c2)
        lastControl = c2
      case "Q":
        guard let x1 = scanner.number(), let y1 = scanner.number(), let x = scanner.number(),
          let y = scanner.number()
        else { return p }
        let o = r ? cur : .zero
        let c = CGPoint(x: o.x + x1, y: o.y + y1)
        cur = CGPoint(x: o.x + x, y: o.y + y)
        p.addQuadCurve(to: cur, control: c)
        lastControl = c
      case "T":
        guard let x = scanner.number(), let y = scanner.number() else { return p }
        let o = r ? cur : .zero
        let c: CGPoint
        if let lc = lastControl, "QqTt".contains(lastCmd) {
          c = CGPoint(x: 2 * cur.x - lc.x, y: 2 * cur.y - lc.y)
        } else { c = cur }
        cur = CGPoint(x: o.x + x, y: o.y + y)
        p.addQuadCurve(to: cur, control: c)
        lastControl = c
      case "A":
        guard let rx = scanner.number(), let ry = scanner.number(), let rot = scanner.number(),
          let large = scanner.flag(), let sweep = scanner.flag(), let x = scanner.number(),
          let y = scanner.number()
        else { return p }
        let o = r ? cur : .zero
        let end = CGPoint(x: o.x + x, y: o.y + y)
        arc(&p, from: cur, to: end, rx: rx, ry: ry, rotation: rot, large: large, sweep: sweep)
        cur = end
        lastControl = nil
      case "Z":
        p.closeSubpath()
        cur = start
        lastControl = nil
      default:
        return p
      }
      lastCmd = cmd
    }
    return p
  }

  // An elliptical arc as cubic curves, at most 90° each
  private static func arc(
    _ p: inout Path, from a: CGPoint, to b: CGPoint, rx rxIn: CGFloat, ry ryIn: CGFloat,
    rotation: CGFloat, large: Bool, sweep: Bool
  ) {
    if a == b { return }
    var rx = abs(rxIn), ry = abs(ryIn)
    if rx == 0 || ry == 0 {
      p.addLine(to: b)
      return
    }
    let phi = rotation * .pi / 180
    let cosP = cos(phi), sinP = sin(phi)
    let dx = (a.x - b.x) / 2, dy = (a.y - b.y) / 2
    let x1 = cosP * dx + sinP * dy
    let y1 = -sinP * dx + cosP * dy
    let lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)
    if lambda > 1 {
      rx *= sqrt(lambda)
      ry *= sqrt(lambda)
    }
    let num = max(0, rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1)
    let den = rx * rx * y1 * y1 + ry * ry * x1 * x1
    var k = den == 0 ? 0 : sqrt(num / den)
    if large == sweep { k = -k }
    let cx1 = k * rx * y1 / ry
    let cy1 = -k * ry * x1 / rx
    let cx = cosP * cx1 - sinP * cy1 + (a.x + b.x) / 2
    let cy = sinP * cx1 + cosP * cy1 + (a.y + b.y) / 2
    func angle(_ ux: CGFloat, _ uy: CGFloat, _ vx: CGFloat, _ vy: CGFloat) -> CGFloat {
      let dot = ux * vx + uy * vy
      let len = sqrt(ux * ux + uy * uy) * sqrt(vx * vx + vy * vy)
      var ang = acos(max(-1, min(1, dot / len)))
      if ux * vy - uy * vx < 0 { ang = -ang }
      return ang
    }
    let theta1 = angle(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry)
    var delta = angle((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry)
    if !sweep && delta > 0 { delta -= 2 * .pi }
    if sweep && delta < 0 { delta += 2 * .pi }
    let segments = Int(ceil(abs(delta) / (.pi / 2)))
    let step = delta / CGFloat(segments)
    var t = theta1
    for _ in 0..<segments {
      let t2 = t + step
      let alpha = 4 / 3 * tan((t2 - t) / 4)
      func point(_ th: CGFloat) -> CGPoint {
        let ex = rx * cos(th), ey = ry * sin(th)
        return CGPoint(x: cosP * ex - sinP * ey + cx, y: sinP * ex + cosP * ey + cy)
      }
      func deriv(_ th: CGFloat) -> CGPoint {
        let ex = -rx * sin(th), ey = ry * cos(th)
        return CGPoint(x: cosP * ex - sinP * ey, y: sinP * ex + cosP * ey)
      }
      let p1 = point(t), p2 = point(t2)
      let d1 = deriv(t), d2 = deriv(t2)
      let c1 = CGPoint(x: p1.x + alpha * d1.x, y: p1.y + alpha * d1.y)
      let c2 = CGPoint(x: p2.x - alpha * d2.x, y: p2.y - alpha * d2.y)
      p.addCurve(to: p2, control1: c1, control2: c2)
      t = t2
    }
  }

  // A rounded rectangle as SVG draws <rect rx>, and a circle, so a whole icon is one Path
  static func rect(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, rx: CGFloat = 0) -> Path {
    Path(roundedRect: CGRect(x: x, y: y, width: w, height: h), cornerRadius: rx)
  }

  static func circle(_ cx: CGFloat, _ cy: CGFloat, _ r: CGFloat) -> Path {
    Path(ellipseIn: CGRect(x: cx - r, y: cy - r, width: 2 * r, height: 2 * r))
  }

  static func ellipse(_ cx: CGFloat, _ cy: CGFloat, _ rx: CGFloat, _ ry: CGFloat) -> Path {
    Path(ellipseIn: CGRect(x: cx - rx, y: cy - ry, width: 2 * rx, height: 2 * ry))
  }

  // The tokenizer: commands are letters, numbers may run together ("4.5 4.5" or "-3-4") and a
  // flag is a single 0 or 1 that may touch the next number
  private struct Scanner {
    let chars: [Character]
    var i = 0
    init(_ s: String) { chars = Array(s) }
    mutating func atEnd() -> Bool { skip(); return i >= chars.count }
    mutating func skip() {
      while i < chars.count, chars[i] == " " || chars[i] == "," || chars[i] == "\n" || chars[i] == "\t" { i += 1 }
    }
    mutating func command() -> Character? {
      skip()
      guard i < chars.count, chars[i].isLetter, chars[i] != "e", chars[i] != "E" else { return nil }
      defer { i += 1 }
      return chars[i]
    }
    mutating func number() -> CGFloat? {
      skip()
      var s = ""
      var seenDot = false
      var seenExp = false
      while i < chars.count {
        let c = chars[i]
        if c.isNumber { s.append(c); i += 1 }
        else if c == "." && !seenDot && !seenExp { seenDot = true; s.append(c); i += 1 }
        else if (c == "-" || c == "+") && (s.isEmpty || s.last == "e") { s.append(c); i += 1 }
        else if (c == "e" || c == "E") && !seenExp && !s.isEmpty { seenExp = true; s.append("e"); i += 1 }
        else { break }
      }
      guard let v = Double(s) else { return nil }
      return CGFloat(v)
    }
    mutating func flag() -> Bool? {
      skip()
      guard i < chars.count, chars[i] == "0" || chars[i] == "1" else { return nil }
      defer { i += 1 }
      return chars[i] == "1"
    }
  }
}
