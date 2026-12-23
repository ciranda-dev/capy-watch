@preconcurrency import AVFAudio
import XCTest
import os

@testable import CapyWatch

@MainActor
final class VoiceRecorderTests: XCTestCase {
  nonisolated static func tone(_ format: AVAudioFormat) -> AVAudioSourceNode {
    let step = 2 * Double.pi * 440 / format.sampleRate
    let phase = OSAllocatedUnfairLock(initialState: 0.0)
    return AVAudioSourceNode(format: format) { _, _, frames, list in
      let out = UnsafeMutableAudioBufferListPointer(list)[0].mData!.assumingMemoryBound(to: Float.self)
      let start = phase.withLock { p in
        defer { p += step * Double(frames) }
        return p
      }
      for i in 0..<Int(frames) { out[i] = Float(sin(start + step * Double(i))) * 0.5 }
      return noErr
    }
  }

  // the watch's microphone gives 16 kHz mono, and its tap runs off the main thread
  func testTheMicrophoneTapRecordsOffTheMainThread() async throws {
    let mic = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false)!
    let engine = AVAudioEngine()
    let source = Self.tone(mic)
    engine.attach(source)
    engine.connect(source, to: engine.mainMixerNode, format: mic)
    try engine.enableManualRenderingMode(.offline, format: voiceFormat, maximumFrameCount: 4800)
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("voice-test-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let take = try VoiceTake(folder: folder)
    let recorder = VoiceRecorder()
    try recorder.listen(to: source, into: take)
    try engine.start()
    try await Task.detached {
      let buffer = AVAudioPCMBuffer(pcmFormat: engine.manualRenderingFormat, frameCapacity: 4800)!
      for _ in 0..<20 { _ = try engine.renderOffline(4800, to: buffer) }
    }.value
    for _ in 0..<300 where take.ms < 1500 { try await Task.sleep(nanoseconds: 10_000_000) }
    source.removeTap(onBus: 0)
    engine.stop()
    recorder.drained() // as stop() does: no buffer is fed after the take ends
    let result = try recorder.finished(take)
    XCTAssertGreaterThanOrEqual(result.duration, 1500, "the tap's buffers reached the take")
    XCTAssertLessThanOrEqual(result.duration, 2100)
    let decoded = try OpusDecoder.decode(try WebM.demux(result.webm)) { _ in }
    // all of the take but the encoder's priming, which the decoder drops
    XCTAssertGreaterThanOrEqual(decoded.ms, result.duration - VoiceMeta.duration(samples: Int(take.encoder.preSkip)) - 1)
  }

  #if DEBUG
  func testATakeStartsWithNoBufferMissing() {
    UserDefaults.standard.set("/nonexistent.wav", forKey: "voiceFixture")
    defer { UserDefaults.standard.removeObject(forKey: "voiceFixture") }
    let recorder = VoiceRecorder()
    recorder.broken.withLock { $0 = true } // as the take before left it
    recorder.start()
    XCTAssertFalse(recorder.broken.withLock { $0 }, "a take isn't failed by the one before")
    recorder.discard()
  }
  #endif

  func testATakeABufferWentMissingFromIsAFailedOne() throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("voice-test-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let buffer = AVAudioPCMBuffer(pcmFormat: voiceFormat, frameCapacity: 48000)!
    buffer.frameLength = 48000
    let take = try VoiceTake(folder: folder)
    try take.add(buffer)
    let recorder = VoiceRecorder()
    recorder.broken.withLock { $0 = true } // as the tap does when a buffer doesn't resample
    XCTAssertThrowsError(try recorder.finished(take), "never shown as a good recording")
  }
}
