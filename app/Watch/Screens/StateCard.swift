import SwiftUI

enum StateKind {
  case noRooms
  case noContacts
  case noNetwork
  case gatewayUnreachable
  case notLinked
  case didntStart
  case didntOpen
  case storeUnmoved
  case notErased
}

struct StateCard: View {
  let kind: StateKind
  var action: (() -> Void)? = nil
  var retry: (() -> Void)? = nil
  @Environment(\.theme) private var theme

  var body: some View {
    let p = theme.palette
    VStack(spacing: 6) {
      CapyOverPuddle(size: 52)
      Text(title).font(Type.heading).foregroundStyle(p.text).multilineTextAlignment(.center)
      Text(line).font(Type.small).foregroundStyle(p.text3).multilineTextAlignment(.center)
      if let retry {
        CapyButton("Try again", kind: .secondary, icon: .refresh, action: retry).padding(.top, 4)
      }
      if let action, let label = button {
        CapyButton(label, kind: buttonKind, icon: icon, action: action)
          .padding(.top, 4)
      }
    }
    .padding(.horizontal, 6)
    .padding(.top, 8)
    .frame(maxWidth: .infinity)
  }

  private var title: LocalizedStringKey {
    switch kind {
    case .noRooms: return "No rooms yet"
    case .noContacts: return "No contacts yet"
    case .noNetwork: return "Capy can't reach the network"
    case .gatewayUnreachable: return "Capy's gateway isn't answering"
    case .notLinked: return "Not linked"
    case .didntStart: return "Capy can't start"
    case .didntOpen: return "Capy didn't open"
    case .storeUnmoved: return "Capy couldn't move what it keeps"
    case .notErased: return "Couldn't remove this watch"
    }
  }

  private var line: LocalizedStringKey {
    switch kind {
    case .noRooms: return "Create a room or join one on your phone or computer. It shows here once it has a message."
    case .noContacts: return "Add contacts on your iPhone. They show here once they say yes."
    case .noNetwork: return "Your watch is off Wi‑Fi and mobile data, or neither reaches the internet. Nothing is lost: messages come once it is back."
    case .gatewayUnreachable: return "Your watch is online, but the team's gateway didn't answer. Try again in a moment."
    case .notLinked: return "This watch isn't on a Capy account. Link it from a device that has one."
    case .didntStart: return "This copy of Capy can't reach its storage on this watch. Install it again."
    case .didntOpen: return "What this watch keeps couldn't be read. Remove this watch to erase it, then link it again."
    case .storeUnmoved: return "Try again in a moment. If it still can't, remove this watch to erase it, then link it again."
    case .notErased: return "What it kept may still be here. Try removing it again."
    }
  }

  private var button: LocalizedStringKey? {
    switch kind {
    case .noRooms, .noContacts, .didntStart: return nil
    case .noNetwork, .gatewayUnreachable: return "Try again"
    case .notLinked: return "Link to my account"
    case .didntOpen, .storeUnmoved, .notErased: return "Remove this watch"
    }
  }

  private var icon: IconName? {
    switch kind {
    case .noRooms, .noContacts, .didntStart: return nil
    case .noNetwork, .gatewayUnreachable: return .refresh
    case .notLinked: return .link
    case .didntOpen, .storeUnmoved, .notErased: return .trash
    }
  }

  private var buttonKind: ButtonKind {
    switch kind {
    case .notLinked: return .primary
    case .didntOpen, .storeUnmoved, .notErased: return .danger
    default: return .secondary
    }
  }
}
