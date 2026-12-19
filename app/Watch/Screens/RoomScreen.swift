import SwiftUI

// A room: its messages as bubbles, grouped by day with a pill, one nickname and #tag over each
// run of someone else's, the NEW MESSAGES line where the unread start, and under it the reply:
// a text-input button that opens the watch's own input (dictation, scribble, emoji), then the
// draft with Send. A message sent from here shows Sending…, then Sent or Seen, Not sent yet, or
// Not sent · Retry
struct RoomScreen: View {
  let room: RoomRow
  let messages: [MessageRow]
  var firstUnread: String? = nil // the id the NEW MESSAGES line goes before
  var focus: ReplyFocus? = nil // opened from a notification: the reply in view, a failed reply's words back
  var onSend: (String) -> Void = { _ in }
  var onRetry: (MessageRow) -> Void = { _ in }
  var onFocused: () -> Void = {}
  // a voice message: the mic beside Reply, tap to start, tap to stop
  var onRecord: (VoiceRecorder) -> Void = { _ in }
  var onSendVoice: (VoiceRecorder) -> Void = { _ in }
  // the history: older pages on their way, and the older messages on a tap
  var updating = false
  var onOlder: () -> Void = {}
  @Environment(\.theme) private var theme
  @Environment(\.scenePhase) private var scenePhase
  @Environment(MediaCenter.self) private var center
  @State private var draft = ""
  @State private var recorder = VoiceRecorder()
  @State private var recording = false
  @State private var photo: PhotoOpen?

  struct PhotoOpen: Hashable, Identifiable {
    let key: MediaCenter.Key
    let row: PhotoRow
    var id: MediaCenter.Key { key }
  }
  @State private var focused = false // the reply was brought into view: the NEW MESSAGES line doesn't take it back
  @State private var shownAt = Date() // while the room opens, rows that come in keep it at its newest

  var body: some View {
    let p = theme.palette
    ScrollViewReader { reader in
      ScrollView {
        LazyVStack(spacing: 4) {
          if messages.isEmpty {
            EmptyRoom(name: room.name).padding(.top, 10)
          }
          if room.hasOlder {
            Button(action: onOlder) {
              Text("Older messages").font(Type.buttonSm).foregroundStyle(p.text2)
                .frame(maxWidth: .infinity, minHeight: 30)
            }
            .buttonStyle(CapyButtonStyle(kind: .secondary))
            .padding(.bottom, 4)
          } else if updating && !messages.isEmpty {
            UpdatingNote().padding(.bottom, 2)
          }
          ForEach(Array(messages.enumerated()), id: \.element.id) { i, m in
            let prev = i > 0 ? messages[i - 1] : nil
            let next = i + 1 < messages.count ? messages[i + 1] : nil
            // the start of the room's history is over the first day, not one of its own
            let newDay = prev == nil || Self.isStart(prev?.line) || !When.sameDay(prev!.at, m.at)
            let newGroup = newDay || prev?.author != m.author || prev?.mine != m.mine
            let last = next == nil || next!.author != m.author || !When.sameDay(next!.at, m.at)
            if newDay, !Self.isStart(m.line) { DayPill(text: When.day(m.at)).padding(.vertical, 4) }
            if m.id == firstUnread { NewMessagesLine() }
            if let line = m.line {
              HistoryLine(line: line, at: m.at).id(m.id)
            } else {
            if (newGroup || prev?.line != nil) && !m.mine {
              HStack(spacing: 5) {
                CapyAvatar(name: m.author.name, look: m.author.look, photo: m.author.photo, size: 16)
                Text(verbatim: m.author.name)
                  .font(Type.metaStrong)
                  .foregroundStyle(p.lookText[((m.author.look % 5) + 5) % 5])
                  .lineLimit(1)
                Text(verbatim: m.author.tag).font(Type.monoSmall).foregroundStyle(p.text4)
                Spacer()
              }
              .padding(.top, 4)
              .padding(.horizontal, 2)
            }
            CapyBubble(
              message: m, lastOfGroup: last, onRetry: m.send == .failed ? { onRetry(m) } : nil, roomId: room.id,
              onPhoto: { i in
                if case .photos(let list) = m.media, list.indices.contains(i) {
                  photo = PhotoOpen(key: .init(room: room.id, message: m.id, part: list[i].index), row: list[i])
                }
              })
              .privacySensitive()
              .id(m.id)
              .padding(.leading, m.mine ? 18 : 0)
              .padding(.trailing, m.mine ? 0 : 18)
            if !m.reactions.isEmpty {
              ReactionsRow(reactions: m.reactions, mine: m.mine)
            }
            }
          }
          composer
            .id("composer")
            .padding(.top, 8)
        }
        .padding(.horizontal, 2)
      }
      .background(p.bg)
      // A room opens at its newest message, or at its NEW MESSAGES line, as on the desktop
      .defaultScrollAnchor(.bottom)
      // and stays there while its rows come in as it opens (read from the disk, the history's
      // pages, the live read): for its first seconds only, never once someone reads
      .onChange(of: messages.last?.id) { _, _ in
        guard focus == nil, firstUnread == nil, Date().timeIntervalSince(shownAt) < 3 else { return }
        reader.scrollTo("composer", anchor: .bottom)
      }
      .onAppear { shownAt = Date() }
      .task(id: focus?.id) {
        // from a notification: the reply comes into view (watchOS opens its text input only on a
        // tap: TextFieldLink has no way to open it from code), with a failed reply's words back
        if let focus {
          if let words = focus.draft, !words.isEmpty { draft = words }
          try? await Task.sleep(for: .milliseconds(50))
          withAnimation { reader.scrollTo("composer", anchor: .bottom) }
          focused = true
          onFocused()
          return
        }
        guard !focused else { return }
        try? await Task.sleep(for: .milliseconds(50))
        if let target = firstUnread {
          reader.scrollTo(target, anchor: .top)
        } else {
          // its newest and the reply (a lazy stack anchored at the bottom may still open above them)
          reader.scrollTo("composer", anchor: .bottom)
        }
      }
    }
    .navigationTitle(Text(verbatim: room.name))
    .navigationBarTitleDisplayMode(.inline)
    .navigationDestination(item: $photo) { open in PhotoScreen(key: open.key, photo: open.row) }
    .fullScreenCover(isPresented: $recording) {
      NavigationStack {
        VoiceRecordScreen(
          recorder: recorder, onStart: { onRecord(recorder) },
          onSend: { onSendVoice(recorder) }, onClose: { recording = false })
      }
      .onChange(of: recorder.phase) { _, phase in
        if phase == .idle { recording = false }
      }
    }
    // the wrist down long enough, the crown, a call: a recording stops into its review, never
    // sent and never thrown away
    .onChange(of: scenePhase) { _, phase in
      if phase != .active { recorder.stop() }
    }
  }

  // The reply: a TextFieldLink is the watch's text-input button (the system's own sheet with
  // dictation, scribble and emoji). Its words are the notification's Reply action's words
  @ViewBuilder private var composer: some View {
    let p = theme.palette
    if draft.isEmpty {
      HStack(spacing: 6) {
        TextFieldLink(prompt: Text("Message")) {
          HStack(spacing: 8) {
            CapyIcon(.reply, size: 16).mirrored()
            Text("Reply").font(Type.button)
          }
          .padding(.horizontal, 14)
          .frame(maxWidth: .infinity, minHeight: 40)
        } onSubmit: { text in
          draft = text.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        .buttonStyle(CapyButtonStyle(kind: .secondary))
        CapyIconButton(icon: .mic, label: "Record a voice message", size: 40) {
          center.pause()
          recording = true
          onRecord(recorder)
        }
      }
    } else {
      VStack(spacing: 6) {
        Text(verbatim: draft)
          .font(Type.body)
          .foregroundStyle(p.text)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(8)
          .background(p.panel, in: RoundedRectangle(cornerRadius: Theme.Radius.md))
          .overlay(RoundedRectangle(cornerRadius: Theme.Radius.md).strokeBorder(p.accent, lineWidth: 1))
        HStack(spacing: 6) {
          CapyIconButton(icon: .x, label: "Discard", size: 40) { draft = "" }
          CapyButton("Send", kind: .primary, icon: .send) {
            let text = draft
            draft = ""
            onSend(text)
          }
        }
      }
    }
  }
}

extension RoomScreen {
  static func isStart(_ line: LineRow?) -> Bool {
    if case .start = line { return true }
    return false
  }
}

// A room with nothing in it yet (chat.css .empty-room): the capybara over its puddle, the room's
// name and a line
struct EmptyRoom: View {
  let name: String
  @Environment(\.theme) private var theme
  var body: some View {
    VStack(spacing: 4) {
      CapyOverPuddle(size: 48)
      Text(verbatim: name).font(Type.heading).foregroundStyle(theme.palette.text)
      Text("Nothing here yet. What you send shows in the room.")
        .font(Type.small).foregroundStyle(theme.palette.text3).multilineTextAlignment(.center)
    }
    .padding(.horizontal, 6)
  }
}
