import SwiftUI

// Welcome and "Link to my account": the watch shows the code, the words device
// types it. One screen for every state of the link, so the capybara, the code and the lines
// below it stay where they are while the state changes under them
struct LinkScreen: View {
  let state: LinkState
  var onStart: () -> Void = {}
  var onCancel: () -> Void = {}
  var onNewCode: () -> Void = {}
  var onOpenRooms: () -> Void = {}
  @Environment(\.theme) private var theme

  var body: some View {
    let p = theme.palette
    ScrollView {
      VStack(spacing: 10) {
        switch state {
        case .idle:
          CapyOverPuddle(size: 64)
          Text(verbatim: "Capy").font(Type.brand).foregroundStyle(p.text)
          Text("Your rooms, on your wrist. Read what people wrote and reply.")
            .font(Type.small).foregroundStyle(p.text2).multilineTextAlignment(.center)
          CapyButton("Link to my account", kind: .primary, icon: .link, action: onStart)
          Text("Messages are opened on this watch. Nothing of your account comes here before you accept on a device that has it.")
            .font(Type.meta).foregroundStyle(p.text4).multilineTextAlignment(.center)

        case .requesting:
          CapyOverPuddle(size: 56)
          Text("Link to my account").font(Type.title).foregroundStyle(p.text)
          HStack(spacing: 6) {
            ProgressView().controlSize(.small)
            Text("Getting a code…").font(Type.small).foregroundStyle(p.text3)
          }
          .padding(.top, 4)
          CapyButton("Cancel", kind: .quiet, action: onCancel)

        case .waiting(let code, let expires, let step):
          waiting(code: code, expires: expires, note: nil, step: step)

        case .wrongCode(let code, let expires):
          waiting(code: code, expires: expires, note: "Someone tried a wrong code. Here is a new one.", step: .code)

        case .confirm(let watch, let on, let expires):
          CapyMark(size: 44)
          Text("Code matched").font(Type.title).foregroundStyle(p.text)
          CapyCard(tone: .success) {
            HStack(alignment: .top, spacing: 6) {
              CapyIcon(.check, size: 14).foregroundStyle(p.success)
              Text("On \(on), accept \(watch).").font(Type.small).foregroundStyle(p.text)
            }
          }
          .accessibilityElement(children: .ignore)
          .accessibilityLabel(Text("On \(Self.spokenDevice(on)), accept \(Self.spokenDevice(watch))."))
          countdown(expires)
          Text("Nothing of your account comes here before you accept.")
            .font(Type.meta).foregroundStyle(p.text4).multilineTextAlignment(.center)
          CapyButton("Cancel", kind: .quiet, action: onCancel)

        case .expired:
          CapyOverPuddle(size: 56)
          Text("The code expired").font(Type.title).foregroundStyle(p.text)
          Text("A code is good for 10 minutes. Nothing was linked.")
            .font(Type.small).foregroundStyle(p.text3).multilineTextAlignment(.center)
          CapyButton("New code", kind: .primary, icon: .refresh, action: onNewCode)
          CapyButton("Cancel", kind: .quiet, action: onCancel)

        case .accepted(let soFar, let total):
          CapyOverPuddle(size: 56)
          Text("Accepted").font(Type.title).foregroundStyle(p.text)
          CapyCard(tone: .success) {
            VStack(alignment: .leading, spacing: 6) {
              HStack(spacing: 6) {
                CapyIcon(.check, size: 14).foregroundStyle(p.success)
                Text("Your rooms are coming over").font(Type.smallStrong).foregroundStyle(p.text)
              }
              if let total, total > 0 {
                ProgressView(value: Double(min(soFar, total)), total: Double(total)).tint(p.success)
                Text("\(soFar) of \(total) rooms").font(Type.meta).foregroundStyle(p.text3)
              } else if soFar > 0 {
                HStack(spacing: 6) {
                  // its own size: a ProgressView in a row takes the row's width on watchOS
                  ProgressView().controlSize(.mini).fixedSize()
                  Text("\(soFar) rooms so far").font(Type.meta).foregroundStyle(p.text3)
                }
              } else {
                HStack(spacing: 6) {
                  // its own size: a ProgressView in a row takes the row's width on watchOS
                  ProgressView().controlSize(.mini).fixedSize()
                  Text("Getting your rooms…").font(Type.meta).foregroundStyle(p.text3)
                }
              }
            }
          }

        case .adding(let rooms):
          CapyOverPuddle(size: 56)
          Text("Accepted").font(Type.title).foregroundStyle(p.text)
          CapyCard(tone: .success) {
            VStack(alignment: .leading, spacing: 6) {
              HStack(spacing: 6) {
                CapyIcon(.check, size: 14).foregroundStyle(p.success)
                Text("Your rooms are here").font(Type.smallStrong).foregroundStyle(p.text)
              }
              HStack(spacing: 6) {
                ProgressView().controlSize(.mini).fixedSize()
                Text("Adding this watch to \(rooms) rooms…").font(Type.meta).foregroundStyle(p.text3)
                Spacer(minLength: 0)
              }
            }
          }

        case .done(let label):
          CapyOverPuddle(size: 64)
          Text("You're in").font(Type.title).foregroundStyle(p.text)
          Text("This watch is on your account as \(label). You can remove it from any of your devices.")
            .font(Type.small).foregroundStyle(p.text3).multilineTextAlignment(.center)
          CapyButton("Open my rooms", kind: .primary, action: onOpenRooms)

        case .noGateway:
          CapyOverPuddle(size: 56)
          Text("Can't link from this copy").font(Type.title).foregroundStyle(p.text)
            .multilineTextAlignment(.center)
          CapyCard(tone: .warning) {
            HStack(alignment: .top, spacing: 6) {
              CapyIcon(.alert, size: 14).foregroundStyle(p.warning)
              Text("This copy of Capy has no gateway set, so it can't reach your other devices. Nothing was sent.")
                .font(Type.small).foregroundStyle(p.text)
            }
          }
          CapyButton("Cancel", kind: .quiet, action: onCancel)

        case .failed(let reason):
          CapyOverPuddle(size: 56)
          Text("Couldn't link").font(Type.title).foregroundStyle(p.text)
          CapyCard(tone: .danger) {
            HStack(alignment: .top, spacing: 6) {
              CapyIcon(.alert, size: 14).foregroundStyle(p.danger)
              Text(verbatim: reason).font(Type.small).foregroundStyle(p.text)
            }
          }
          CapyButton("Try again", kind: .primary, icon: .refresh, action: onNewCode)
          CapyButton("Cancel", kind: .quiet, action: onCancel)
        }
      }
      .padding(.horizontal, 4)
      .padding(.bottom, 8)
    }
    .background(p.bg)
    // The first screen names Capy itself, under the capybara; the others in the title
    .navigationTitle(Text(verbatim: state == .idle ? "" : "Capy"))
    .navigationBarTitleDisplayMode(.inline)
  }

  @ViewBuilder private func waiting(code: LinkCode, expires: Date, note: LocalizedStringKey?, step: LinkStep) -> some View {
    let p = theme.palette
    CapyMark(size: 44)
    if let note {
      CapyCard(tone: .warning) {
        HStack(alignment: .top, spacing: 6) {
          CapyIcon(.alert, size: 14).foregroundStyle(p.warning)
          Text(note).font(Type.small).foregroundStyle(p.text)
        }
      }
    }
    // The code, in JetBrains Mono, one line while it fits (every watch at the default size)
    Text(verbatim: code.display)
      .font(Type.code)
      .foregroundStyle(p.text)
      .lineLimit(1)
      .minimumScaleFactor(0.7)
      .environment(\.layoutDirection, .leftToRight)
      .padding(.horizontal, 10)
      .padding(.vertical, 8)
      .frame(maxWidth: .infinity)
      .background(p.surface, in: RoundedRectangle(cornerRadius: Theme.Radius.md))
      .overlay(RoundedRectangle(cornerRadius: Theme.Radius.md).strokeBorder(p.accentBorder, lineWidth: 1))
      .accessibilityLabel(Text(verbatim: code.spoken))
    countdown(expires)
    VStack(spacing: 4) {
      ProgressView().controlSize(.mini)
      Group {
        switch step {
        case .code: Text("Waiting for your other device")
        case .checking: Text("Checking the code…")
        case .matched: Text("Code matched")
        }
      }
      .font(Type.smallStrong).foregroundStyle(p.text2)
      .multilineTextAlignment(.center)
    }
    .padding(.top, 2)
    Text("On it: Settings → Devices → Add a device → Apple Watch, and type the code.")
      .font(Type.meta).foregroundStyle(p.text4).multilineTextAlignment(.center)
    CapyButton("Cancel", kind: .quiet, action: onCancel)
  }

  // The minutes left of the link's code, on this watch's clock
  @ViewBuilder private func countdown(_ expires: Date) -> some View {
    let p = theme.palette
    TimelineView(.periodic(from: .now, by: 1)) { context in
      HStack(spacing: 4) {
        CapyIcon(.clock, size: 12)
        Text(verbatim: When.left(until: expires, now: context.date)).font(Type.monoSmall)
        Text("left").font(Type.meta)
      }
      .foregroundStyle(expires.timeIntervalSince(context.date) < 60 ? p.warning : p.text4)
    }
  }

  // "Mac · i1hp55" read as "Mac, i 1 h p 5 5": the device's code one character at a time
  static func spokenDevice(_ label: String) -> String {
    let parts = label.components(separatedBy: " \u{00B7} ")
    guard parts.count == 2 else { return label }
    return parts[0] + ", " + LinkCode.spell(parts[1])
  }
}
