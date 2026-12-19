import SwiftUI

// Recording and its review on one screen, so nothing jumps between them:
// - recording: a red dot and "Recording", the time in mono, the live level as the newest bars,
//   "0:10 left" from 50 s; Stop the one primary, the bin (Discard) quiet beside it;
// - review: play and pause, the 48 bars with the played part in the accent, the length; the bin
//   and Send. Discard asks nothing.
// The recorder is the view's state: the screen draws its phase and calls it, nothing more.
struct VoiceRecordScreen: View {
  @Bindable var recorder: VoiceRecorder
  var onStart: () -> Void = {}
  var onSend: () -> Void = {}
  var onClose: () -> Void = {}
  @Environment(\.theme) private var theme

  var body: some View {
    let p = theme.palette
    ScrollView {
      VStack(spacing: 10) {
        switch recorder.phase {
        case .recording: recording
        case .review, .sending: review
        case .denied: denied
        case .failed:
          CapyCard(tone: .danger) { Text("Couldn't record").font(Type.small) }
          CapyButton("Try again", kind: .primary, icon: .mic) { onStart() }
        case .idle, .asking:
          ProgressView().padding(.top, 20)
          Text("Voice message").font(Type.small).foregroundStyle(p.text3)
        }
      }
      .padding(.horizontal, 4)
    }
    .background(p.bg)
    .navigationTitle(Text("Voice message"))
    .navigationBarTitleDisplayMode(.inline)
  }

  @ViewBuilder private var recording: some View {
    let p = theme.palette
    let left = VoiceRecorder.limitMs - recorder.elapsed
    HStack(spacing: 6) {
      Circle().fill(p.danger).frame(width: 9, height: 9)
      Text("Recording").font(Type.smallStrong).foregroundStyle(p.text)
      Spacer()
    }
    Text(verbatim: When.clock(ms: recorder.elapsed))
      .font(Type.code)
      .foregroundStyle(p.text)
      .monospacedDigit()
      .frame(maxWidth: .infinity, alignment: .center)
    VoiceBars(waveform: recorder.levels.map { Int(($0 * 100).rounded()) }, played: 1, height: 28, count: 24)
      .privacySensitive()
    if recorder.elapsed >= VoiceRecorder.warnFromMs {
      Text("\(When.clock(ms: left)) left").font(Type.smallStrong).foregroundStyle(p.warning)
    }
    HStack(spacing: 6) {
      CapyIconButton(icon: .trash, label: "Delete recording", kind: .quiet, size: 40) { recorder.discard(); onClose() }
      CapyButton("Stop", kind: .primary, icon: .stop) { recorder.stop() }
        .accessibilityLabel(Text("Stop recording"))
    }
    .accessibilityElement(children: .contain)
    .accessibilityValue(
      Text("Recording") + Text(verbatim: ", \(When.clock(ms: recorder.elapsed)), ") + Text("\(max(0, left) / 1000) seconds left"))
  }

  @ViewBuilder private var review: some View {
    let p = theme.palette
    HStack(spacing: 8) {
      Button { recorder.togglePlayback() } label: {
        ZStack {
          Circle().fill(p.accent)
          CapyIcon(recorder.reviewPlaying ? .pause : .playFilled, size: 15).foregroundStyle(p.onAccent)
            .offset(x: recorder.reviewPlaying ? 0 : 1)
        }
        .frame(width: 34, height: 34)
      }
      .buttonStyle(.plain)
      .accessibilityLabel(Text(recorder.reviewPlaying ? "Pause recording" : "Play recording"))
      VStack(alignment: .leading, spacing: 3) {
        VoiceBars(waveform: recorder.waveform, played: recorder.reviewPosition, height: 22)
        Text(verbatim: When.clock(ms: recorder.elapsed)).font(Type.monoSmall).foregroundStyle(p.text4)
      }
    }
    .padding(10)
    .background(p.surfaceRaised, in: RoundedRectangle(cornerRadius: Theme.Radius.bubble))
    .overlay(RoundedRectangle(cornerRadius: Theme.Radius.bubble).strokeBorder(p.border, lineWidth: 1))
    if recorder.reachedLimit {
      Text("Voice messages from the watch are up to 1 minute")
        .font(Type.small).foregroundStyle(p.text3).multilineTextAlignment(.center)
    }
    HStack(spacing: 6) {
      CapyIconButton(icon: .trash, label: "Delete recording", kind: .quiet, size: 40, disabled: recorder.phase == .sending) {
        recorder.discard()
        onClose()
      }
      CapyButton("Send", kind: .primary, icon: .send, busy: recorder.phase == .sending) { onSend() }
        .accessibilityLabel(Text("Send voice message"))
    }
  }

  @ViewBuilder private var denied: some View {
    let p = theme.palette
    CapyIcon(.mic, size: 26).foregroundStyle(p.text3).padding(.top, 6)
    Text("Allow the microphone in Settings → Privacy & Security → Microphone")
      .font(Type.small).foregroundStyle(p.text2).multilineTextAlignment(.center)
    CapyButton("Close", kind: .quiet) { onClose() }
  }
}

// A photo full screen: Download with its size (nothing comes before the tap), a ring with
// the percent, then the picture fitted, never decoded at its full size; a double tap for 2×
struct PhotoScreen: View {
  let key: MediaCenter.Key
  let photo: PhotoRow
  @Environment(\.theme) private var theme
  @Environment(MediaCenter.self) private var center
  @State private var zoomed = false
  @State private var image: CGImage?

  var body: some View {
    let p = theme.palette
    let phase = center.phase(key)
    ScrollView(image != nil && zoomed ? [.horizontal, .vertical] : .vertical) {
      Group {
        if let image {
          Image(decorative: image, scale: 2)
            .resizable()
            .aspectRatio(contentMode: .fit)
            .frame(width: zoomed ? 360 : nil)
            .frame(maxWidth: zoomed ? nil : .infinity)
            .onTapGesture(count: 2) { withAnimation { zoomed.toggle() } }
            .accessibilityLabel(Text("Photo"))
            .privacySensitive()
        } else {
          VStack(spacing: 10) {
            if let preview = photo.preview, let small = Previews.image(preview) {
              Image(decorative: small, scale: 2).resizable().aspectRatio(contentMode: .fit)
                .clipShape(RoundedRectangle(cornerRadius: 12))
                .frame(maxWidth: .infinity, maxHeight: 96)
                .privacySensitive()
            } else {
              CapyIcon(.image, size: 30).foregroundStyle(p.text3).padding(.top, 8)
            }
            switch phase {
            case .downloading(let f):
              HStack(spacing: 8) {
                ZStack {
                  Circle().stroke(p.surface2, lineWidth: 3)
                  Circle().trim(from: 0, to: max(0.03, f)).stroke(p.accent, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                }
                .frame(width: 22, height: 22)
                Text("Downloading · \(Int((f * 100).rounded()))%").font(Type.small).foregroundStyle(p.text2)
              }
              CapyButton("Cancel", kind: .quiet) { center.cancel(key) }
            case .failed(let why):
              Text(why == .unavailable ? "No device connected to you has it yet" : "Couldn't download")
                .font(Type.small).foregroundStyle(p.text2).multilineTextAlignment(.center)
              CapyButton("Try again", kind: .primary, icon: .refresh) { center.downloadPhoto(key) }
            default:
              if photo.fetchable {
                CapyButton("Download · \(photo.size.map(When.size) ?? "")", kind: .primary, icon: .download) { center.downloadPhoto(key) }
              } else {
                Text("Opens on your phone or computer").font(Type.small).foregroundStyle(p.text3).multilineTextAlignment(.center)
              }
            }
          }
          .padding(.horizontal, 4)
        }
      }
    }
    .background(p.bg)
    .navigationTitle(Text("Photo"))
    .navigationBarTitleDisplayMode(.inline)
    .task(id: center.photo(key)) {
      guard let url = center.photo(key) else { return }
      image = await Task.detached { WatchImage.decodeFile(url) }.value
    }
  }
}
