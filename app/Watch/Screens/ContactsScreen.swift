import SwiftUI

struct ContactsScreen: View {
  let state: ContactsState
  var connection: Connection = .ok
  var onOpen: (String) -> Void = { _ in }
  @State var query = ""
  @State var phoneOnly: ContactRow? = nil
  @Environment(\.theme) private var theme

  var body: some View {
    let p = theme.palette
    ScrollView {
      LazyVStack(spacing: 2) {
        switch state {
        case .loading:
          HStack(spacing: 6) {
            ProgressView().controlSize(.small).fixedSize()
            Text("Opening your contacts…").font(Type.small).foregroundStyle(p.text3)
          }
          .padding(.top, 20)
        case .people(let rows, let requests, let reached):
          if !reached { ReachNote(connection: connection == .ok ? .gatewayUnreachable : connection).padding(.bottom, 4) }
          if requests > 0, query.isEmpty { RequestsNote(count: requests).padding(.bottom, 4) }
          let shown = query.isEmpty ? rows : rows.filter { $0.name.localizedStandardContains(query) }
          if rows.isEmpty {
            if reached { StateCard(kind: .noContacts) }
          } else if shown.isEmpty {
            Text("No one by that name").font(Type.small).foregroundStyle(p.text3).padding(.top, 12)
          }
          ForEach(shown) { row in
            ContactRowView(row: row) {
              if let room = row.room { onOpen(room) } else { phoneOnly = row }
            }
          }
        }
      }
      .padding(.horizontal, 2)
    }
    .background(p.bg)
    .navigationTitle(Text("Contacts"))
    .searchable(text: $query, prompt: Text("Search"))
    .alert(
      Text(verbatim: phoneOnly?.name ?? ""),
      isPresented: Binding(get: { phoneOnly != nil }, set: { if !$0 { phoneOnly = nil } })
    ) {
    } message: {
      Text("Start this chat on your iPhone")
    }
  }
}

struct ContactRowView: View {
  let row: ContactRow
  let action: () -> Void
  @Environment(\.theme) private var theme

  var body: some View {
    let p = theme.palette
    Button(action: action) {
      HStack(spacing: 8) {
        CapyAvatar(name: row.name, look: row.look, size: 30)
        VStack(alignment: .leading, spacing: 1) {
          Text(verbatim: row.name).font(Type.rowName).foregroundStyle(p.text).lineLimit(1)
          if let status = row.status {
            Text(verbatim: status).font(Type.rowPreview).foregroundStyle(p.text3).lineLimit(1)
          }
        }
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 5)
      .padding(.vertical, 5)
      .frame(maxWidth: .infinity, alignment: .leading)
      .contentShape(RoundedRectangle(cornerRadius: Theme.Radius.row))
    }
    .buttonStyle(RoomRowStyle())
    .accessibilityElement(children: .combine)
  }
}

struct RequestsNote: View {
  let count: Int
  @Environment(\.theme) private var theme

  var body: some View {
    let p = theme.palette
    CapyCard(padding: 8) {
      HStack(alignment: .top, spacing: 6) {
        CapyIcon(.users, size: 14).foregroundStyle(p.accent)
        VStack(alignment: .leading, spacing: 1) {
          Text("\(count) contact requests").font(Type.smallStrong).foregroundStyle(p.text)
          Text("Answer them on your iPhone").font(Type.meta).foregroundStyle(p.text3)
        }
      }
    }
    .accessibilityElement(children: .combine)
  }
}
