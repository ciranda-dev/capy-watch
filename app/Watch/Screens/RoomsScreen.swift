import SwiftUI

// The room list (the desktop's sidebar, chat.css .room-row): pinned rooms first, then the rest by
// their latest activity, each with its avatar, name, last line and time as messaging apps say
// it; unread in the accent with a count, a muted room dimmed with the bell crossed. The caller
// gives the rows in order and already sorted; the screen only draws them
struct RoomsScreen: View {
  let state: RoomsState
  var connection: Connection = .ok
  var updating = false // the history's older pages on their way: a quiet line, never a spinner in the way
  var onOpen: (RoomRow) -> Void = { _ in }
  var onSettings: () -> Void = {}
  @Environment(\.theme) private var theme

  var body: some View {
    let p = theme.palette
    ScrollView {
      LazyVStack(spacing: 2) {
        if connection != .ok {
          ReachNote(connection: connection).padding(.bottom, 4)
        } else if updating, case .rooms = state {
          UpdatingNote().padding(.bottom, 2)
        }
        switch state {
        case .loading:
          HStack(spacing: 6) {
            ProgressView().controlSize(.small)
            Text("Opening your rooms…").font(Type.small).foregroundStyle(p.text3)
          }
          .padding(.top, 20)
        case .empty:
          StateCard(kind: .noRooms)
        case .rooms(let rows):
          ForEach(rows) { row in
            RoomRowView(row: row) { onOpen(row) }
          }
        }
      }
      .padding(.horizontal, 2)
    }
    .background(p.bg)
    .navigationTitle(Text("Rooms"))
    .toolbar {
      ToolbarItem(placement: .topBarTrailing) {
        // Capy's own round icon button (.btn--icon.btn--round), not the system's capsule
        Button(action: onSettings) {
          CapyIcon(.settings, size: 16)
            .foregroundStyle(p.text2)
            .frame(width: 30, height: 30)
            .background(p.btn2Bg, in: Circle())
            .overlay(Circle().strokeBorder(p.btn2Line, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("Settings"))
      }
    }
  }
}

struct RoomRowView: View {
  let row: RoomRow
  let action: () -> Void
  @Environment(\.theme) private var theme

  var body: some View {
    let p = theme.palette
    let unread = row.unread > 0
    Button(action: action) {
      // Two lines, as messaging apps lay a row out: the name with the time at its end, then the
      // last line with the pin, the muted bell and the count at its end, so a 40 mm watch (162
      // points wide) still shows most of a name and the whole last line
      HStack(alignment: .top, spacing: 8) {
        CapyAvatar(name: row.name, look: row.look, photo: row.photo, size: 30, dark: row.muted)
        VStack(alignment: .leading, spacing: 1) {
          HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(verbatim: row.name)
              .font(Type.rowName)
              .foregroundStyle(row.muted ? p.text3 : p.text)
              .lineLimit(1)
            Spacer(minLength: 4)
            if let at = row.at {
              Text(verbatim: When.short(at))
                .font(Type.rowTime)
                .foregroundStyle(unread && !row.muted ? p.accent : p.text4)
                .lineLimit(1)
                .fixedSize()
            }
          }
          HStack(spacing: 4) {
            PreviewLine(preview: row.preview, by: row.previewBy)
              .foregroundStyle(p.text3)
              .privacySensitive() // Always-On shows no words of anyone's
            Spacer(minLength: 4)
            if row.pinned { CapyIcon(.pin, size: 12).foregroundStyle(p.text4) }
            if row.muted && !unread { CapyIcon(.bellOff, size: 12).foregroundStyle(p.text4) }
            if unread { CapyBadge(count: row.unread, muted: row.muted) }
          }
        }
      }
      .padding(.horizontal, 5)
      .padding(.vertical, 5)
      .frame(maxWidth: .infinity, alignment: .leading)
      .contentShape(RoundedRectangle(cornerRadius: Theme.Radius.row))
    }
    .buttonStyle(RoomRowStyle())
    .accessibilityElement(children: .combine)
    .accessibilityLabel(accessibility)
  }

  private var accessibility: Text {
    var s = row.name
    if row.unread > 0 { s += ", \(row.unread) unread" }
    if row.pinned { s += ", pinned" }
    if row.muted { s += ", muted" }
    return Text(verbatim: s)
  }
}

struct RoomRowStyle: ButtonStyle {
  @Environment(\.theme) private var theme
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .background(
        configuration.isPressed ? theme.palette.surface2 : .clear,
        in: RoundedRectangle(cornerRadius: Theme.Radius.row))
  }
}

// The last line of a room (the desktop's sidebar): the words, a code chip, or the kind of thing
// it was with its icon; who wrote it first when it was someone else
struct PreviewLine: View {
  let preview: Preview
  var by: String? = nil
  @Environment(\.theme) private var theme

  var body: some View {
    HStack(spacing: 4) {
      if let by {
        Text(verbatim: "\(by):").font(Type.rowPreview).lineLimit(1).fixedSize()
      }
      switch preview {
      case .none:
        Text("No messages yet").font(Type.rowPreview).foregroundStyle(theme.palette.text4)
      case .text(let s):
        Text(verbatim: s.replacingOccurrences(of: "\n", with: " ")).font(Type.rowPreview).lineLimit(1)
      case .code(let s):
        CapyChip(text: s, kind: .code).layoutPriority(1)
      case .photo: kind(.image, "Photo")
      case .video: kind(.video, "Video")
      case .file(let name): kind(.document, LocalizedStringKey(name))
      case .voice: kind(.mic, "Voice message")
      case .videoMessage: kind(.camera, "Video message")
      case .sticker: kind(.sticker, "Sticker")
      case .deleted: Text("Message deleted").font(Type.rowPreview).italic().foregroundStyle(theme.palette.text4)
      case .call: kind(.volume, "Call")
      }
    }
    .lineLimit(1)
  }

  private func kind(_ icon: IconName, _ text: LocalizedStringKey) -> some View {
    HStack(spacing: 3) {
      CapyIcon(icon, size: 11)
      Text(text).font(Type.rowPreview).lineLimit(1)
    }
  }
}

// What the watch can reach, over the rooms (the desktop's reach card, views/chat/reach.js): one
// short sentence, never a toast
struct ReachNote: View {
  let connection: Connection
  @Environment(\.theme) private var theme

  var body: some View {
    let p = theme.palette
    CapyCard(tone: .warning, padding: 8) {
      HStack(alignment: .top, spacing: 6) {
        CapyIcon(.offline, size: 14).foregroundStyle(p.warning)
        VStack(alignment: .leading, spacing: 1) {
          Text(title).font(Type.smallStrong).foregroundStyle(p.text)
          Text("Showing what this watch kept.").font(Type.meta).foregroundStyle(p.text3)
        }
      }
    }
  }

  private var title: LocalizedStringKey {
    switch connection {
    case .noNetwork: return "Capy can't reach the network"
    case .noGateway: return "This copy of Capy has no gateway set"
    case .ok, .gatewayUnreachable: return "Capy's gateway isn't answering"
    }
  }
}
