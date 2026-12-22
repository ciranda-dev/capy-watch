import SwiftUI

struct CapyBubble: View {
  let message: MessageRow
  var lastOfGroup = true
  var onRetry: (() -> Void)? = nil
  var roomId = ""
  var onPhoto: ((Int) -> Void)? = nil
  var onVote: ((Int) -> Void)? = nil
  @Environment(\.theme) private var theme

  var body: some View {
    let p = theme.palette
    let mine = message.mine
    VStack(alignment: mine ? .trailing : .leading, spacing: 2) {
      content
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
        .fixedSize(horizontal: false, vertical: true)
        .background(shape.fill(fill(p)))
        .overlay(shape.strokeBorder(mine || gone ? .clear : p.border, lineWidth: 1))
        .overlay(gone ? shape.strokeBorder(p.borderMuted, style: StrokeStyle(lineWidth: 1, dash: [4, 3])) : nil)
        .foregroundStyle(gone ? p.text4 : mine ? p.onAccent : p.text)
      meta
    }
    .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
    .opacity(message.send == .sending ? 0.7 : 1)
  }

  private var gone: Bool {
    if case .deleted = message.body { return true }
    if case .locked = message.body { return true }
    return false
  }

  private var shape: UnevenRoundedRectangle {
    let r = Theme.Radius.bubble
    let t = lastOfGroup ? Theme.Radius.bubbleTail : r
    return message.mine
      ? UnevenRoundedRectangle(topLeadingRadius: r, bottomLeadingRadius: r, bottomTrailingRadius: t, topTrailingRadius: r)
      : UnevenRoundedRectangle(topLeadingRadius: r, bottomLeadingRadius: t, bottomTrailingRadius: r, topTrailingRadius: r)
  }

  private func fill(_ p: Palette) -> AnyShapeStyle {
    if gone { return AnyShapeStyle(.clear) }
    if message.mine {
      return AnyShapeStyle(
        LinearGradient(colors: [p.accentLight, p.accent], startPoint: .topLeading, endPoint: .bottomTrailing))
    }
    return AnyShapeStyle(p.surfaceRaised)
  }

  @ViewBuilder private var content: some View {
    let p = theme.palette
    if let poll = message.poll {
      PollBubble(poll: poll, mine: message.mine, onVote: onVote)
    } else {
      bodyContent(p)
    }
  }

  @ViewBuilder private func bodyContent(_ p: Palette) -> some View {
    switch message.body {
    case .text(let s):
      MessageBody(text: s, mine: message.mine)
    case .deleted:
      HStack(spacing: 5) {
        CapyIcon(.trash, size: 12)
        Text("Message deleted").font(Type.small).italic()
      }
    case .locked:
      HStack(spacing: 5) {
        CapyIcon(.lock, size: 12)
        Text("Waiting for the message's key").font(Type.small).italic()
      }
    case .photo(let n):
      if case .photos(let list) = message.media, let onPhoto {
        PhotoBubble(photos: list, mine: message.mine, onOpen: onPhoto)
      } else {
        AttachmentCard(icon: .image, title: n == 1 ? "Photo" : "\(n) photos", mine: message.mine)
      }
    case .video:
      AttachmentCard(icon: .video, title: "Video", mine: message.mine)
    case .file(let name, let size):
      AttachmentCard(icon: .document, title: LocalizedStringKey(name), detail: size, mine: message.mine)
    case .voice(let length):
      if case .voice(let voice) = message.media {
        VoiceBubble(roomId: roomId, message: message, voice: voice)
      } else {
        AttachmentCard(icon: .mic, title: "Voice message", detail: length, mine: message.mine)
      }
    case .videoMessage(let length):
      AttachmentCard(icon: .camera, title: "Video message", detail: length, mine: message.mine)
    case .sticker(let name):
      HStack(spacing: 6) {
        CapyMark(size: 28)
        Text(verbatim: name).font(Type.monoSmall).foregroundStyle(message.mine ? p.onAccent : p.text3)
      }
    }
  }

  @ViewBuilder private var meta: some View {
    let p = theme.palette
    HStack(spacing: 3) {
      switch message.send {
      case .sending:
        ProgressView().controlSize(.mini)
        Text("Sending…").font(Type.meta).foregroundStyle(p.text4)
      case .waiting:
        CapyIcon(.clock, size: 12).foregroundStyle(p.warning)
        Text("Not sent yet").font(Type.meta).foregroundStyle(p.warning)
      case .failed:
        CapyIcon(.alert, size: 12).foregroundStyle(p.danger)
        Text("Not sent").font(Type.meta).foregroundStyle(p.danger)
        if let onRetry {
          Text(verbatim: "·").font(Type.meta).foregroundStyle(p.text4)
          Button(action: onRetry) {
            Text("Retry").font(Type.metaStrong).foregroundStyle(p.accent)
          }
          .buttonStyle(.plain)
        }
      case .sent:
        Text(verbatim: When.time(message.at)).font(Type.meta).foregroundStyle(p.text4)
        if message.edited { Text("Edited").font(Type.meta).foregroundStyle(p.text4) }
        if message.mine {
          CapyIcon(message.seen ? .checks : .check, size: 12).foregroundStyle(message.seen ? p.accent : p.text4)
          Text(message.seen ? "Seen" : "Sent").font(Type.meta).foregroundStyle(p.text4)
        }
      }
    }
    .padding(.horizontal, 4)
  }
}

// the question and how many chose each answer; a tap on one votes, while the poll takes the person's vote
struct PollBubble: View {
  let poll: PollRow
  let mine: Bool
  var onVote: ((Int) -> Void)? = nil
  @Environment(\.theme) private var theme

  var body: some View {
    let p = theme.palette
    let total = max(1, poll.counts.reduce(0, +))
    let ink = mine ? p.onAccent : p.text
    VStack(alignment: .leading, spacing: 5) {
      Text(verbatim: poll.question).font(Type.bodyStrong)
      ForEach(Array(poll.options.enumerated()), id: \.offset) { i, option in
        let count = poll.counts.indices.contains(i) ? poll.counts[i] : 0
        let chosen = poll.mine.contains(i)
        Button { onVote?(i) } label: {
          HStack(spacing: 6) {
            CapyIcon(chosen ? .check : .chevronRight, size: 12).opacity(chosen ? 1 : 0.5)
            Text(verbatim: option).font(Type.small).lineLimit(2)
            Spacer(minLength: 4)
            Text(verbatim: "\(count)").font(Type.metaStrong)
          }
          .padding(.horizontal, 7)
          .frame(minHeight: 32)
          .background {
            (mine ? p.onAccent.opacity(0.18) : p.accentSoft).scaleEffect(x: CGFloat(count) / CGFloat(total), anchor: .leading)
          }
          .clipShape(RoundedRectangle(cornerRadius: 8))
          .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(chosen ? ink : (mine ? p.onAccent.opacity(0.4) : p.border), lineWidth: 1))
        }
        .buttonStyle(.plain)
        .disabled(onVote == nil || !poll.mayVote || (chosen && !poll.multiple))
        .accessibilityLabel(Text(verbatim: option))
        .accessibilityValue(Text("\(count) votes"))
        .accessibilityAddTraits(chosen ? .isSelected : [])
      }
      if poll.closed {
        Text("Poll closed").font(Type.meta).foregroundStyle(mine ? p.onAccent.opacity(0.75) : p.text4)
      }
    }
    .foregroundStyle(ink)
  }
}

struct MessageBody: View {
  let text: String
  let mine: Bool
  @Environment(\.theme) private var theme

  var body: some View {
    let runs = MessageText.runs(text)
    let p = theme.palette
    VStack(alignment: .leading, spacing: 4) {
      ForEach(Array(runs.enumerated()), id: \.offset) { _, run in
        switch run {
        case .text(let s):
          Text(verbatim: s.trimmingCharacters(in: .newlines)).font(Type.body)
        case .code(let s):
          Text(verbatim: s)
            .font(Type.mono)
            .padding(.horizontal, 5)
            .padding(.vertical, 1)
            .background(mine ? p.codeMineBg : p.codeBg, in: RoundedRectangle(cornerRadius: 5))
            .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(mine ? p.codeMineLine : p.codeLine, lineWidth: 1))
        case .block(let s, let language):
          VStack(alignment: .leading, spacing: 0) {
            if let language {
              Text(verbatim: language)
                .font(Type.monoSmall)
                .foregroundStyle(mine ? p.onAccent.opacity(0.7) : p.text4)
                .padding(.horizontal, 7)
                .padding(.top, 4)
            }
            ScrollView(.horizontal, showsIndicators: false) {
              Text(verbatim: s)
                .font(Type.mono)
                .environment(\.layoutDirection, .leftToRight)
                .padding(.horizontal, 7)
                .padding(.vertical, 5)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(mine ? p.codeMineBg : p.codeBg, in: RoundedRectangle(cornerRadius: 8))
          .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(mine ? p.codeMineLine : p.codeLine, lineWidth: 1))
        }
      }
    }
  }
}

struct AttachmentCard: View {
  let icon: IconName
  let title: LocalizedStringKey
  var detail: String? = nil
  let mine: Bool
  @Environment(\.theme) private var theme

  var body: some View {
    let p = theme.palette
    HStack(spacing: 8) {
      CapyIcon(icon, size: 18)
        .frame(width: 28, height: 28)
        .background(mine ? p.codeMineBg : p.surface2, in: RoundedRectangle(cornerRadius: 7))
      VStack(alignment: .leading, spacing: 1) {
        Text(title).font(Type.smallStrong).lineLimit(1)
        if let detail {
          Text(verbatim: detail).font(Type.meta).foregroundStyle(mine ? p.onAccent.opacity(0.75) : p.text4)
        }
        Text("Opens on your phone or computer")
          .font(Type.meta)
          .foregroundStyle(mine ? p.onAccent.opacity(0.75) : p.text4)
      }
    }
  }
}
