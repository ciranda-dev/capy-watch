import Foundation

/// Opus in WebM, the one format Capy's voice messages have: what
/// Chromium's MediaRecorder writes on the desktop, what the phone's bare-ffmpeg writes, and what
/// the watch writes with `mux`. Pure: bytes in, bytes out.
enum WebM {
    /// A file's Opus track: its OpusHead and its packets in order.
    struct Demuxed: Equatable, Sendable {
        let head: OpusHead
        let packets: [Data]
    }

    enum Failure: Error, Equatable, Sendable {
        /// Not EBML as a WebM file writes it, or cut short where an element says it goes on.
        case malformed
        /// No Opus track, or an OpusHead this player doesn't take (more than 2 channels, another
        /// mapping family).
        case notOpus
        /// A laced block: neither MediaRecorder nor ffmpeg laces Opus.
        case laced
        /// A packet whose TOC doesn't say a length (RFC 6716 §3.1), or more packets than any voice
        /// message holds.
        case badPacket
    }

    /// More packets than five minutes of 2.5 ms frames: no voice message has them.
    static let maxPackets = 5 * 60 * 400 + 400

    // MARK: writing

    /// A WebM file of `packets` (each `frameMs` long), mono or stereo Opus at 48 kHz, with this
    /// encoder's pre-skip: an unknown-size Segment as
    /// MediaRecorder writes it, a cluster a second of known size, SimpleBlocks with no lacing.
    static func mux(packets: [Data], frameMs: Int = 20, channels: UInt8 = 1, preSkip: UInt16) -> Data {
        var out = element(0x1A45DFA3,
            uint(0x4286, 1) + uint(0x42F7, 1) + uint(0x42F2, 4) + uint(0x42F3, 8) + string(0x4282, "webm")
                + uint(0x4287, 4) + uint(0x4285, 2))
        out += idBytes(0x18538067) + [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]
        out += element(0x1549A966, uint(0x2AD7B1, 1_000_000) + string(0x4D80, "capy-watch") + string(0x5741, "capy-watch"))
        let track = uint(0xD7, 1) + uint(0x73C5, 1) + uint(0x83, 2) + string(0x86, "A_OPUS")
            + element(0x63A2, OpusHead(channels: channels, preSkip: preSkip).bytes)
            + uint(0x56AA, UInt64(preSkip) * 1_000_000_000 / 48000) + uint(0x56BB, 80_000_000)
            + element(0xE1, float32(0xB5, 48000) + uint(0x9F, UInt64(channels)))
        out += element(0x1654AE6B, element(0xAE, track))
        let perCluster = max(1, 1000 / max(1, frameMs))
        var i = 0
        while i < packets.count {
            var body = uint(0xE7, UInt64(i * frameMs))
            for j in i..<min(i + perCluster, packets.count) {
                let rel = UInt16(bitPattern: Int16((j - i) * frameMs))
                body += element(0xA3, [0x81, UInt8(rel >> 8), UInt8(rel & 0xff), 0x80] + [UInt8](packets[j]))
            }
            out += element(0x1F43B675, body)
            i += perCluster
        }
        return Data(out)
    }

    static func vint(_ v: UInt64, length: Int? = nil) -> [UInt8] {
        let len = length ?? (1...8).first { v <= (UInt64(1) << (7 * UInt64($0))) - 2 } ?? 8
        let marked = v | (UInt64(1) << (7 * UInt64(len)))
        return (0..<len).reversed().map { UInt8((marked >> (8 * UInt64($0))) & 0xff) }
    }

    static func idBytes(_ id: UInt32) -> [UInt8] {
        var out: [UInt8] = []
        var started = false
        for i in (0..<4).reversed() {
            let byte = UInt8((id >> (8 * UInt32(i))) & 0xff)
            if byte != 0 || started {
                out.append(byte)
                started = true
            }
        }
        return out
    }

    static func element(_ id: UInt32, _ data: [UInt8]) -> [UInt8] { idBytes(id) + vint(UInt64(data.count)) + data }

    static func uint(_ id: UInt32, _ v: UInt64) -> [UInt8] {
        var bytes: [UInt8] = []
        var x = v
        repeat {
            bytes.insert(UInt8(x & 0xff), at: 0)
            x >>= 8
        } while x > 0
        return element(id, bytes)
    }

    static func string(_ id: UInt32, _ s: String) -> [UInt8] { element(id, Array(s.utf8)) }

    static func float32(_ id: UInt32, _ v: Float) -> [UInt8] {
        let b = v.bitPattern
        return element(id, [24, 16, 8, 0].map { UInt8((b >> UInt32($0)) & 0xff) })
    }

    // MARK: reading

    /// The Opus track of a WebM file, as a flat walk: the masters (EBML header skipped,
    /// Segment, Tracks, TrackEntry, Cluster, BlockGroup, Audio) are entered whatever their size,
    /// unknown sizes included; CodecPrivate and every SimpleBlock or Block of the Opus track are
    /// read; a laced block is refused; Void and everything else is passed over.
    static func demux(_ data: Data) throws -> Demuxed {
        let b = [UInt8](data)
        guard !b.isEmpty else { throw Failure.malformed }
        var p = 0
        let masters: Set<UInt64> = [0x18538067, 0x1654AE6B, 0xAE, 0x1F43B675, 0xA0, 0xE1]
        var head: [UInt8]? = nil
        var codec: String? = nil
        var trackNumber: UInt64? = nil
        var opusTrack: UInt64? = nil
        var blocks: [(track: UInt64, data: Data)] = []

        func readVint(keepMarker: Bool) throws -> (value: UInt64, unknown: Bool) {
            guard p < b.count else { throw Failure.malformed }
            let first = b[p]
            var len = 1
            while len <= 8 && first & (0x80 >> (len - 1)) == 0 { len += 1 }
            guard len <= 8, p + len <= b.count else { throw Failure.malformed }
            var v = UInt64(keepMarker ? first : first & (0xff >> len))
            for k in 1..<len { v = (v << 8) | UInt64(b[p + k]) }
            let unknown = !keepMarker && v == (UInt64(1) << (7 * UInt64(len))) - 1
            p += len
            return (v, unknown)
        }

        var sawHeader = false
        while p < b.count {
            let id = try readVint(keepMarker: true).value
            let (size, unknown) = try readVint(keepMarker: false)
            if id == 0x1A45DFA3 {
                guard !unknown, size <= UInt64(b.count - p) else { throw Failure.malformed }
                sawHeader = true
                p += Int(size)
                continue
            }
            guard sawHeader else { throw Failure.malformed }
            if masters.contains(id) {
                if id == 0xAE {
                    // a new track entry: whatever the last one said is settled
                    if codec == "A_OPUS", opusTrack == nil { opusTrack = trackNumber ?? 1 }
                    codec = nil
                    trackNumber = nil
                }
                continue
            }
            guard !unknown, size <= UInt64(b.count - p) else { throw Failure.malformed }
            let end = p + Int(size)
            switch id {
            case 0x63A2: head = Array(b[p..<end])
            case 0x86: codec = String(decoding: b[p..<end], as: UTF8.self)
            case 0xD7:
                var n: UInt64 = 0
                for byte in b[p..<end] { n = (n << 8) | UInt64(byte) }
                trackNumber = n
            case 0xA3, 0xA1:
                let start = p
                let track = try readVint(keepMarker: false).value
                guard p + 3 <= end else { throw Failure.malformed }
                let flags = b[p + 2]
                if flags & 0x06 != 0 { throw Failure.laced }
                p += 3
                blocks.append((track, Data(b[p..<end])))
                guard blocks.count <= maxPackets else { throw Failure.badPacket }
                p = start
            default:
                break
            }
            p = end
        }
        if codec == "A_OPUS", opusTrack == nil { opusTrack = trackNumber ?? 1 }
        guard let head, let parsed = OpusHead(head), let opusTrack else { throw Failure.notOpus }
        let packets = blocks.filter { $0.track == opusTrack }.map(\.data)
        guard !packets.isEmpty, packets.allSatisfy({ Opus.frames(packet: $0) != nil }) else { throw Failure.badPacket }
        return Demuxed(head: parsed, packets: packets)
    }
}

/// The 19-byte OpusHead of a WebM track's CodecPrivate (RFC 7845 §5.1): mapping family 0 only,
/// 1 or 2 channels.
struct OpusHead: Equatable, Sendable {
    let channels: UInt8
    let preSkip: UInt16
    let inputRate: UInt32

    init(channels: UInt8, preSkip: UInt16, inputRate: UInt32 = 48000) {
        self.channels = channels
        self.preSkip = preSkip
        self.inputRate = inputRate
    }

    init?(_ bytes: [UInt8]) {
        guard bytes.count >= 19, Array(bytes[0..<8]) == Array("OpusHead".utf8), bytes[8] == 1,
            bytes[9] == 1 || bytes[9] == 2, bytes[18] == 0
        else { return nil }
        channels = bytes[9]
        preSkip = UInt16(bytes[10]) | UInt16(bytes[11]) << 8
        inputRate = UInt32(bytes[12]) | UInt32(bytes[13]) << 8 | UInt32(bytes[14]) << 16 | UInt32(bytes[15]) << 24
    }

    var bytes: [UInt8] {
        Array("OpusHead".utf8) + [1, channels, UInt8(preSkip & 0xff), UInt8(preSkip >> 8)]
            + [UInt8(inputRate & 0xff), UInt8((inputRate >> 8) & 0xff), UInt8((inputRate >> 16) & 0xff), UInt8(inputRate >> 24)]
            + [0, 0, 0]
    }
}

enum Opus {
    /// Samples at 48 kHz an Opus packet holds, from its TOC byte (RFC 6716 §3.1, Table 2; code 3
    /// reads the frame count from the second byte), or nil for a packet that says none or more
    /// than 120 ms.
    static func frames(packet: Data) -> Int? {
        guard let toc = packet.first else { return nil }
        let config = Int(toc >> 3)
        let size: Int
        if config < 12 {
            size = [480, 960, 1920, 2880][config % 4]
        } else if config < 16 {
            size = [480, 960][config % 2]
        } else {
            size = [120, 240, 480, 960][config % 4]
        }
        let total: Int
        switch toc & 3 {
        case 0: total = size
        case 1, 2: total = size * 2
        default:
            guard packet.count >= 2 else { return nil }
            let count = Int(packet[packet.startIndex + 1] & 0x3f)
            guard count > 0 else { return nil }
            total = size * count
        }
        return total <= 5760 ? total : nil
    }
}
