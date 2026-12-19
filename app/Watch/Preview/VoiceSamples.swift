#if DEBUG
import ImageIO
import SwiftUI
import UniformTypeIdentifiers

// Sample voice messages and photos for the gallery's screenshots, DEBUG only
// like Samples.swift: no shipped screen shows them. The preview is a real Capy preview (made by
// capy-worker's previews.js from ffmpeg's testsrc pattern), the waveform the watch's own encoder's for
// vectors/fixtures/speech.wav (macOS `say`).
enum VoiceSamples {
  static let waveform = [41, 95, 94, 90, 62, 93, 96, 91, 88, 77, 72, 82, 89, 79, 82, 90, 77, 82, 51, 4, 4, 100, 86, 100, 91, 89, 82, 73, 81, 76, 62, 4, 4, 69, 86, 92, 85, 84, 74, 4, 4, 4, 90, 81, 78, 78, 80, 74]
  static let preview = Data(base64Encoded: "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")!

  static func voice(_ ms: Int, _ state: VoiceRow.State = .ready, bytes: UInt64 = 47_884) -> MediaRow {
    .voice(VoiceRow(duration: ms, waveform: waveform, bytes: bytes, state: state))
  }

  static let photo = PhotoRow(name: "photo.jpg", size: 295_042, width: 4032, height: 3024, preview: preview, fetchable: true)

  static let messages: [MessageRow] = [
    MessageRow(id: "v1", author: Samples.ana, mine: false, at: Samples.ago(600), body: .voice(length: "0:09"), media: voice(8939)),
    MessageRow(id: "v2", author: Samples.ana, mine: false, at: Samples.ago(500), body: .photo(count: 1), media: .photos([photo])),
    MessageRow(id: "v3", author: Samples.me, mine: true, at: Samples.ago(300), body: .voice(length: "0:24"), seen: true, media: voice(24_100, bytes: 147_352)),
    MessageRow(id: "v4", author: Samples.bruno, mine: false, at: Samples.ago(120), body: .voice(length: "1:12"), media: voice(72_400, bytes: 442_100)),
    MessageRow(id: "v5", author: Samples.me, mine: true, at: Samples.ago(5), body: .voice(length: "0:41"), send: .sending, media: voice(41_000, bytes: 245_616)),
  ]

  static let states: [MessageRow] = [
    MessageRow(id: "s1", author: Samples.ana, mine: false, at: Samples.ago(900), body: .voice(length: "0:09"), media: voice(8939, .waitingForKey)),
    MessageRow(id: "s2", author: Samples.bruno, mine: false, at: Samples.ago(800), body: .voice(length: "6:10"), media: voice(370_000, .tooLong)),
    MessageRow(id: "s3", author: Samples.ana, mine: false, at: Samples.ago(700), body: .voice(length: "0:31"), media: voice(31_000)),
    MessageRow(id: "s4", author: Samples.me, mine: true, at: Samples.ago(60), body: .voice(length: "0:12"), send: .failed, media: voice(12_000, bytes: 81_880)),
  ]

  /// The phases the bubbles show in the gallery.
  @MainActor static func stage(_ center: MediaCenter, room: String) {
    center.show(.init(room: room, message: "v3"), .playing, position: 9.4, length: 24.1)
    center.show(.init(room: room, message: "v4"), .downloading(0.42))
    center.show(.init(room: room, message: "s3"), .failed(.unavailable))
  }

  /// A picture as a downloaded photo would be (a gradient with the mark's colours), for the full view.
  static func photoFile() -> URL? {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("gallery-photo.jpg")
    if FileManager.default.fileExists(atPath: url.path) { return url }
    let w = 1600, h = 1200
    guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue),
      let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: [
        CGColor(red: 0.91, green: 0.84, blue: 1, alpha: 1), CGColor(red: 0.75, green: 0.52, blue: 0.99, alpha: 1),
        CGColor(red: 0.49, green: 0.23, blue: 0.93, alpha: 1)] as CFArray, locations: [0, 0.5, 1])
    else { return nil }
    ctx.drawLinearGradient(gradient, start: .zero, end: CGPoint(x: w, y: h), options: [])
    ctx.setFillColor(CGColor(red: 0.09, green: 0.07, blue: 0.12, alpha: 0.8))
    ctx.fillEllipse(in: CGRect(x: 500, y: 300, width: 600, height: 600))
    guard let image = ctx.makeImage(), let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(dest, image, nil)
    return CGImageDestinationFinalize(dest) ? url : nil
  }
}

/// A recorder drawn in one of its phases, for the gallery (nothing records).
@MainActor
func sampleRecorder(_ phase: VoiceRecorder.Phase, elapsed: Int, limit: Bool = false, playing: Double = 0) -> VoiceRecorder {
  let r = VoiceRecorder()
  r.phase = phase
  r.elapsed = elapsed
  r.reachedLimit = limit
  r.levels = (0..<24).map { i in Double(VoiceSamples.waveform[(i * 2 + elapsed / 1000) % 48]) / 100 }
  r.sampleWaveform = VoiceSamples.waveform
  r.reviewPosition = playing
  r.reviewPlaying = playing > 0
  return r
}
#endif
