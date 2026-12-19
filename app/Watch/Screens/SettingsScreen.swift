import SwiftUI

// Settings: the language (four, with the desktop's flags), notifications when they couldn't be set
// up, what the watch keeps (one line of the truth), the way out (Remove this watch from my account, which erases what it kept), and
// About. Capy's own rows, so it reads as Capy and not as the watch's Settings app
struct SettingsScreen: View {
  var language: Language? // nil: match the watch
  var version: String
  var linked: Bool
  var pushFailed = false
  var onLanguage: (Language?) -> Void = { _ in }
  var onRemove: () -> Void = {}
  @Environment(\.theme) private var theme
  @State private var confirming = false

  var body: some View {
    let p = theme.palette
    ScrollView {
      VStack(spacing: 6) {
        SectionHead(text: "Language")
        NavigationLink {
          LanguageScreen(language: language, onPick: onLanguage)
        } label: {
          HStack(spacing: 8) {
            if let language { Flag(language: language, size: 20) } else {
              CapyIcon(.globe, size: 16).foregroundStyle(p.text3)
            }
            Text(language?.nativeName ?? String(localized: "Match my watch")).font(Type.bodyStrong).foregroundStyle(p.text)
            Spacer()
            CapyIcon(.chevronRight, size: 14).foregroundStyle(p.text4).mirrored()
          }
          .padding(.horizontal, 10).padding(.vertical, 8)
        }
        .buttonStyle(RowStyle())

        if pushFailed {
          SectionHead(text: "Notifications")
          CapyCard(tone: .warning) {
            HStack(alignment: .top, spacing: 8) {
              CapyIcon(.alert, size: 16).foregroundStyle(p.warning)
              VStack(alignment: .leading, spacing: 2) {
                Text("Notifications aren't set up").font(Type.smallStrong).foregroundStyle(p.text)
                Text("Capy couldn't register this watch for them. It tries again the next time it opens.")
                  .font(Type.meta).foregroundStyle(p.text3)
              }
            }
          }
        }

        SectionHead(text: "Privacy")
        CapyCard {
          HStack(alignment: .top, spacing: 8) {
            CapyIcon(.shield, size: 16).foregroundStyle(p.success)
            VStack(alignment: .leading, spacing: 2) {
              Text("Messages are opened on this watch").font(Type.smallStrong).foregroundStyle(p.text)
              Text("Capy's gateway and Apple's push only ever carry them sealed. Nothing of what you read or write is kept anywhere but on your devices.")
                .font(Type.meta).foregroundStyle(p.text3)
            }
          }
        }

        if linked {
          SectionHead(text: "This watch")
          CapyRow(icon: .watch, "Remove this watch from my account", danger: true) { confirming = true }
        }

        SectionHead(text: "About")
        CapyCard {
          VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
              CapyMark(size: 24)
              VStack(alignment: .leading, spacing: 0) {
                Text("Capy for Apple Watch").font(Type.smallStrong).foregroundStyle(p.text)
                Text("Version \(version) · Beta").font(Type.meta).foregroundStyle(p.text4)
              }
            }
            Text("Private rooms by Ciranda. No accounts, no server reads the rooms.")
              .font(Type.meta).foregroundStyle(p.text3)
            Text("Figtree, JetBrains Mono and Noto Sans Arabic, SIL Open Font License 1.1.")
              .font(Type.meta).foregroundStyle(p.text4)
            Text("libwebp, Google, BSD 3-Clause License.")
              .font(Type.meta).foregroundStyle(p.text4)
            Text("Bare, Holepunch, Apache License 2.0; QuickJS-NG, MIT License.")
              .font(Type.meta).foregroundStyle(p.text4)
          }
        }
      }
      .padding(.horizontal, 2)
      .padding(.bottom, 8)
    }
    .background(p.bg)
    .navigationTitle(Text("Settings"))
    .navigationDestination(isPresented: $confirming) {
      RemoveWatchScreen(onRemove: { confirming = false; onRemove() }, onCancel: { confirming = false })
    }
  }
}

struct LanguageScreen: View {
  var language: Language?
  var onPick: (Language?) -> Void
  @Environment(\.theme) private var theme
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    let p = theme.palette
    ScrollView {
      VStack(spacing: 4) {
        row(nil, name: String(localized: "Match my watch"), icon: true)
        ForEach(Language.allCases) { lang in
          row(lang, name: lang.nativeName, icon: false)
        }
      }
      .padding(.horizontal, 2)
    }
    .background(p.bg)
    .navigationTitle(Text("Language"))
  }

  private func row(_ lang: Language?, name: String, icon: Bool) -> some View {
    let p = theme.palette
    let on = lang == language
    return Button {
      onPick(lang)
      dismiss()
    } label: {
      HStack(spacing: 8) {
        if let lang { Flag(language: lang, size: 22) } else {
          CapyIcon(.globe, size: 16).foregroundStyle(p.text3).frame(width: 22)
        }
        Text(verbatim: name).font(Type.bodyStrong).foregroundStyle(p.text)
          .environment(\.layoutDirection, lang?.isRTL == true ? .rightToLeft : .leftToRight)
        Spacer()
        if on { CapyIcon(.check, size: 14).foregroundStyle(p.accent) }
      }
      .padding(.horizontal, 10).padding(.vertical, 8)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .buttonStyle(RowStyle())
    .accessibilityAddTraits(on ? .isSelected : [])
  }
}

// The confirm, which says what really happens: this watch leaves the account and erases what
// it kept; nothing is deleted anywhere else
struct RemoveWatchScreen: View {
  var onRemove: () -> Void
  var onCancel: () -> Void
  @Environment(\.theme) private var theme

  var body: some View {
    let p = theme.palette
    ScrollView {
      VStack(spacing: 8) {
        CapyIcon(.watch, size: 28).foregroundStyle(p.danger)
        Text("Remove this watch?").font(Type.title).foregroundStyle(p.text).multilineTextAlignment(.center)
        CapyCard(tone: .danger) {
          Text("It leaves your account and erases what it kept here: the rooms' keys and the messages it opened. Your other devices keep everything. To use Capy on it again, link it again.")
            .font(Type.small).foregroundStyle(p.text)
        }
        CapyButton("Remove and erase", kind: .danger, icon: .trash, action: onRemove)
        CapyButton("Cancel", kind: .quiet, action: onCancel)
      }
      .padding(.horizontal, 2)
    }
    .background(p.bg)
    .navigationTitle(Text("This watch"))
  }
}
