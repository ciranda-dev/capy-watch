import SwiftUI

// A voice message's bars (voice.js 779-788, chat.css .voice__wave): 48 rounded bars, each its height
// of the bubble's band, the played part in the accent (on your bubble, the on-accent ink), the rest
// quieter. A message whose bars nobody measured (none, or all alike) is a plain line, never bars that
// look measured (the desktop's AUDIT D23)
struct VoiceBars: View {
  let waveform: [Int]
  var played: Double = 0 // 0…1
  var mine = false
  var height: CGFloat = 22
  var count = 48
  @Environment(\.theme) private var theme
  @Environment(\.redactionReasons) private var redaction

  var body: some View {
    let p = theme.palette
    // Always-On (the wrist down) shows no one's voice: the bars are drawn plain, as the words are
    // redacted
    let plain = redaction.contains(.privacy) || waveform.isEmpty || waveform.allSatisfy { $0 == waveform[0] }
    let on = mine ? p.onAccent : p.accent
    let off = mine ? p.onAccent.opacity(0.4) : p.text4
    Canvas { context, box in
      let gap: CGFloat = 1
      let w = max(1, (box.width - gap * CGFloat(count - 1)) / CGFloat(count))
      for i in 0..<count {
        let level: CGFloat = plain ? 0.12 : CGFloat(waveform[(i * waveform.count) / count]) / 100
        let h = max(2, level * box.height)
        let rect = CGRect(x: CGFloat(i) * (w + gap), y: (box.height - h) / 2, width: w, height: h)
        let color = Double(i) / Double(count) < played ? on : off
        context.fill(Path(roundedRect: rect, cornerRadius: w / 2), with: .color(color))
      }
    }
    .frame(height: height)
    .environment(\.layoutDirection, .leftToRight) // time runs left to right, as on the desktop
    .accessibilityHidden(true)
  }
}

// A voice message in its bubble: one round button (Download with its size,
// then a ring with the percent, then play and pause), the bars with the played part, and the time.
// Nothing comes before the tap. Refused: the desktop's words; can't decode: "Can't play"
struct VoiceBubble: View {
  let roomId: String
  let message: MessageRow
  let voice: VoiceRow
  @Environment(\.theme) private var theme
  @Environment(MediaCenter.self) private var center

  private var key: MediaCenter.Key { .init(room: roomId, message: message.id) }

  var body: some View {
    let p = theme.palette
    let phase = center.phase(key)
    let mine = message.mine
    let length = Double(voice.duration ?? 0) / 1000
    let at = center.position(key)
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 8) {
        button(phase, mine: mine)
        VStack(alignment: .leading, spacing: 3) {
          VoiceBars(waveform: voice.waveform, played: length > 0 ? at / length : 0, mine: mine, height: 20)
          HStack(spacing: 4) {
            Text(verbatim: When.clock(ms: Int((phase == .playing || phase == .paused ? at : length) * 1000)))
              .font(Type.monoSmall)
            if let short = short(phase) {
              Text(short).font(Type.meta).lineLimit(1).minimumScaleFactor(0.85)
            }
          }
          .foregroundStyle(mine ? p.onAccent.opacity(0.8) : p.text4)
        }
      }
      if let note = note(phase) {
        Text(note)
          .font(Type.meta)
          .foregroundStyle(mine ? p.onAccent.opacity(0.85) : p.text3)
          .fixedSize(horizontal: false, vertical: true)
      }
      if case .failed(let why) = phase, why == .unavailable || why == .couldntDownload {
        Button { center.tapVoice(key) } label: {
          Text("Try again").font(Type.metaStrong).foregroundStyle(mine ? p.onAccent : p.accent)
        }
        .buttonStyle(.plain)
      }
    }
    .accessibilityElement(children: .combine)
    .accessibilityLabel(Text(label(phase)))
    .accessibilityValue(Text(value(phase, at: at, length: length)))
    .accessibilityAddTraits(.isButton)
    .accessibilityAction { center.tapVoice(key) }
    .accessibilityAdjustableAction { direction in
      center.seek(key, by: direction == .increment ? 5 : -5)
    }
  }

  @ViewBuilder private func button(_ phase: MediaCenter.Phase, mine: Bool) -> some View {
    let p = theme.palette
    let ink = mine ? p.accentDeep : p.onAccent
    let fill = mine ? p.onAccent : p.accent
    Button { center.tapVoice(key) } label: {
      ZStack {
        Circle().fill(blocked ? (mine ? p.onAccent.opacity(0.3) : p.surface2) : fill)
        switch phase {
        case .downloading(let f):
          Circle().stroke((mine ? p.accentDeep : p.onAccent).opacity(0.25), lineWidth: 2.5).padding(3)
          Circle().trim(from: 0, to: max(0.03, f)).stroke(ink, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
            .rotationEffect(.degrees(-90)).padding(3)
          CapyIcon(.x, size: 11).foregroundStyle(ink)
        case .playing:
          CapyIcon(.pause, size: 15).foregroundStyle(ink)
        case .paused, .ready:
          CapyIcon(.playFilled, size: 15).foregroundStyle(ink).offset(x: 1)
        default:
          if needsDownload && !unsent {
            CapyIcon(.download, size: 15).foregroundStyle(blocked ? p.text4 : ink)
          } else {
            CapyIcon(.playFilled, size: 15).foregroundStyle(blocked ? (mine ? p.accentDeep.opacity(0.45) : p.text4) : ink).offset(x: 1)
          }
        }
      }
      .frame(width: 32, height: 32)
    }
    .buttonStyle(.plain)
    .disabled(blocked)
  }

  /// A refused, unfinished or locked message can't be fetched, nor one of this watch's own until it
  /// is sent (its writer append is what tells members it is whole).
  private var blocked: Bool { voice.state != .ready || unsent }
  // still on its way from this watch, or not sent (one waiting for a blind peer plays)
  private var unsent: Bool { message.mine && (message.send == .sending || message.send == .failed) }
  private var needsDownload: Bool { !center.cached.contains(key) }

  /// Beside the time: what a tap brings, and how far it is.
  private func short(_ phase: MediaCenter.Phase) -> LocalizedStringKey? {
    guard voice.state == .ready, !unsent else { return nil }
    switch phase {
    case .idle: return needsDownload ? "Download · \(When.size(Int64(voice.bytes)))" : nil
    case .downloading(let f): return "Downloading · \(Int((f * 100).rounded()))%"
    default: return nil
    }
  }

  /// Under it, whole: why it can't play.
  private func note(_ phase: MediaCenter.Phase) -> LocalizedStringKey? {
    switch voice.state {
    case .tooLong: return "Voice messages are up to 5 minutes, so Capy didn’t take this one in"
    case .tooBig: return "This is heavier than a voice message can be, so Capy didn’t take it in"
    case .waitingForKey: return "Waiting for the message's key"
    case .incomplete: return "Still coming"
    case .ready: break
    }
    if unsent { return nil }
    switch phase {
    case .failed(.unavailable): return "No device connected to you has it yet"
    case .failed(.cantPlay): return "Can't play"
    case .failed(.tooLong): return "Voice messages are up to 5 minutes, so Capy didn’t take this one in"
    case .failed(.tooBig): return "This is heavier than a voice message can be, so Capy didn’t take it in"
    case .failed(.waitingForKey): return "Waiting for the message's key"
    case .failed: return "Couldn't download"
    default: return nil
    }
  }

  private func label(_ phase: MediaCenter.Phase) -> String {
    let who = message.mine ? String(localized: "You") : message.author.name
    switch phase {
    case .playing: return String(localized: "Pause voice message") + ", " + who
    default: return String(localized: "Play voice message") + ", " + who
    }
  }

  private func value(_ phase: MediaCenter.Phase, at: Double, length: Double) -> String {
    let total = When.clock(ms: Int(length * 1000))
    switch phase {
    case .downloading(let f): return String(localized: "Downloading · \(Int((f * 100).rounded()))%")
    case .playing, .paused: return When.clock(ms: Int(at * 1000)) + " / " + total
    case .idle where voice.state == .ready: return total + ", " + String(localized: "Download · \(When.size(Int64(voice.bytes)))")
    default: return total
    }
  }
}

// A photo in its bubble: its 256 px preview at the picture's own aspect (from the box, no
// request), or "Photo" with its size when there is none; a tap opens it full screen
struct PhotoBubble: View {
  let photos: [PhotoRow]
  let mine: Bool
  let onOpen: (Int) -> Void
  @Environment(\.theme) private var theme

  var body: some View {
    let p = theme.palette
    VStack(spacing: 4) {
      ForEach(Array(photos.prefix(4).enumerated()), id: \.offset) { i, photo in
        Button { onOpen(i) } label: {
          if let preview = photo.preview, let image = Previews.image(preview) {
            Image(decorative: image, scale: 2)
              .resizable()
              .aspectRatio(aspect(photo, image), contentMode: .fit)
              .frame(maxWidth: .infinity)
              .clipShape(RoundedRectangle(cornerRadius: 12))
          } else {
            HStack(spacing: 8) {
              CapyIcon(.image, size: 18)
                .frame(width: 28, height: 28)
                .background(mine ? p.codeMineBg : p.surface2, in: RoundedRectangle(cornerRadius: 7))
              VStack(alignment: .leading, spacing: 1) {
                Text("Photo").font(Type.smallStrong)
                if let size = photo.size {
                  Text(verbatim: When.size(size)).font(Type.meta).foregroundStyle(mine ? p.onAccent.opacity(0.75) : p.text4)
                }
              }
              Spacer(minLength: 0)
            }
          }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("Photo"))
        .accessibilityValue(Text(verbatim: photo.size.map(When.size) ?? ""))
      }
      if photos.count > 4 {
        Text("\(photos.count) photos").font(Type.meta).foregroundStyle(mine ? p.onAccent.opacity(0.75) : p.text4)
      }
    }
  }

  private func aspect(_ photo: PhotoRow, _ image: CGImage) -> CGFloat {
    if let w = photo.width, let h = photo.height, w > 0, h > 0 { return CGFloat(w) / CGFloat(h) }
    return CGFloat(image.width) / CGFloat(max(1, image.height))
  }
}

// Previews decoded once (libwebp for the WebP ones), kept in memory while the app runs
@MainActor
enum Previews {
  private static let cache = NSCache<NSData, CGImage>()

  static func image(_ data: Data) -> CGImage? {
    if let hit = cache.object(forKey: data as NSData) { return hit }
    guard let image = WatchImage.decode(data, maxPixels: 512) else { return nil }
    cache.setObject(image, forKey: data as NSData)
    return image
  }
}
