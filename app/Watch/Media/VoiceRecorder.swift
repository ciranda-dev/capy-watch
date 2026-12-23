@preconcurrency import AVFAudio
import AVFoundation
import Foundation
import Observation
import WatchKit
import os

@MainActor
@Observable
final class VoiceRecorder {
  enum Phase: Equatable {
    case idle
    case asking
    case denied
    case recording
    case review
    case sending
    case failed
  }

  var phase: Phase = .idle
  var elapsed = 0
  var levels: [Double] = []
  var reachedLimit = false
  private(set) var take: VoiceTake.Result?
  var reviewPlaying = false
  var reviewPosition = 0.0

  static let limitMs = VoiceRules.watchMaxMs
  static let warnFromMs = VoiceRules.watchMaxMs - 10_000

  private var folder: URL?
  private var recording: VoiceTake?
  private var engine: AVAudioEngine?
  private var feeder: Task<Void, Never>?
  private let queue = DispatchQueue(label: "dev.ciranda.capy.watchkitapp.voice")
  // a buffer the tap couldn't resample: the take misses part of what was said
  let broken = OSAllocatedUnfairLock(initialState: false)
  nonisolated private static let log = Logger(subsystem: "dev.ciranda.capy.watchkitapp", category: "voice")
  private var observers: [NSObjectProtocol] = []
  private var warned = false
  private var reviewPlayer: AVAudioPlayer?
  private var reviewFile: URL?
  private var reviewTimer: Timer?

  func start() {
    guard phase == .idle || phase == .denied || phase == .failed else { return }
    #if DEBUG
    if let fixture = Self.fixture {
      begin(fixture: fixture)
      return
    }
    #endif
    switch AVAudioApplication.shared.recordPermission {
    case .granted:
      begin(fixture: nil)
    case .denied:
      phase = .denied
    default:
      phase = .asking
      Task {
        if await AVAudioApplication.requestRecordPermission() { begin(fixture: nil) } else { phase = .denied }
      }
    }
  }

  #if DEBUG
  // DEBUG only: feeds a WAV through the microphone's path (the simulator gets no microphone)
  static var fixture: URL? {
    UserDefaults.standard.string(forKey: "voiceFixture").map { URL(fileURLWithPath: $0) }
  }
  #endif

  private func begin(fixture: URL?) {
    do {
      let folder = FileManager.default.temporaryDirectory.appendingPathComponent("voice-" + UUID().uuidString, isDirectory: true)
      try FileManager.default.createDirectory(
        at: folder, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.complete])
      self.folder = folder
      let take = try VoiceTake(folder: folder)
      recording = take
      broken.withLock { $0 = false }
      elapsed = 0
      levels = []
      reachedLimit = false
      warned = false
      if let fixture {
        feedFixture(fixture, into: take)
      } else {
        try startMicrophone(into: take)
      }
      phase = .recording
      WKInterfaceDevice.current().play(.start)
    } catch {
      abandon()
      phase = .failed
    }
  }

  private func startMicrophone(into take: VoiceTake) throws {
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.playAndRecord, mode: .default, policy: .default, options: [])
    try session.setActive(true)
    let engine = AVAudioEngine()
    try listen(to: engine.inputNode, into: take)
    engine.prepare()
    try engine.start()
    self.engine = engine
    observers.append(
      NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] _ in
        Task { @MainActor in self?.stop() }
      })
    observers.append(
      NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
        Task { @MainActor in self?.stop() }
      })
  }

  // nonisolated: the tap runs on the audio thread, where a closure made on the main actor traps
  nonisolated func listen(to node: AVAudioNode, into take: VoiceTake) throws {
    let format = node.outputFormat(forBus: 0)
    guard format.channelCount > 0, format.sampleRate > 0 else { throw VoiceCodecError.noCodec }
    let resampler = try MonoResampler(from: format)
    let queue = self.queue
    let broken = self.broken
    node.installTap(onBus: 0, bufferSize: 4800, format: format) { [weak self] buffer, _ in
      do {
        let mono = try resampler.convert(buffer)
        queue.async { [weak self] in self?.feed(mono, into: take) }
      } catch {
        guard !broken.withLock({ seen in defer { seen = true }; return seen }) else { return }
        Self.log.error("the microphone's buffers don't resample: \(error.localizedDescription, privacy: .public)")
      }
    }
  }

  // a take a buffer went missing from is a failed one, never shown as fine
  func finished(_ take: VoiceTake) throws -> VoiceTake.Result {
    let result = try take.finish()
    if broken.withLock({ $0 }) { throw VoiceCodecError.encodeFailed }
    return result
  }

  // no buffer the tap gave is still to be fed
  func drained() {
    queue.sync {}
  }

  private func feedFixture(_ url: URL, into take: VoiceTake) {
    let queue = self.queue
    feeder = Task.detached { [weak self] in
      var buffers: [AVAudioPCMBuffer] = []
      try? readMono(url, chunk: 4800) { buffers.append($0) }
      for buffer in buffers {
        if Task.isCancelled { return }
        queue.sync { self?.feed(buffer, into: take) }
        try? await Task.sleep(nanoseconds: 100_000_000)
      }
      await self?.stop()
    }
  }

  /// On the recording queue: the samples to the encoder, the levels and the time to the screen.
  nonisolated private func feed(_ buffer: AVAudioPCMBuffer, into take: VoiceTake) {
    do {
      try take.add(buffer)
    } catch {
      // a buffer that didn't encode is missing from the take, as one the tap couldn't resample
      guard !broken.withLock({ seen in defer { seen = true }; return seen }) else { return }
      Self.log.error("a buffer didn't encode: \(error.localizedDescription, privacy: .public)")
      return
    }
    let ms = take.ms
    let level = take.meter.level
    let full = take.full
    Task { @MainActor in
      guard self.phase == .recording, self.recording === take else { return }
      self.elapsed = ms
      self.levels.append(level)
      if self.levels.count > 24 { self.levels.removeFirst(self.levels.count - 24) }
      if ms >= Self.warnFromMs && !self.warned {
        self.warned = true
        WKInterfaceDevice.current().play(.notification)
      }
      if full {
        self.reachedLimit = true
        WKInterfaceDevice.current().play(.notification)
        self.stop()
      }
    }
  }

  func stop() {
    guard phase == .recording, let take = recording else { return }
    stopCapture()
    drained()
    WKInterfaceDevice.current().play(.stop)
    do {
      let result = try finished(take)
      recording = nil
      guard result.duration >= VoiceRules.minMs else {
        abandon()
        phase = .idle
        return
      }
      self.take = result
      elapsed = result.duration
      phase = .review
    } catch {
      abandon()
      phase = .failed
    }
  }

  private func stopCapture() {
    feeder?.cancel()
    feeder = nil
    if let engine {
      engine.inputNode.removeTap(onBus: 0)
      engine.stop()
    }
    engine = nil
    for o in observers { NotificationCenter.default.removeObserver(o) }
    observers = []
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

  func togglePlayback() {
    if reviewPlaying {
      reviewPlayer?.pause()
      reviewPlaying = false
      reviewTimer?.invalidate()
      return
    }
    if reviewPlayer == nil {
      guard let take, let folder else { return }
      let url = folder.appendingPathComponent("review.caf")
      do {
        _ = try OpusDecoder.decodeToFile(take.webm, to: url)
        reviewFile = url
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playback, mode: .default, policy: .default, options: [])
        try session.setActive(true)
        reviewPlayer = try AVAudioPlayer(contentsOf: url)
      } catch {
        return
      }
    }
    guard let player = reviewPlayer, player.play() else { return }
    reviewPlaying = true
    reviewTimer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
      Task { @MainActor in
        guard let self, let player = self.reviewPlayer else { return }
        self.reviewPosition = player.duration > 0 ? player.currentTime / player.duration : 0
        if !player.isPlaying {
          self.reviewPlaying = false
          self.reviewPosition = 0
          self.reviewTimer?.invalidate()
        }
      }
    }
  }

  private func stopReview() {
    reviewTimer?.invalidate()
    reviewPlayer?.stop()
    reviewPlayer = nil
    reviewPlaying = false
    reviewPosition = 0
    if let reviewFile { try? FileManager.default.removeItem(at: reviewFile) }
    reviewFile = nil
  }

  func discard() {
    if phase == .recording { stopCapture() }
    abandon()
    phase = .idle
  }

  func send(_ deliver: (_ webm: Data, _ duration: Int, _ waveform: [Int]) async throws -> Void) async -> Bool {
    guard phase == .review, let take else { return false }
    stopReview()
    phase = .sending
    defer { abandon() }
    do {
      try await deliver(take.webm, take.duration, take.waveform)
      phase = .idle
      return true
    } catch {
      phase = .failed
      return false
    }
  }

  private func abandon() {
    stopReview()
    recording = nil
    take = nil
    if let folder { try? FileManager.default.removeItem(at: folder) }
    folder = nil
  }

  var waveform: [Int] {
    #if DEBUG
    if let sampleWaveform { return sampleWaveform }
    #endif
    return take?.waveform ?? []
  }

  #if DEBUG
  var sampleWaveform: [Int]?
  #endif
}
