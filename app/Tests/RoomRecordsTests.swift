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

  func testAPageSaysWhenOlderMessagesAreLeft() throws {
    let json = "{\"messages\":[{\(base),\"kind\":\"text\",\"locked\":false,\"text\":\"Hi\"},{\"kind\":1}],\"more\":true}"
    let page = try JSONDecoder().decode(Client.Page.self, from: Data(json.utf8))
    XCTAssertTrue(page.more, "older messages are left to read")
    XCTAssertEqual(page.messages.count, 2, "one odd message doesn't hide the page")
    XCTAssertEqual(try page.messages[0].result.get().text, "Hi")
    let all = try JSONDecoder().decode(Client.Page.self, from: Data(#"{"messages":[],"more":false}"#.utf8))
    XCTAssertFalse(all.more)
  }

  func testScrollingBackReachesTheFirstMessageOfALongRoom() {
    let room = (0..<200).map { "m\($0)" }
    let page = { (limit: Int) in (shown: Array(room.suffix(limit)), more: limit < room.count) }
    var paging = Client.Paging()
    var limit = paging.limit("r")
    var read = page(limit)
    XCTAssertTrue(paging.took("r", limit: limit, more: read.more))
    while let next = paging.older("r") {
      limit = next
      read = page(limit)
      XCTAssertTrue(paging.took("r", limit: limit, more: read.more))
      paging.ended("r")
    }
    XCTAssertEqual(read.shown, room, "every message, the first too")
    XCTAssertEqual(limit, 200, "a page more each time the top comes into sight")
  }

  func testAPageAskedBeforeALongerOneIsDropped() {
    var paging = Client.Paging()
    XCTAssertTrue(paging.took("r", limit: 50, more: true))
    XCTAssertEqual(paging.older("r"), 100)
    XCTAssertTrue(paging.took("r", limit: 100, more: true))
    XCTAssertFalse(paging.took("r", limit: 50, more: true), "a reload asked before the longer page came")
    XCTAssertEqual(paging.limit("r"), 100)
  }

  func testAPageThatNeverCameAsksForTheSameOneAgain() {
    var paging = Client.Paging()
    XCTAssertTrue(paging.took("r", limit: 50, more: true))
    XCTAssertEqual(paging.older("r"), 100)
    XCTAssertNil(paging.older("r"), "asked once while it is on its way")
    paging.ended("r")
    XCTAssertEqual(paging.older("r"), 100, "offline: the next try asks for no more than that")
    XCTAssertEqual(paging.limit("r"), 50, "and reloads keep the page shown")
    XCTAssertTrue(paging.took("r", limit: 100, more: false))
    XCTAssertNil(paging.older("r"), "nothing older to ask for")
  }

  func testASentMessageTakesThePlaceOfItsPendingRowWhenItsRecordComesFirst() {
    let me = Person(name: "", tag: "", look: 0)
    let pending = MessageRow(id: "local-1", author: me, mine: true, at: Date(), body: .text("Count me in"), send: .sending)
    var record = pending
    record.id = "176640000100000-1a2b3c4d"
    record.send = .sent
    record.local = "local-1"
    var list = [pending]
    Client.place(record, in: &list)
    XCTAssertEqual(list.map(\.id), [record.id], "one row, not the pending one beside it, in a room that showed nothing")
    XCTAssertEqual(list[0].send, .sending, "still sending until its send says it is held")
    Client.place(record, in: &list)
    XCTAssertEqual(list.map(\.send), [.sending], "the record told again changes nothing")
    let page = Client.rows([pending], [record])
    XCTAssertEqual(page.map(\.id), [record.id], "a page that holds it does the same")
    XCTAssertEqual(Client.rows(page, [record]).map(\.send), [.sending], "and the next page keeps it sending")
    var same = record
    same.id = "176630000000000-9c0d1e2f"
    same.local = nil
    XCTAssertEqual(Client.rows([pending], [same]).count, 2, "the same words that weren't sent from it take nothing")
    var failed = pending
    failed.send = .failed
    XCTAssertEqual(Client.rows([failed], [record]).map(\.send), [.waiting], "its record after its send failed: written, so waiting")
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
