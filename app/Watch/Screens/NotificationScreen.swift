import SwiftUI
import UserNotifications
import WatchKit

struct NotificationScreen: View {
  let title: String
  let text: String
  let opened: Bool
  var org: OrgRow? = nil
  var sharedWith: String? = nil
  @Environment(\.theme) private var theme

  var body: some View {
    let p = theme.palette
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 6) {
        CapyMark(size: 22)
        Text(verbatim: "Capy").font(Type.metaStrong).foregroundStyle(p.text4)
      }
      Text(verbatim: title).font(Type.heading).foregroundStyle(p.text).lineLimit(2)
      if let org { OrgTag(name: org.name, sharedWith: sharedWith) }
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
  private var org: OrgRow?
  private var sharedWith: String?

  override var body: NotificationScreen {
    NotificationScreen(title: title, text: text, opened: opened, org: org, sharedWith: sharedWith)
  }

  override func didReceive(_ notification: UNNotification) {
    let content = notification.request.content
    title = content.title
    text = content.body
    opened = !content.body.isEmpty && content.userInfo["opened"] as? Bool != false
    org = (content.userInfo["orgId"] as? String).map { OrgRow(id: $0, name: content.subtitle) }
    sharedWith = content.userInfo["sharedWith"] as? String
  }
}
