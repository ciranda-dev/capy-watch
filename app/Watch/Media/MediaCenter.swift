import AVFoundation
import Foundation
import Observation
import WatchKit

@MainActor
@Observable
final class MediaCenter {
  static let shared = MediaCenter()

  struct Key: Hashable {
    var room: String
    var message: String
    var part: Int = 0
  }

  enum Failure: Hashable {
    case unavailable
    case couldntDownload
    case cantPlay
    case waitingForKey
    case tooLong
    case tooBig
  }

  enum Phase: Hashable {
    case idle
    case downloading(Double)
    case ready
    case playing
    case paused
    case failed(Failure)
  }

  private(set) var phases: [Key: Phase] = [:]
  private(set) var positions: [Key: Double] = [:]
  private(set) var photos: [Key: URL] = [:]
  private(set) var cached: Set<Key> = []

  var fetchPhoto: ((Key) async throws -> URL?)?
  var fetchVoice: ((Key) async throws -> Data?)?

  private var downloads: [Key: Task<Void, Never>] = [:]
  private var voices: [Key: URL] = [:]
  private var player: AVAudioPlayer?
  private var playing: Key?
  private var ticker: Timer?

  func phase(_ key: Key) -> Phase { phases[key] ?? .idle }
  func position(_ key: Key) -> Double { positions[key] ?? 0 }

  #if DEBUG
  /// For the gallery's screenshots only.
  func show(_ key: Key, _ phase: Phase, position: Double = 0, length: Double? = nil) {
    phases[key] = phase
    positions[key] = position
  }

  func showPhoto(_ key: Key, _ url: URL) {
    photos[key] = url
    phases[key] = .ready
  }
  #endif

  func tapVoice(_ key: Key) {
    switch phase(key) {
    case .downloading: cancel(key)
    case .playing: pause()
    case .paused, .ready: play(key)
    default: downloadVoice(key)
    }
  }

  func seek(_ key: Key, by seconds: Double) {
    guard playing == key, let player else { return }
    player.currentTime = min(max(0, player.currentTime + seconds), player.duration)
    positions[key] = player.currentTime
  }

  func pause() {
    guard let key = playing, phase(key) == .playing else { return }
    player?.pause()
    ticker?.invalidate()
    phases[key] = .paused
  }

  private func downloadVoice(_ key: Key) {
    guard downloads[key] == nil, let fetchVoice else { return }
    phases[key] = .downloading(0)
    downloads[key] = Task { [weak self] in
      let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(key.message).caf")
      var failure: Failure? = .couldntDownload
      if let webm = try? await fetchVoice(key) {
        do {
          _ = try await Task.detached { try OpusDecoder.decodeToFile(webm, to: url) }.value
          failure = nil
        } catch {
          failure = error as? VoiceCodecError == .tooLong ? .tooLong : .cantPlay
        }
      }
      guard let self, !Task.isCancelled else { return }
      self.downloads[key] = nil
      if let failure {
        self.phases[key] = .failed(failure)
        WKInterfaceDevice.current().play(.failure)
        return
      }
      self.voices[key] = url
      self.cached.insert(key)
      self.play(key)
    }
  }

  private func play(_ key: Key) {
    if playing != key {
      stop()
      do {
        guard let url = voices[key] else { return }
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playback, mode: .default, policy: .default, options: [])
        try session.setActive(true)
        player = try AVAudioPlayer(contentsOf: url)
        playing = key
      } catch {
        phases[key] = .failed(.cantPlay)
        return
      }
    }
    guard player?.play() == true else {
      phases[key] = .failed(.cantPlay)
      return
    }
    phases[key] = .playing
    ticker = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
      Task { @MainActor in self?.tick() }
    }
  }

  private func tick() {
    guard let key = playing, let player, phase(key) == .playing else { return }
    if player.isPlaying {
      positions[key] = player.currentTime
    } else {
      stop()
    }
  }

  private func stop() {
    ticker?.invalidate()
    player?.stop()
    player = nil
    if let key = playing {
      phases[key] = .ready
      positions[key] = 0
    }
    playing = nil
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

  func cancel(_ key: Key) {
    downloads.removeValue(forKey: key)?.cancel()
    phases[key] = .idle
  }

  func background() {
    pause()
    for (key, task) in downloads {
      task.cancel()
      phases[key] = .idle
    }
    downloads = [:]
  }

  func downloadPhoto(_ key: Key) {
    if case .downloading = phase(key) { return cancel(key) }
    guard downloads[key] == nil, let fetchPhoto else { return }
    phases[key] = .downloading(0)
    downloads[key] = Task { [weak self] in
      let url = try? await fetchPhoto(key)
      guard let self, !Task.isCancelled else { return }
      self.downloads[key] = nil
      if let url {
        self.photos[key] = url
        self.cached.insert(key)
        self.phases[key] = .ready
        WKInterfaceDevice.current().play(.click)
      } else {
        self.phases[key] = .failed(.couldntDownload)
        WKInterfaceDevice.current().play(.failure)
      }
    }
  }

  func photo(_ key: Key) -> URL? { photos[key] }
}
