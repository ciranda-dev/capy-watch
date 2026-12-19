@preconcurrency import AVFAudio
import AVFoundation
import Foundation
import Observation
import WatchKit

// Recording a voice message on the watch: the microphone is asked for on
// the first tap of the mic button, never before; while the app is in front only. The microphone's
// samples go straight to the Opus encoder (VoiceTake): only the packets are written, in the
// recording's protected folder, and per 20 ms frame only its energy for the bars. A minute at most;
// leaving the foreground, a call or Siri, or the input going away stops it into the review, never
// sends and never discards. Review: play it back, Discard, Send. Once sent, the folder goes.
@MainActor
@Observable
final class VoiceRecorder {
  enum Phase: Equatable {
    case idle
    case asking // the system's microphone sheet is up
    case denied // "Allow the microphone in Settings → Privacy & Security → Microphone"
    case recording
    case review
    case sending
    case failed // the microphone or the encoder failed: nothing was kept
  }

  var phase: Phase = .idle
  /// ms recorded so far (the review: the message's length)
  var elapsed = 0
  /// the newest levels, 0…1, one a 20 ms frame, for the live bars
  var levels: [Double] = []
  /// the recording stopped at the watch's minute
  var reachedLimit = false
  /// the review's take and its playback
  private(set) var take: VoiceTake.Result?
  var reviewPlaying = false
  var reviewPosition = 0.0

  static let limitMs = VoiceRules.watchMaxMs
  static let warnFromMs = VoiceRules.watchMaxMs - 10_000

  private var folder: URL?
  private var recording: VoiceTake?
  private var engine: AVAudioEngine?
  private var feeder: Task<Void, Never>?
  private let queue = DispatchQueue(label: "dev.ciranda.capywatch.voice")
  private var observers: [NSObjectProtocol] = []
  private var warned = false
  private var reviewPlayer: AVAudioPlayer?
  private var reviewFile: URL?
  private var reviewTimer: Timer?

  // MARK: recording

  /// The mic button's tap: asks for the microphone the first time, then records.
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
      AVAudioApplication.requestRecordPermission { granted in
        Task { @MainActor in
          if granted { self.begin(fixture: nil) } else { self.phase = .denied }
        }
      }
    }
  }

  #if DEBUG
  /// DEBUG only: `-voiceFixture <path to a WAV>` feeds that file, at its own pace, through the very
  /// path the microphone's samples take (the simulator gets no microphone).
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
    let input = engine.inputNode
    let format = input.outputFormat(forBus: 0)
    guard format.channelCount > 0, format.sampleRate > 0 else { throw VoiceCodecError.noCodec }
    let resampler = try MonoResampler(from: format)
    let queue = self.queue
    input.installTap(onBus: 0, bufferSize: 4800, format: format) { [weak self] buffer, _ in
      guard let mono = try? resampler.convert(buffer) else { return }
      queue.async { [weak self] in self?.feed(mono, into: take) }
    }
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
    guard (try? take.add(buffer)) != nil else { return }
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

  /// Stop: into the review (shorter than 600 ms records nothing).
  func stop() {
    guard phase == .recording, let take = recording else { return }
    stopCapture()
    queue.sync {}
    WKInterfaceDevice.current().play(.stop)
    do {
      let result = try take.finish()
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

  // MARK: the review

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

  /// Discard: the recording's folder goes (nothing of it stays), from a recording or the review.
  func discard() {
    if phase == .recording { stopCapture() }
    abandon()
    phase = .idle
  }

  /// Send: `deliver` takes the WebM, its length and its bars to the worklet; then the folder goes,
  /// sent or not.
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
  /// The gallery's bars for a review it draws (nothing was recorded)
  var sampleWaveform: [Int]?
  #endif
}
