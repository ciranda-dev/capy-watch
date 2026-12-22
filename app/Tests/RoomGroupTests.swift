import XCTest

@testable import CapyWatch

final class RoomGroupTests: XCTestCase {
  private let acme = OrgRow(id: "acme", name: "Acme")
  private let beta = OrgRow(id: "beta", name: "Beta Studio")

  func testNoOrganizationLeavesTheListAsItIs() {
    XCTAssertNil(RoomGroup.of([RoomRow(id: "fam", name: "Family", look: 0)], []))
  }

  func testPersonalFirstThenEachOrganizationWithItsRooms() throws {
    let rows = [
      RoomRow(id: "general", name: "general", look: 0, org: acme),
      RoomRow(id: "fam", name: "Family", look: 1),
      RoomRow(id: "design", name: "design", look: 2, org: acme),
    ]
    let groups = try XCTUnwrap(RoomGroup.of(rows, [acme, beta]))
    XCTAssertEqual(groups.map(\.org), [nil, acme, beta])
    XCTAssertEqual(groups.map { $0.rows.map(\.id) }, [["fam"], ["general", "design"], []], "one with no room here still shows")
  }

  func testASharedRoomIsWithTheOrganizationItIsSharedWith() throws {
    let rows = [
      RoomRow(id: "launch", name: "launch", look: 0, org: beta, host: "Orbit Labs"),
      RoomRow(id: "studio", name: "studio", look: 1, org: beta),
    ]
    let groups = try XCTUnwrap(RoomGroup.of(rows, [beta]))
    XCTAssertEqual(groups.map(\.org), [beta], "its host is no organization of this person's")
    XCTAssertEqual(groups[0].rows.map(\.id), ["launch", "studio"])
  }

  func testOnlyCompanyRoomsShowNoPersonalPart() throws {
    let groups = try XCTUnwrap(RoomGroup.of([RoomRow(id: "general", name: "general", look: 0, org: acme)], []))
    XCTAssertEqual(groups.map(\.org), [acme], "an organization the list didn't name is taken from its room")
  }
}
