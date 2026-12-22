import SwiftUI

struct LicensesScreen: View {
  @Environment(\.theme) private var theme
  @State private var parts: [String] = []

  var body: some View {
    let p = theme.palette
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 6) {
        ForEach(parts.indices, id: \.self) { i in
          Text(verbatim: parts[i]).font(Type.meta).foregroundStyle(p.text3)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
      }
      .padding(.horizontal, 4)
    }
    .background(p.bg)
    .navigationTitle(Text("Open-source licenses"))
    .task {
      // tools/notices.js writes it from the bundles and notices/
      let url = Bundle.main.url(forResource: "Notices", withExtension: "txt")
      parts = url.flatMap { try? String(contentsOf: $0, encoding: .utf8) }?.components(separatedBy: "\n\n") ?? []
    }
  }
}
