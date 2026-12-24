import SwiftUI

struct RoomsScreen: View {
  let state: RoomsState
  var orgs: [OrgRow] = []
  var connection: Connection = .ok
  var updating = false
  var onOpen: (RoomRow) -> Void = { _ in }
  var onContacts: () -> Void = {}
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
            ProgressView().controlSize(.small).fixedSize()
            Text("Opening your rooms…").font(Type.small).foregroundStyle(p.text3)
          }
          .padding(.top, 20)
        case .empty:
          StateCard(kind: .noRooms)
        case .rooms(let rows):
          if let groups = RoomGroup.of(rows, orgs) {
            ForEach(groups) { group in
              RoomGroupHead(org: group.org)
              if group.rows.isEmpty {
                Text("No rooms on this watch")
                  .font(Type.rowPreview)
                  .foregroundStyle(p.text4)
                  .frame(maxWidth: .infinity, alignment: .leading)
                  .padding(.horizontal, 5)
                  .padding(.vertical, 4)
              }
              ForEach(group.rows) { row in
                RoomRowView(row: row) { onOpen(row) }
              }
            }
          } else {
            ForEach(rows) { row in
              RoomRowView(row: row) { onOpen(row) }
            }
          }
        }
      }
      .padding(.horizontal, 2)
    }
    .background(p.bg)
    .navigationTitle(Text("Rooms"))
    .toolbar {
      ToolbarItem(placement: .topBarLeading) {
        Button(action: onContacts) {
          CapyIcon(.users, size: 16)
            .foregroundStyle(p.text2)
            .frame(width: 30, height: 30)
            .background(p.btn2Bg, in: Circle())
            .overlay(Circle().strokeBorder(p.btn2Line, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("Contacts"))
      }
      ToolbarItem(placement: .topBarTrailing) {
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

struct RoomGroup: Identifiable {
  var org: OrgRow?
  var rows: [RoomRow]
  var id: String { org?.id ?? "" }

  // nil with no organization: the list as it is without them
  static func of(_ rows: [RoomRow], _ orgs: [OrgRow]) -> [RoomGroup]? {
    var listed = orgs
    for org in rows.compactMap(\.org) where !listed.contains(where: { $0.id == org.id }) { listed.append(org) }
    if listed.isEmpty { return nil }
    let personal = rows.filter { $0.org == nil }
    return (personal.isEmpty ? [] : [RoomGroup(org: nil, rows: personal)])
      + listed.map { org in RoomGroup(org: org, rows: rows.filter { $0.org?.id == org.id }) }
  }
}

struct RoomGroupHead: View {
  let org: OrgRow?
  @Environment(\.theme) private var theme

  var body: some View {
    HStack(spacing: 6) {
      if let org {
        OrgMark(name: org.name)
        Text(verbatim: org.name)
      } else {
        Text("Personal")
      }
    }
    .font(Type.smallStrong)
    .foregroundStyle(theme.palette.text2)
    .lineLimit(1)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 5)
    .padding(.top, 8)
    .padding(.bottom, 2)
    .accessibilityAddTraits(.isHeader)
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
      // two lines (a shared room's host tag a third), so a 40 mm watch (162 points wide) still shows most of a name and the whole last line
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
          if let host = row.host, let org = row.org {
            OrgTag(name: host, sharedWith: org.name).padding(.top, 3)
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

  private var accessibility: Text { Text(verbatim: Self.spoken(row)) }

  static func spoken(_ row: RoomRow) -> String {
    var s = row.name
    if let org = row.org {
      s += ", " + (row.host.map { String(localized: "Room of \($0), shared with \(org.name)") } ?? org.name)
    }
    if row.unread > 0 { s += ", " + String(localized: "\(row.unread) unread") }
    if row.pinned { s += ", " + String(localized: "pinned") }
    if row.muted { s += ", " + String(localized: "muted") }
    return s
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
