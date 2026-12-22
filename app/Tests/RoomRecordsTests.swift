import XCTest

@testable import CapyWatch

@MainActor
final class RoomRecordsTests: XCTestCase {
  private func row(_ json: String) throws -> MessageRow {
    Client.shared.row(try JSONDecoder().decode(Client.Message.self, from: Data(json.utf8)))
  }

  private let base = #""id":"000001766400000000-1a2b3c4d","author":"aa","tag":"i1hp","name":"Ana","mine":false,"at":1766400000000"#

  func testAnEditedMessageShowsItsEditAndSaysSo() throws {
    let m = try row("{\(base),\"kind\":\"text\",\"locked\":false,\"text\":\"Fixed\",\"edited\":true,\"mayEdit\":false}")
    XCTAssertEqual(m.body, .text("Fixed"))
    XCTAssertTrue(m.edited)
    XCTAssertFalse(m.mayEdit)
  }

  func testReactionsAndAPinComeWithTheMessage() throws {
    let m = try row(
      "{\(base),\"kind\":\"text\",\"locked\":false,\"text\":\"Pin me\",\"pinned\":1766400100000,"
        + "\"reactions\":[{\"emoji\":\"👍\",\"count\":2,\"mine\":true}]}")
    XCTAssertEqual(m.reactions, [ReactionRow(emoji: "👍", count: 2, mine: true)])
    XCTAssertEqual(m.pinned, Date(timeIntervalSince1970: 1_766_400_100))
  }

  func testAPollIsItsQuestionItsAnswersAndTheirCounts() throws {
    let m = try row(
      "{\(base),\"kind\":\"text\",\"locked\":false,\"text\":\"📊 Lunch?\","
        + "\"poll\":{\"question\":\"Lunch?\",\"options\":[\"Pizza\",\"Sushi\"],\"counts\":[0,1],\"mine\":[1],\"mayVote\":true,\"closed\":false}}")
    XCTAssertEqual(m.body, .text("Lunch?"))
    XCTAssertEqual(m.poll, PollRow(question: "Lunch?", options: ["Pizza", "Sushi"], counts: [0, 1], mine: [1], mayVote: true, closed: false))
  }

  func testAFileThatIsNoPhotoSaysItsNameKindAndSize() throws {
    let m = try row(
      "{\(base),\"kind\":\"text\",\"locked\":false,\"text\":\"the notes\","
        + "\"files\":[{\"index\":0,\"name\":\"notes.pdf\",\"type\":\"application/pdf\",\"size\":2048,\"fetchable\":true}]}")
    guard case .file(let name, let detail) = m.body else { return XCTFail("not a file") }
    XCTAssertEqual(name, "notes.pdf")
    XCTAssertTrue(detail.hasPrefix("PDF · "), detail)
    XCTAssertEqual(Client.kind(of: "archive", type: "application/zip"), "ZIP")
  }

  func testARenameIsALineOfTheRoom() throws {
    let m = try row("{\(base),\"kind\":\"line\",\"locked\":false,\"line\":{\"kind\":\"renamed\",\"name\":\"Design team\"}}")
    XCTAssertEqual(m.line, .renamed("Ana", room: "Design team"))
  }

  func testOnlyASentMessageThatIsReadTakesActions() {
    let ana = Person(name: "Ana", tag: "#i1hp", look: 1)
    let sent = MessageRow(id: "1", author: ana, mine: true, at: Date(), body: .text("Hi"))
    XCTAssertTrue(RoomScreen.actable(sent))
    var sending = sent
    sending.send = .sending
    XCTAssertFalse(RoomScreen.actable(sending))
    var locked = sent
    locked.body = .locked
    XCTAssertFalse(RoomScreen.actable(locked))
    XCTAssertEqual(PinnedLine.words(.text("Can we\nmove it?")), "Can we move it?")
  }
}
