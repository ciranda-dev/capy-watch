import Foundation

// The limits every device holds a voice message to (capy-worker limits.js), and its length and
// waveform as the phone and the desktop work them out.
enum VoiceRules {
    static let maxMs = 5 * 60 * 1000
    static let graceMs = 2000
    /// The watch's own ceiling: a minute.
    static let watchMaxMs = 60_000
    /// Shorter than this records nothing (the desktop's voice.js).
    static let minMs = 600
}

/// A voice message's `{ duration, waveform }` as the phone works them out from its 20 ms frames
/// (capy-mobile levels.js `waveformOf`, the desktop's voice.js `metaOf` on decoded samples).
enum VoiceMeta {
    static let bars = 48
    static let frame = 960
    static let floorDB = -60.0

    /// Whole ms of `samples` at 48 kHz, rounded (the phone's webm.js).
    static func duration(samples: Int) -> Int {
        Int((Double(samples) * 1000 / 48000).rounded())
    }

    /// 48 bars from each frame's energy (Σ sample², samples on a −1…1 scale): each bar's frames
    /// `floor(i·n/48) ..< max(from+1, floor((i+1)·n/48))`, their level the RMS in dB from −60 to 0,
    /// the loudest at 100, none under 4.
    static func waveform(energies: [Double], bars: Int = VoiceMeta.bars, frame: Int = VoiceMeta.frame) -> [Int] {
        let total = energies.count
        var levels: [Double] = []
        for i in 0..<bars {
            let from = (i * total) / bars
            let to = max(from + 1, ((i + 1) * total) / bars)
            var sum = 0.0
            var count = 0
            var n = from
            while n < to && n < total {
                sum += energies[n]
                count += frame
                n += 1
            }
            let rms = (sum / Double(max(1, count))).squareRoot()
            let db = 20 * log10(rms == 0 || rms.isNaN ? 1e-8 : rms)
            levels.append(min(1, max(0, (db - floorDB) / -floorDB)))
        }
        let peak = max(levels.max() ?? 0, 0.05)
        return levels.map { max(4, min(100, Int(($0 / peak * 100).rounded(.toNearestOrAwayFromZero)))) }
    }

    /// A frame's energy: Σ sample².
    static func energy(_ samples: UnsafeBufferPointer<Float>) -> Double {
        var sum = 0.0
        for s in samples { sum += Double(s) * Double(s) }
        return sum
    }
}
