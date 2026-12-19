import Foundation

enum VoiceRules {
    static let maxMs = 5 * 60 * 1000
    static let graceMs = 2000
    static let watchMaxMs = 60_000
    static let minMs = 600
}

// as the phone works it out (capy-mobile levels.js waveformOf), so every device draws the same bars
enum VoiceMeta {
    static let bars = 48
    static let frame = 960
    static let floorDB = -60.0

    static func duration(samples: Int) -> Int {
        Int((Double(samples) * 1000 / 48000).rounded())
    }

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

    static func energy(_ samples: UnsafeBufferPointer<Float>) -> Double {
        var sum = 0.0
        for s in samples { sum += Double(s) * Double(s) }
        return sum
    }
}
