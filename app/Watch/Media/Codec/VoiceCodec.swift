@preconcurrency import AVFAudio
import AVFoundation
import Foundation
import os

// Opus through Apple's own codec (AVAudioConverter, kAudioFormatOpus: on watchOS, macOS and iOS),
// no other dependency: the watch's recordings encoded as the desktop and the
// phone encode theirs (mono, 48 kHz, 48 kbit/s, 20 ms packets), and everyone's decoded to play.

/// Mono Float32 at 48 kHz: what the encoder takes and the decoder gives.
let voiceFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 48000, channels: 1, interleaved: false)!

enum VoiceCodecError: Error, Equatable, Sendable {
    case noCodec
    case encodeFailed
    case decodeFailed
    /// Longer once decoded than any device plays (5 min + 2 s).
    case tooLong
    case badFile
}

/// Encodes 48 kHz mono samples to Opus packets as they come, keeping nothing of them but the
/// packets: `feed` a buffer whenever one is captured, `finish` once at the end.
final class OpusEncoder: Sendable {
    let preSkip: UInt16
    let converter: AVAudioConverter
    let opus: AVAudioFormat
    // AVAudioConverterInputBlock is @Sendable, so what it takes from lives in a lock
    private let input = OSAllocatedUnfairLock(initialState: Input())

    private struct Input {
        var queue: [AVAudioPCMBuffer] = []
        var ended = false
    }

    init() throws {
        var asbd = AudioStreamBasicDescription(
            mSampleRate: 48000, mFormatID: kAudioFormatOpus, mFormatFlags: 0, mBytesPerPacket: 0, mFramesPerPacket: 960,
            mBytesPerFrame: 0, mChannelsPerFrame: 1, mBitsPerChannel: 0, mReserved: 0)
        guard let opus = AVAudioFormat(streamDescription: &asbd), let converter = AVAudioConverter(from: voiceFormat, to: opus) else {
            throw VoiceCodecError.noCodec
        }
        converter.bitRate = 48000
        self.opus = opus
        self.converter = converter
        preSkip = UInt16(clamping: converter.primeInfo.leadingFrames)
    }

    /// Packets made from these samples (and what earlier calls left in the encoder).
    func feed(_ buffer: AVAudioPCMBuffer) throws -> [Data] {
        let queued = input.withLock { input in
            guard !input.ended, buffer.frameLength > 0 else { return false }
            input.queue.append(buffer)
            return true
        }
        return queued ? try drain() : []
    }

    /// The last packets: what the encoder still holds is flushed. Nothing can be fed after.
    func finish() throws -> [Data] {
        let wasEnded = input.withLock { input in
            defer { input.ended = true }
            return input.ended
        }
        return wasEnded ? [] : try drain()
    }

    private func drain() throws -> [Data] {
        var packets: [Data] = []
        while true {
            let out = AVAudioCompressedBuffer(format: opus, packetCapacity: 64, maximumPacketSize: max(1, converter.maximumOutputPacketSize))
            var error: NSError?
            let status = converter.convert(to: out, error: &error) { [input] _, state in
                let (next, ended) = input.withLock { input in (input.queue.isEmpty ? nil : input.queue.removeFirst(), input.ended) }
                if let next {
                    state.pointee = .haveData
                    return next
                }
                state.pointee = ended ? .endOfStream : .noDataNow
                return nil
            }
            if status == .error { throw VoiceCodecError.encodeFailed }
            if let descriptions = out.packetDescriptions {
                for k in 0..<Int(out.packetCount) {
                    let d = descriptions[k]
                    packets.append(Data(bytes: out.data + Int(d.mStartOffset), count: Int(d.mDataByteSize)))
                }
            }
            if status == .endOfStream || status == .inputRanDry || out.packetCount == 0 { break }
        }
        return packets
    }
}

/// Cuts a stream of 48 kHz mono samples into the 20 ms frames whose energies make the waveform
/// (VoiceMeta.waveform), keeping only each frame's energy and its last level for a live meter.
struct FrameMeter {
    private(set) var energies: [Double] = []
    private var partial = 0.0
    private var partialCount = 0
    private(set) var samples = 0
    /// The newest whole frame's level, 0 (silence) to 1, as the desktop's meter reads it.
    private(set) var level = 0.0

    init() {}

    mutating func add(_ buffer: AVAudioPCMBuffer) {
        guard let data = buffer.floatChannelData?[0] else { return }
        add(UnsafeBufferPointer(start: data, count: Int(buffer.frameLength)))
    }

    mutating func add(_ samples: UnsafeBufferPointer<Float>) {
        for s in samples {
            partial += Double(s) * Double(s)
            partialCount += 1
            if partialCount == VoiceMeta.frame {
                energies.append(partial)
                let rms = (partial / Double(VoiceMeta.frame)).squareRoot()
                level = min(1, max(0, (20 * log10(rms == 0 ? 1e-8 : rms) + 60) / 60))
                partial = 0
                partialCount = 0
            }
        }
        self.samples += samples.count
    }

    /// The frames so far with the last partial one counted as a frame (the phone counts the
    /// encoder's frames, the last one padded).
    var allEnergies: [Double] { partialCount > 0 ? energies + [partial] : energies }
}

/// Turns any audio buffer into 48 kHz mono Float32 (the microphone's own format, or a WAV's).
final class MonoResampler {
    let converter: AVAudioConverter?
    let input: AVAudioFormat

    init(from input: AVAudioFormat) throws {
        self.input = input
        if input == voiceFormat {
            converter = nil
        } else {
            guard let c = AVAudioConverter(from: input, to: voiceFormat) else { throw VoiceCodecError.noCodec }
            converter = c
        }
    }

    func convert(_ buffer: AVAudioPCMBuffer) throws -> AVAudioPCMBuffer {
        guard let converter else { return buffer }
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * 48000 / input.sampleRate) + 64
        guard let out = AVAudioPCMBuffer(pcmFormat: voiceFormat, frameCapacity: capacity) else { throw VoiceCodecError.encodeFailed }
        let given = OSAllocatedUnfairLock(initialState: false)
        var error: NSError?
        let status = converter.convert(to: out, error: &error) { _, state in
            let wasGiven = given.withLock { given in
                defer { given = true }
                return given
            }
            if wasGiven {
                state.pointee = .noDataNow
                return nil
            }
            state.pointee = .haveData
            return buffer
        }
        if status == .error { throw VoiceCodecError.encodeFailed }
        return out
    }
}

/// Decodes a voice message (any WebM/Opus file: the watch's, Chromium's MediaRecorder's, the
/// phone's ffmpeg's) to 16-bit 48 kHz mono in a file, in batches, never holding the whole of it.
enum OpusDecoder {
    /// Apple's decoder trims 120 samples by itself and ignores OpusHead's pre-skip when it is fed
    /// bare packets: what is left of the pre-skip is dropped at the start.
    static let appleTrim = 120

    struct Decoded: Equatable, Sendable {
        let samples: Int
        let channels: Int
        let packets: Int
        var ms: Int { Int((Double(samples) * 1000 / 48000).rounded()) }
    }

    /// The decoded samples of `demuxed`, handed over in batches of about a second.
    static func decode(_ demuxed: WebM.Demuxed, maxMs: Int? = VoiceRules.maxMs + VoiceRules.graceMs, into sink: (AVAudioPCMBuffer) throws -> Void)
        throws -> Decoded
    {
        guard let first = demuxed.packets.first, let frames = Opus.frames(packet: first) else { throw VoiceCodecError.badFile }
        let channels = Int(demuxed.head.channels)
        var asbd = AudioStreamBasicDescription(
            mSampleRate: 48000, mFormatID: kAudioFormatOpus, mFormatFlags: 0, mBytesPerPacket: 0, mFramesPerPacket: UInt32(frames),
            mBytesPerFrame: 0, mChannelsPerFrame: UInt32(channels), mBitsPerChannel: 0, mReserved: 0)
        // decoded at the file's own channel count, then mixed down here as the mean of the channels
        guard let opus = AVAudioFormat(streamDescription: &asbd),
            let pcm = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 48000, channels: AVAudioChannelCount(channels), interleaved: false),
            let decoder = AVAudioConverter(from: opus, to: pcm)
        else {
            throw VoiceCodecError.noCodec
        }
        var drop = max(0, Int(demuxed.head.preSkip) - appleTrim)
        let limit = maxMs.map { $0 * 48 }
        let fed = OSAllocatedUnfairLock(initialState: (next: 0, batch: false))
        var total = 0
        let batch = 50
        while true {
            guard let decoded = AVAudioPCMBuffer(pcmFormat: pcm, frameCapacity: AVAudioFrameCount(batch * 5760 + 4800)) else {
                throw VoiceCodecError.decodeFailed
            }
            fed.withLock { $0.batch = false }
            var error: NSError?
            let status = decoder.convert(to: decoded, error: &error) { _, state in
                let (range, ended) = fed.withLock { fed -> (Range<Int>?, Bool) in
                    if fed.batch { return (nil, false) }
                    if fed.next >= demuxed.packets.count { return (nil, true) }
                    let range = fed.next..<min(fed.next + batch, demuxed.packets.count)
                    fed.next = range.upperBound
                    fed.batch = true
                    return (range, false)
                }
                guard let range else {
                    state.pointee = ended ? .endOfStream : .noDataNow
                    return nil
                }
                let slice = demuxed.packets[range]
                // room for every packet of the batch: the batch's count times its largest
                let buf = AVAudioCompressedBuffer(
                    format: opus, packetCapacity: AVAudioPacketCount(slice.count), maximumPacketSize: max(1, slice.map(\.count).max() ?? 1))
                var offset: Int64 = 0
                for (k, packet) in slice.enumerated() {
                    _ = packet.withUnsafeBytes { memcpy(buf.data + Int(offset), $0.baseAddress!, packet.count) }
                    buf.packetDescriptions![k] = AudioStreamPacketDescription(
                        mStartOffset: offset, mVariableFramesInPacket: 0, mDataByteSize: UInt32(packet.count))
                    offset += Int64(packet.count)
                }
                buf.packetCount = AVAudioPacketCount(slice.count)
                buf.byteLength = UInt32(offset)
                state.pointee = .haveData
                return buf
            }
            if status == .error { throw VoiceCodecError.decodeFailed }
            let out = try mono(decoded)
            var length = Int(out.frameLength)
            if length > 0 {
                if drop > 0 {
                    let cut = min(drop, length)
                    drop -= cut
                    if cut < length, let data = out.floatChannelData?[0] {
                        memmove(data, data + cut, (length - cut) * MemoryLayout<Float>.size)
                    }
                    length -= cut
                    out.frameLength = AVAudioFrameCount(length)
                }
                total += length
                if let limit, total > limit { throw VoiceCodecError.tooLong }
                if length > 0 { try sink(out) }
            }
            if status == .endOfStream { break }
            if status == .inputRanDry && fed.withLock({ $0.next }) >= demuxed.packets.count && out.frameLength == 0 { break }
        }
        return Decoded(samples: total, channels: channels, packets: demuxed.packets.count)
    }

    /// The mean of a buffer's channels.
    static func mono(_ buffer: AVAudioPCMBuffer) throws -> AVAudioPCMBuffer {
        let channels = Int(buffer.format.channelCount)
        if channels == 1 { return buffer }
        guard let out = AVAudioPCMBuffer(pcmFormat: voiceFormat, frameCapacity: max(1, buffer.frameLength)), let src = buffer.floatChannelData,
            let dst = out.floatChannelData?[0]
        else { throw VoiceCodecError.decodeFailed }
        let n = Int(buffer.frameLength)
        for i in 0..<n {
            var sum: Float = 0
            for c in 0..<channels { sum += src[c][i] }
            dst[i] = sum / Float(channels)
        }
        out.frameLength = AVAudioFrameCount(n)
        return out
    }

    /// Decodes `webm` into a 16-bit 48 kHz mono CAF at `url` (erased again if it fails). The file
    /// is created where it is asked to be: under a `.complete`-protected directory on the watch.
    static func decodeToFile(_ webm: Data, to url: URL, maxMs: Int = VoiceRules.maxMs + VoiceRules.graceMs) throws -> Decoded {
        let demuxed = try WebM.demux(webm)
        try? FileManager.default.removeItem(at: url)
        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 48000, AVNumberOfChannelsKey: 1, AVLinearPCMBitDepthKey: 16,
            AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false,
        ]
        do {
            let file = try AVAudioFile(forWriting: url, settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false)
            let decoded = try decode(demuxed, maxMs: maxMs) { try file.write(from: $0) }
            Protection.complete(url)
            return decoded
        } catch {
            try? FileManager.default.removeItem(at: url)
            throw error
        }
    }
}

/// Data Protection for what holds someone's voice or photo on the watch: `.complete` (readable only
/// while the watch is unlocked: none of it is needed in the background), excluded from backups.
enum Protection {
    static func complete(_ url: URL) {
        #if !os(macOS)
            try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: url.path)
        #endif
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var u = url
        try? u.setResourceValues(values)
    }

    /// A directory whose new files are `.complete` by default.
    static func directory(_ url: URL) throws {
        #if os(macOS)
            try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        #else
            try FileManager.default.createDirectory(
                at: url, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.complete])
        #endif
        complete(url)
    }
}

/// A WAV (or any file AVAudioFile reads) as 48 kHz mono buffers of about 100 ms, in order: the
/// DEBUG `-voiceFixture` and the command-line tool feed recordings this way.
func readMono(_ url: URL, chunk: AVAudioFrameCount = 4800, _ each: (AVAudioPCMBuffer) throws -> Void) throws {
    let file = try AVAudioFile(forReading: url)
    let resampler = try MonoResampler(from: file.processingFormat)
    let step = AVAudioFrameCount(Double(chunk) * file.processingFormat.sampleRate / 48000)
    while file.framePosition < file.length {
        guard let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: step) else { throw VoiceCodecError.badFile }
        try file.read(into: buffer, frameCount: step)
        if buffer.frameLength == 0 { break }
        try each(try resampler.convert(buffer))
    }
}
