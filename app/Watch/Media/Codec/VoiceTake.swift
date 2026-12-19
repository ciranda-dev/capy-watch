@preconcurrency import AVFAudio
import AVFoundation
import Foundation
import os

/// One recording as it is made: 48 kHz mono samples go to the Opus
/// encoder as they are captured, its packets into an append-only file in the recording's folder
/// (length-prefixed), and of the samples only each 20 ms frame's energy is kept, for the waveform. No
/// raw PCM is kept. `finish` puts the packets in a WebM padded to whole 16 KiB blocks.
final class VoiceTake: Sendable {
    struct Result: Sendable {
        /// The file the message carries, padded with a WebM Void to whole blocks.
        let webm: Data
        let duration: Int
        let waveform: [Int]
    }

    let folder: URL
    let encoder: OpusEncoder
    private let handle: FileHandle
    /// The most samples taken (anything past it is dropped): the watch's minute.
    private let maxSamples = VoiceRules.watchMaxMs * 48
    // Added to on the recording queue, read on the main actor
    private let frames = OSAllocatedUnfairLock(initialState: FrameMeter())

    /// `folder`: where the packets are written as they come.
    init(folder: URL) throws {
        self.folder = folder
        encoder = try OpusEncoder()
        let url = folder.appendingPathComponent("packets.bin")
        FileManager.default.createFile(atPath: url.path, contents: nil)
        Protection.complete(url)
        handle = try FileHandle(forWritingTo: url)
    }

    var meter: FrameMeter { frames.withLock { $0 } }

    /// Samples taken so far.
    var samples: Int { meter.samples }
    var ms: Int { VoiceMeta.duration(samples: samples) }
    var full: Bool { samples >= maxSamples }

    /// Takes a captured buffer (48 kHz mono Float32); past the ceiling, nothing more.
    func add(_ buffer: AVAudioPCMBuffer) throws {
        guard !full, buffer.frameLength > 0 else { return }
        let room = maxSamples - samples
        if Int(buffer.frameLength) > room { buffer.frameLength = AVAudioFrameCount(room) }
        frames.withLock { $0.add(buffer) }
        keep(try encoder.feed(buffer))
    }

    private func keep(_ made: [Data]) {
        for packet in made {
            var length = UInt16(packet.count).littleEndian
            handle.write(Data(bytes: &length, count: 2))
            handle.write(packet)
        }
    }

    /// The recording as the message carries it.
    func finish() throws -> Result {
        keep(try encoder.finish())
        try handle.close()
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
