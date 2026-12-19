import SwiftUI
import UIKit

// Capy's tokens on the watch: the desktop's renderer/css/tokens.css, value for value, under the
// CSS names (bg, surface, text2, accentStrong…). Dark is the default there and the only scheme a
// watch shows (watchOS has no light appearance; the screen is black), but the light palette comes
// along so a token never has to be invented later. The five accents (Settings → Appearance's
// data-accent 0-4) are the desktop's, and the mixed tones (accentSoft, accentBorder,
// surfaceSelected, the primary's pressed and off fills) are its color-mix(in oklab …) done here
// the way the phone's tokens.ts does it. docs/VISUAL-DESIGN.md says what each one is for.

enum Scheme { case dark, light }

struct Palette {
  let scheme: Scheme
  // surfaces, from the back of the screen to the front
  let bg, panel, sidebar, surface, surfaceRaised, surface2, surfaceSelected: Color
  let border, borderStrong, borderMuted: Color
  // text
  let text, text2, text3, text4: Color
  // accent
  let accent, accentHover, accentLight, accentStrong, accentDeep, accentInk: Color
  let accentSoft, accentBorder, onAccent, link, linkOnAccent: Color
  // states
  let success, successSoft, successBorder, warning, warningSoft: Color
  let danger, dangerStrong, dangerSoft, dangerBorder, onSuccess: Color
  // avatars: lilac, mint, honey, sky, rose, and the letter's ink
  let looks: [Color]
  let lookText: [Color]
  let avatarInk: Color
  // code in messages
  let codeBg, codeLine, codeMineBg, codeMineLine: Color
  // the controls: secondary, quiet, danger, and the primary's pressed and off fills
  let btn2Bg, btn2BgActive, btn2Line, btn2BgOff, btn2LineOff, btn2InkOff: Color
  let btnQuietInk, btnQuietInkOff: Color
  let btnDangerBg, btnDangerBgActive, btnDangerLine, btnDangerInk, btnDangerBgOff, btnDangerInkOff: Color
  let btnPrimaryBgActive, btnPrimaryBgOff, btnPrimaryInkOff: Color
  let chipBg, chipLine, chipInk: Color
  let switchOff, switchOn: Color
}

// The five accents by name, as Settings → Appearance lists them
enum Accent: Int, CaseIterable {
  case lavender = 0, mint, honey, sky, rose
}

struct Theme {
  let scheme: Scheme
  let accent: Accent
  let palette: Palette

  init(scheme: Scheme = .dark, accent: Accent = .lavender) {
    self.scheme = scheme
    self.accent = accent
    self.palette = Tokens.palette(scheme: scheme, accent: accent)
  }

  // The radii of tokens.css: --radius-sm 8, --radius 12, --radius-lg 16, a pill 999; and the
  // shapes the views draw themselves: a bubble 18 (chat.css .bubble), a room row 14, a button 10
  // (--ctl-radius-md) and 8 small
  enum Radius {
    static let sm: CGFloat = 8
    static let md: CGFloat = 12
    static let lg: CGFloat = 16
    static let pill: CGFloat = 999
    static let bubble: CGFloat = 18
    static let bubbleTail: CGFloat = 6
    static let row: CGFloat = 14
    static let control: CGFloat = 10
    static let controlSm: CGFloat = 8
  }
}

// Theme in the environment: `@Environment(\.theme) var theme`, then `theme.palette.surface`
private struct ThemeKey: EnvironmentKey {
  static let defaultValue = Theme()
}

extension EnvironmentValues {
  var theme: Theme {
    get { self[ThemeKey.self] }
    set { self[ThemeKey.self] = newValue }
  }
}

extension View {
  func capyTheme(_ theme: Theme) -> some View {
    environment(\.theme, theme).tint(theme.palette.accent)
  }
}

// MARK: the values

enum Tokens {
  // tokens.css :root, the dark theme, lavender
  private static let dark = Palette(
    scheme: .dark,
    bg: hex("#0a0912"), panel: hex("#0f0d1a"), sidebar: hex("#100f1a"), surface: hex("#14121f"),
    surfaceRaised: hex("#17152a"), surface2: hex("#1c1a2b"), surfaceSelected: hex("#241c3d"),
    border: hex("#221f33"), borderStrong: hex("#2a2640"), borderMuted: hex("#3a3550"),
    text: hex("#ece9f7"), text2: hex("#c9c3e2"), text3: hex("#a9a3c4"), text4: hex("#8e88a8"),
    accent: hex("#c7a6ff"), accentHover: hex("#e2ccff"), accentLight: hex("#e6d6ff"),
    accentStrong: hex("#9b6cf0"), accentDeep: hex("#a77ef0"), accentInk: hex("#2a1850"),
    accentSoft: hex("#2a1850"), accentBorder: hex("#4a3a7a"), onAccent: hex("#1a1030"),
    link: hex("#8ab4ff"), linkOnAccent: hex("#0a2f7a"),
    success: hex("#5fd4a0"), successSoft: hex("#123326"), successBorder: hex("#2f7a5a"),
    warning: hex("#f2c47a"), warningSoft: hex("#2b1d05"),
    danger: hex("#ff8f8f"), dangerStrong: hex("#e5484d"), dangerSoft: hex("#1d1018"),
    dangerBorder: hex("#4a2430"), onSuccess: hex("#082417"),
    looks: ["#c7a6ff", "#7fd8b4", "#f2c47a", "#8cc8ff", "#ff9ec4"].map(hex),
    lookText: ["#c7a6ff", "#7fd8b4", "#f2c47a", "#8cc8ff", "#ff9ec4"].map(hex),
    avatarInk: hex("#1a1030"),
    codeBg: Color(red: 6 / 255, green: 5 / 255, blue: 12 / 255, opacity: 0.46),
    codeLine: Color.white.opacity(0.07),
    codeMineBg: Color(red: 26 / 255, green: 16 / 255, blue: 48 / 255, opacity: 0.12),
    codeMineLine: Color(red: 26 / 255, green: 16 / 255, blue: 48 / 255, opacity: 0.16),
    btn2Bg: hex("#252237"), btn2BgActive: hex("#1f1d2e"), btn2Line: hex("#3a3550"),
    btn2BgOff: hex("#1a1827"), btn2LineOff: hex("#2a2640"), btn2InkOff: hex("#8e88a8"),
    btnQuietInk: hex("#c9c3e2"), btnQuietInkOff: hex("#8e88a8"),
    btnDangerBg: hex("#3a1a22"), btnDangerBgActive: hex("#2e1419"), btnDangerLine: hex("#6b2b38"),
    btnDangerInk: hex("#ffa3a3"), btnDangerBgOff: hex("#241419"), btnDangerInkOff: hex("#8a5c62"),
    btnPrimaryBgActive: hex("#9b6cf0"), btnPrimaryBgOff: hex("#2b2544"), btnPrimaryInkOff: hex("#8e88a8"),
    chipBg: hex("#1c1a2b"), chipLine: hex("#2a2640"), chipInk: hex("#c9c3e2"),
    switchOff: hex("#3a3550"), switchOn: hex("#9b6cf0"))

  // tokens.css :root[data-theme='light']
  private static let light = Palette(
    scheme: .light,
    bg: hex("#f6f5fa"), panel: hex("#efedf6"), sidebar: hex("#f1eff7"), surface: hex("#ffffff"),
    surfaceRaised: hex("#fbfaff"), surface2: hex("#ebe8f4"), surfaceSelected: hex("#e9e2fa"),
    border: hex("#e2dfec"), borderStrong: hex("#d4d0e2"), borderMuted: hex("#bdb7d1"),
    text: hex("#1d1a2b"), text2: hex("#3d3853"), text3: hex("#57516e"), text4: hex("#676180"),
    accent: hex("#6c3fd0"), accentHover: hex("#5a2fc0"), accentLight: hex("#5a2fc0"),
    accentStrong: hex("#5a2fc0"), accentDeep: hex("#a77ef0"), accentInk: hex("#2a1850"),
    accentSoft: hex("#efe9fb"), accentBorder: hex("#cbbcef"), onAccent: hex("#ffffff"),
    link: hex("#1a56db"), linkOnAccent: hex("#dbeaff"),
    success: hex("#1a7a50"), successSoft: hex("#e3f4ea"), successBorder: hex("#a6d9bf"),
    warning: hex("#8a5a00"), warningSoft: hex("#fdf1dc"),
    danger: hex("#c4323d"), dangerStrong: hex("#d93a43"), dangerSoft: hex("#fde9eb"),
    dangerBorder: hex("#f1b9bf"), onSuccess: hex("#ffffff"),
    looks: ["#c7a6ff", "#7fd8b4", "#f2c47a", "#8cc8ff", "#ff9ec4"].map(hex),
    lookText: ["#6c3fd0", "#167a55", "#8a5a00", "#1f6fbf", "#b8336a"].map(hex),
    avatarInk: hex("#1a1030"),
    codeBg: hex("#f1eff8"), codeLine: hex("#e2dfec"),
    codeMineBg: Color(red: 10 / 255, green: 6 / 255, blue: 24 / 255, opacity: 0.22),
    codeMineLine: Color.white.opacity(0.16),
    btn2Bg: hex("#ebe8f4"), btn2BgActive: hex("#d6d1e6"), btn2Line: hex("#d4d0e2"),
    btn2BgOff: hex("#f3f1f8"), btn2LineOff: hex("#e2dfec"), btn2InkOff: hex("#676180"),
    btnQuietInk: hex("#3d3853"), btnQuietInkOff: hex("#676180"),
    btnDangerBg: hex("#fde9eb"), btnDangerBgActive: hex("#f1c4c9"), btnDangerLine: hex("#f1b9bf"),
    btnDangerInk: hex("#b8232f"), btnDangerBgOff: hex("#fbf0f1"), btnDangerInkOff: hex("#d08a90"),
    btnPrimaryBgActive: hex("#57339f"), btnPrimaryBgOff: hex("#e4dbf8"), btnPrimaryInkOff: hex("#676180"),
    chipBg: hex("#ebe8f4"), chipLine: hex("#d4d0e2"), chipInk: hex("#3d3853"),
    switchOff: hex("#bdb7d1"), switchOn: hex("#6c3fd0"))

  // tokens.css :root[data-accent='1'..'4'], dark: accent, hover, light, strong, deep, ink, on-accent
  private static let accentsDark: [[String]] = [
    [],
    ["#7fd8b4", "#a6e8cd", "#c9f2e1", "#3fb489", "#4fbf94", "#0d3326", "#0a2219"],
    ["#f2c47a", "#f7d9a4", "#fbe7c4", "#d99a3a", "#e0a64e", "#3d2806", "#2b1d05"],
    ["#8cc8ff", "#b5dcff", "#d3eaff", "#4a9ae6", "#5aa5ee", "#0b2a4a", "#0a1d33"],
    ["#ff9ec4", "#ffc2da", "#ffd9e8", "#e5608f", "#ec76a0", "#4a1029", "#33091c"],
  ]
  // :root[data-theme='light'][data-accent='1'..'4']: accent, hover (= light = strong), deep, ink
  private static let accentsLight: [[String]] = [
    [],
    ["#0f7a58", "#0b6448", "#4fbf94", "#0d3326"],
    ["#9a5b00", "#804b00", "#e0a64e", "#3d2806"],
    ["#1c6fc4", "#165da6", "#5aa5ee", "#0b2a4a"],
    ["#c2336f", "#a3285c", "#ec76a0", "#4a1029"],
  ]

  static func palette(scheme: Scheme, accent: Accent) -> Palette {
    let base = scheme == .dark ? dark : light
    if accent == .lavender { return base }
    let i = accent.rawValue
    if scheme == .dark {
      let a = accentsDark[i].map(hex)
      let rgb = RGB(accentsDark[i][0])
      return base.with(
        accent: a[0], hover: a[1], light: a[2], strong: a[3], deep: a[4], ink: a[5], onAccent: a[6],
        soft: mix(rgb, RGB("#0a0912"), 0.16), border: mix(rgb, RGB("#0a0912"), 0.38),
        selected: mix(rgb, RGB("#14121f"), 0.15),
        primaryActive: a[3], primaryOff: mix(rgb, RGB("#14121f"), 0.22), switchOn: a[3])
    }
    let a = accentsLight[i].map(hex)
    let rgb = RGB(accentsLight[i][0])
    return base.with(
      accent: a[0], hover: a[1], light: a[1], strong: a[1], deep: a[2], ink: a[3], onAccent: hex("#ffffff"),
      soft: mix(rgb, RGB("#ffffff"), 0.11), border: mix(rgb, RGB("#ffffff"), 0.34),
      selected: mix(rgb, RGB("#ffffff"), 0.13),
      primaryActive: mix(rgb, RGB("#000000"), 0.82), primaryOff: mix(rgb, RGB("#ffffff"), 0.16), switchOn: a[0])
  }

  static func hex(_ s: String) -> Color {
    let c = RGB(s)
    return Color(red: c.r, green: c.g, blue: c.b)
  }

  // CSS color-mix(in oklab, a p, b): the desktop's tones for the four other accents, worked out as
  // the phone's tokens.ts does (https://www.w3.org/TR/css-color-5/#color-mix)
  struct RGB {
    var r, g, b: Double
    init(_ hex: String) {
      var n: UInt64 = 0
      Scanner(string: String(hex.dropFirst())).scanHexInt64(&n)
      r = Double((n >> 16) & 255) / 255
      g = Double((n >> 8) & 255) / 255
      b = Double(n & 255) / 255
    }
    init(r: Double, g: Double, b: Double) { self.r = r; self.g = g; self.b = b }
  }

  private static func lin(_ v: Double) -> Double { v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4) }
  private static func gamma(_ v: Double) -> Double {
    let c = v <= 0.0031308 ? 12.92 * v : 1.055 * pow(v, 1 / 2.4) - 0.055
    return min(1, max(0, c))
  }
  private static func toOklab(_ c: RGB) -> (Double, Double, Double) {
    let r = lin(c.r), g = lin(c.g), b = lin(c.b)
    let l = cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
    let m = cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
    let s = cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
    return (
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
    )
  }
  private static func fromOklab(_ L: Double, _ A: Double, _ B: Double) -> RGB {
    let l = pow(L + 0.3963377774 * A + 0.2158037573 * B, 3)
    let m = pow(L - 0.1055613458 * A - 0.0638541728 * B, 3)
    let s = pow(L - 0.0894841775 * A - 1.291485548 * B, 3)
    return RGB(
      r: gamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
      g: gamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
      b: gamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s))
  }
  static func mix(_ a: RGB, _ b: RGB, _ p: Double) -> Color {
    let x = toOklab(a), y = toOklab(b)
    let c = fromOklab(x.0 * p + y.0 * (1 - p), x.1 * p + y.1 * (1 - p), x.2 * p + y.2 * (1 - p))
    return Color(red: c.r, green: c.g, blue: c.b)
  }
}

extension Palette {
  fileprivate func with(
    accent: Color, hover: Color, light: Color, strong: Color, deep: Color, ink: Color, onAccent: Color,
    soft: Color, border: Color, selected: Color, primaryActive: Color, primaryOff: Color, switchOn: Color
  ) -> Palette {
    Palette(
      scheme: scheme, bg: bg, panel: panel, sidebar: sidebar, surface: surface, surfaceRaised: surfaceRaised,
      surface2: surface2, surfaceSelected: selected, border: self.border, borderStrong: borderStrong,
      borderMuted: borderMuted, text: text, text2: text2, text3: text3, text4: text4,
      accent: accent, accentHover: hover, accentLight: light, accentStrong: strong, accentDeep: deep,
      accentInk: ink, accentSoft: soft, accentBorder: border, onAccent: onAccent, link: link,
      linkOnAccent: linkOnAccent, success: success, successSoft: successSoft, successBorder: successBorder,
      warning: warning, warningSoft: warningSoft, danger: danger, dangerStrong: dangerStrong,
      dangerSoft: dangerSoft, dangerBorder: dangerBorder, onSuccess: onSuccess, looks: looks,
      lookText: lookText, avatarInk: avatarInk, codeBg: codeBg, codeLine: codeLine, codeMineBg: codeMineBg,
      codeMineLine: codeMineLine, btn2Bg: btn2Bg, btn2BgActive: btn2BgActive, btn2Line: btn2Line,
      btn2BgOff: btn2BgOff, btn2LineOff: btn2LineOff, btn2InkOff: btn2InkOff, btnQuietInk: btnQuietInk,
      btnQuietInkOff: btnQuietInkOff, btnDangerBg: btnDangerBg, btnDangerBgActive: btnDangerBgActive,
      btnDangerLine: btnDangerLine, btnDangerInk: btnDangerInk, btnDangerBgOff: btnDangerBgOff,
      btnDangerInkOff: btnDangerInkOff, btnPrimaryBgActive: primaryActive, btnPrimaryBgOff: primaryOff,
      btnPrimaryInkOff: btnPrimaryInkOff, chipBg: chipBg, chipLine: chipLine, chipInk: chipInk,
      switchOff: switchOff, switchOn: switchOn)
  }
}

// MARK: type

// Figtree sets the UI and JetBrains Mono the codes and keys, as on the desktop (tokens.css
// --font-sans and --font-mono), from the static TTFs in Design/Fonts (SIL OFL 1.1, the same
// families the phone bundles). Figtree has no Arabic letters: Noto Sans Arabic comes next in the
// font's cascade list, glyph by glyph, the way the desktop's @font-face unicode-range does it.
// Every size is a watch point scaled by Dynamic Type through UIFontMetrics
enum CapyFont {
  enum Weight { case regular, medium, semibold, bold, extrabold }

  static func sans(_ size: CGFloat, _ weight: Weight = .regular, style: UIFont.TextStyle = .body) -> Font {
    let name: String
    let arabic: String
    switch weight {
    case .regular: name = "Figtree-Regular"; arabic = "NotoSansArabic-Regular"
    case .medium: name = "Figtree-Medium"; arabic = "NotoSansArabic-Regular"
    case .semibold: name = "Figtree-SemiBold"; arabic = "NotoSansArabic-SemiBold"
    case .bold: name = "Figtree-Bold"; arabic = "NotoSansArabic-Bold"
    case .extrabold: name = "Figtree-ExtraBold"; arabic = "NotoSansArabic-Bold"
    }
    return Font(scaled(name, fallback: arabic, size: size, style: style))
  }

  static func mono(_ size: CGFloat, _ weight: Weight = .medium, style: UIFont.TextStyle = .body) -> Font {
    let name = weight == .semibold || weight == .bold || weight == .extrabold ? "JetBrainsMono-SemiBold" : "JetBrainsMono-Medium"
    return Font(scaled(name, fallback: "NotoSansArabic-Regular", size: size, style: style))
  }

  private static func scaled(_ name: String, fallback: String, size: CGFloat, style: UIFont.TextStyle) -> UIFont {
    let base = UIFont(name: name, size: size) ?? UIFont.systemFont(ofSize: size)
    let cascade = UIFontDescriptor(fontAttributes: [.name: fallback])
    let descriptor = base.fontDescriptor.addingAttributes([.cascadeList: [cascade]])
    let font = UIFont(descriptor: descriptor, size: size)
    return UIFontMetrics(forTextStyle: style).scaledFont(for: font)
  }
}

// The watch's type scale (points at the default Dynamic Type), from the desktop's sizes read on a
// screen a third as wide: a title 17/700, body 15, a row's name 15/600, its preview 13, meta 11,
// a day pill 12/600, a bubble 15, the link code 20 mono
enum Type {
  static var title: Font { CapyFont.sans(17, .bold, style: .headline) }
  static var heading: Font { CapyFont.sans(15, .semibold, style: .headline) }
  static var body: Font { CapyFont.sans(15, .regular) }
  static var bodyStrong: Font { CapyFont.sans(15, .semibold) }
  static var small: Font { CapyFont.sans(13, .regular, style: .footnote) }
  static var smallStrong: Font { CapyFont.sans(13, .semibold, style: .footnote) }
  static var meta: Font { CapyFont.sans(11, .regular, style: .caption2) }
  static var metaStrong: Font { CapyFont.sans(11, .semibold, style: .caption2) }
  static var pill: Font { CapyFont.sans(12, .semibold, style: .caption1) }
  // a room row: its name, its last line and its time, read on a screen a third as wide as a sidebar
  static var rowName: Font { CapyFont.sans(14, .semibold, style: .subheadline) }
  static var rowPreview: Font { CapyFont.sans(12, .regular, style: .caption1) }
  static var rowTime: Font { CapyFont.sans(10.5, .regular, style: .caption2) }
  static var badge: Font { CapyFont.sans(12, .bold, style: .caption1) }
  static var button: Font { CapyFont.sans(15, .semibold) }
  static var buttonSm: Font { CapyFont.sans(13, .semibold, style: .footnote) }
  static var mono: Font { CapyFont.mono(13, .medium, style: .footnote) }
  static var monoSmall: Font { CapyFont.mono(11, .medium, style: .caption2) }
  static var code: Font { CapyFont.mono(20, .semibold, style: .title3) }
  static var brand: Font { CapyFont.sans(22, .extrabold, style: .title2) }
}
