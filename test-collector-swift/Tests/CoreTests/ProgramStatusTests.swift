@testable import Core
import XCTest

final class ProgramStatusTests: XCTestCase {
  func testBooleanOverrideTakesPrecedenceOverTerminalAndCI() {
    for value in ["1", "t", "T", "true", "True", "TRUE"] {
      XCTAssertTrue(ProgramStatus.enabled(
        ["BUILDKITE_PROGRAM_STATUS": value, "CI": "true", "BUILDKITE": "true"], isTerminal: false
      ))
    }
    for value in ["0", "f", "F", "false", "False", "FALSE"] {
      XCTAssertFalse(ProgramStatus.enabled(["BUILDKITE_PROGRAM_STATUS": value], isTerminal: true))
    }
  }

  func testDefaultsToInteractiveTerminalsOutsideCI() {
    XCTAssertTrue(ProgramStatus.enabled(["CI": "", "BUILDKITE": ""], isTerminal: true))
    XCTAssertFalse(ProgramStatus.enabled([:], isTerminal: false))
    XCTAssertFalse(ProgramStatus.enabled(["TERM": "dumb"], isTerminal: true))
    XCTAssertFalse(ProgramStatus.enabled(["CI": "1"], isTerminal: true))
    XCTAssertFalse(ProgramStatus.enabled(["BUILDKITE": "true"], isTerminal: true))
    XCTAssertTrue(ProgramStatus.enabled(["BUILDKITE_PROGRAM_STATUS": "invalid"], isTerminal: true))
  }

  func testFailureLineKeepsTheTitleWithin192BytesWithoutSplittingUnicode() {
    let issue = TestIssue("private diff", context: .init())
    let name = String(repeating: "é", count: 93)
    let test = TestState(
      id: UUID(uuidString: "01234567-89AB-CDEF-0123-456789ABCDEF")!,
      className: "Spec", testName: "\n\u{1b}\u{7}\u{2028}\(name)🚀", issues: [issue, issue]
    )
    let title = Data("Spec.\(name)".utf8).base64EncodedString()
    let message = Data("2 XCTest issues".utf8).base64EncodedString()
    XCTAssertEqual(
      ProgramStatus.failureLine(test),
      "\u{1b}]7501;state=error:id=0123456789ABCDEF0123456789ABCDEF:app=swift:"
        + "title=\(title):msg=\(message)\u{1b}\\Failed: Spec.\(name)\n"
    )
  }
}
