@preconcurrency import AVFAudio
import AVFoundation
import Foundation
import os

final class VoiceTake: Sendable {
    struct Result: Sendable {
        let webm: Data
        let duration: Int
        let waveform: [Int]
    }

    let folder: URL
    let encoder: OpusEncoder
    private let handle: FileHandle
    private let maxSamples = VoiceRules.watchMaxMs * 48
    // Added to on the recording queue, read on the main actor
    private let frames = OSAllocatedUnfairLock(initialState: FrameMeter())
    // a buffer this take lost, not resampled or not encoded: it is a failed one
    private let lost = OSAllocatedUnfairLock(initialState: false)
    private let ended = OSAllocatedUnfairLock(initialState: false)

    var broken: Bool { lost.withLock { $0 } }

    // true only the first time, so a loss is logged once a take
    func lose() -> Bool {
        lost.withLock { seen in
            defer { seen = true }
            return !seen
        }
    }

    init(folder: URL) throws {
        self.folder = folder
        encoder = try OpusEncoder()
        let url = folder.appendingPathComponent("packets.bin")
        FileManager.default.createFile(atPath: url.path, contents: nil)
        Protection.complete(url)
        handle = try FileHandle(forWritingTo: url)
    }

    var meter: FrameMeter { frames.withLock { $0 } }

    var samples: Int { meter.samples }
    var ms: Int { VoiceMeta.duration(samples: samples) }
    var full: Bool { samples >= maxSamples }

    func add(_ buffer: AVAudioPCMBuffer) throws {
        // one the tap still had as the take ended is dropped: its file is closed
        try ended.withLockUnchecked { ended in
            guard !ended, !full, buffer.frameLength > 0 else { return }
            let room = maxSamples - samples
            if Int(buffer.frameLength) > room { buffer.frameLength = AVAudioFrameCount(room) }
            frames.withLock { $0.add(buffer) }
            keep(try encoder.feed(buffer))
        }
    }

    private func keep(_ made: [Data]) {
        for packet in made {
            var length = UInt16(packet.count).littleEndian
            handle.write(Data(bytes: &length, count: 2))
            handle.write(packet)
        }
    }

    func finish() throws -> Result {
        try ended.withLockUnchecked { ended in
            ended = true
            defer { try? handle.close() }
            keep(try encoder.finish())
        }
        let data = try Data(contentsOf: folder.appendingPathComponent("packets.bin"))
        var all: [Data] = []
        var at = data.startIndex
        while at + 2 <= data.endIndex {
            let n = Int(data[at]) | Int(data[at + 1]) << 8
            at += 2
            guard at + n <= data.endIndex else { break }
            all.append(Data(data[at..<(at + n)]))
            at += n
        }
        let webm = WebM.mux(packets: all, frameMs: 20, channels: 1, preSkip: encoder.preSkip)
        return Result(webm: webm, duration: VoiceMeta.duration(samples: samples), waveform: VoiceMeta.waveform(energies: meter.allEnergies))
    }
}
