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

  // the person isn't left recording for up to a minute a take that can only fail
  func testATakeEndsAsFailedAtItsFirstLostBuffer() async throws {
    let speech = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
      .appendingPathComponent("../../vectors/fixtures/speech.wav").standardizedFileURL
    UserDefaults.standard.set(speech.path, forKey: "voiceFixture")
    defer { UserDefaults.standard.removeObject(forKey: "voiceFixture") }
    let recorder = VoiceRecorder()
    recorder.start()
    XCTAssertEqual(recorder.phase, .recording)
    let take = try XCTUnwrap(recorder.recording)
    for _ in 0..<100 where take.ms < 300 { try await Task.sleep(nanoseconds: 10_000_000) }
    XCTAssertTrue(take.lose(), "as the tap does when a buffer doesn't resample")
    for _ in 0..<100 where recorder.phase == .recording { try await Task.sleep(nanoseconds: 10_000_000) }
    XCTAssertEqual(recorder.phase, .failed, "failed at once, while the fixture still had seconds to give")
  }

  func testATakeABufferWentMissingFromIsAFailedOne() throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("voice-test-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let buffer = AVAudioPCMBuffer(pcmFormat: voiceFormat, frameCapacity: 48000)!
    buffer.frameLength = 48000
    let take = try VoiceTake(folder: folder)
    try take.add(buffer)
    let recorder = VoiceRecorder()
    let otherFolder = folder.appendingPathComponent("other")
    try FileManager.default.createDirectory(at: otherFolder, withIntermediateDirectories: true)
    let other = try VoiceTake(folder: otherFolder)
    try other.add(buffer)
    XCTAssertTrue(other.lose(), "as the tap does when a buffer doesn't resample")
    XCTAssertThrowsError(try recorder.finished(other), "never shown as a good recording")
    XCTAssertNoThrow(try recorder.finished(take), "and no other take failed with it")
  }
}
