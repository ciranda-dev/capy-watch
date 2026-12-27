import XCTest

@testable import CapyWatch

final class LaunchTests: XCTestCase {
  func testLinkedOnlyWhileTheWorkletKeepsTheLink() throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }

    XCTAssertFalse(Storage.linked(in: folder), "never linked")
    try Data("{}".utf8).write(to: folder.appendingPathComponent("watch.json"))
    XCTAssertTrue(Storage.linked(in: folder), "linked")
    try FileManager.default.removeItem(at: folder)
    XCTAssertFalse(Storage.linked(in: folder), "erased")
  }

  func testTheWorkletsAnswerOnlyChangesTheScreenItWasAskedFrom() {
    typealias Phase = AppModel.Phase
    let cases: [(now: Phase, asked: Phase, linked: Bool?, after: Phase, why: String)] = [
      (.linked, .linked, true, .linked, "kept and linked"),
      (.linked, .linked, false, .notLinked, "kept, but the worklet has no link"),
      (.notLinked, .notLinked, true, .linked, "not kept, but the worklet has a link"),
      (.notLinked, .notLinked, false, .notLinked, "never linked"),
      (.linked, .linked, nil, .broken(.didntOpen), "the worklet never answered"),
      (.broken(.didntOpen), .broken(.didntOpen), true, .linked, "tried again"),
      (.notLinked, .linked, true, .notLinked, "removed while it started"),
      (.linking, .notLinked, false, .linking, "a link begun while it started"),
      (.notLinked, .linked, nil, .notLinked, "removed, then no answer"),
    ]
    for c in cases {
      XCTAssertEqual(c.now.after(c.linked, asked: c.asked), c.after, c.why)
    }
  }

  func testAStoreThatCouldntMoveOutOfTheAppGroupIsSaidAsThat() {
    typealias Phase = AppModel.Phase
    XCTAssertEqual(Phase.linked.after(nil, asked: .linked, unmoved: true), .broken(.storeUnmoved))
    XCTAssertEqual(Phase.linked.after(true, asked: .linked, unmoved: true), .linked, "moved at a later try")
    XCTAssertEqual(Phase.notLinked.after(nil, asked: .linked, unmoved: true), .notLinked, "removed meanwhile")
  }

  func testTheRoomsSpokenStateIsInEachLanguage() throws {
    for (language, pinned, muted) in [("pt-BR", "fixada", "silenciada"), ("es", "fijada", "silenciada"), ("ar", "مثبتة", "مكتومة"), ("zh-Hans", "已置顶", "已免打扰")] {
      let path = try XCTUnwrap(Bundle.main.path(forResource: language, ofType: "lproj"), language)
      let bundle = try XCTUnwrap(Bundle(path: path))
      XCTAssertEqual(bundle.localizedString(forKey: "pinned", value: nil, table: nil), pinned, language)
      XCTAssertEqual(bundle.localizedString(forKey: "muted", value: nil, table: nil), muted, language)
    }
    let row = RoomRow(id: "a", name: "Design", look: 0, unread: 3, pinned: true, muted: true)
    XCTAssertEqual(RoomRowView.spoken(row), "Design, 3 unread, pinned, muted")
  }

  func testAPhaseThePersonLeftIsNoLongerTheGuess() {
    typealias Phase = AppModel.Phase
    let cases: [(now: Phase, asked: Phase, linked: Bool?, known: Bool, why: String)] = [
      (.linked, .linked, true, true, "the worklet answered"),
      (.notLinked, .notLinked, false, true, "the worklet answered no link"),
      (.linked, .linked, nil, false, "no answer: only watch.json's guess"),
      (.broken(.didntOpen), .broken(.didntOpen), nil, false, "tried again, no answer"),
      (.notLinked, .linked, nil, true, "removed while it started, to link again"),
      (.linking, .notLinked, nil, true, "a link begun during the wait"),
    ]
    for c in cases {
      XCTAssertEqual(c.now.known(c.linked, asked: c.asked), c.known, c.why)
    }
  }
}
