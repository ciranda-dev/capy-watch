import SwiftUI
import UserNotifications
import WatchKit

// The look of a room_message notification (the category the app delegate registers): the
// capybara, the room's name as the title and the message's text, or "New messages" while its
// key hasn't come. The system draws the Reply action under it from the category, with the same
// words the room's composer uses. Grouped by thread: the pusher sets thread-id to the room's id
struct NotificationScreen: View {
  let title: String
  let text: String
  let opened: Bool // false: the text can't be opened yet
  @Environment(\.theme) private var theme

  var body: some View {
    let p = theme.palette
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 6) {
        CapyMark(size: 22)
        Text(verbatim: "Capy").font(Type.metaStrong).foregroundStyle(p.text4)
      }
      Text(verbatim: title).font(Type.heading).foregroundStyle(p.text).lineLimit(2)
      if opened {
        MessageBody(text: text, mine: false)
          .privacySensitive()
          .padding(.horizontal, 10)
          .padding(.vertical, 7)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(
            p.surfaceRaised,
            in: UnevenRoundedRectangle(
              topLeadingRadius: Theme.Radius.bubble, bottomLeadingRadius: Theme.Radius.bubbleTail,
              bottomTrailingRadius: Theme.Radius.bubble, topTrailingRadius: Theme.Radius.bubble))
          .foregroundStyle(p.text)
      } else {
        HStack(spacing: 5) {
          CapyIcon(.lock, size: 12)
          Text("New messages").font(Type.small).italic()
        }
        .foregroundStyle(p.text3)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 4)
    .capyTheme(Theme())
  }
}

final class RoomMessageNotificationController: WKUserNotificationHostingController<NotificationScreen> {
  private var title = ""
  private var text = ""
  private var opened = false

  override var body: NotificationScreen {
    NotificationScreen(title: title, text: text, opened: opened)
  }

  override func didReceive(_ notification: UNNotification) {
    let content = notification.request.content
    title = content.title
    // The text is in the body once the service extension opened it; the empty body of a push
    // whose key isn't here yet, or whose proof failed, shows as "New messages"
    text = content.body
    opened = !content.body.isEmpty && content.userInfo["opened"] as? Bool != false
  }
}
