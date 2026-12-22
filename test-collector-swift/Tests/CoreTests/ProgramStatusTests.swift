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

  func testOnlyKnownCommandInvocationsCanParentFailureMarkers() {
    let test = TestState(id: UUID(), className: "Spec", testName: "example")
    let id = test.id.uuidString.replacingOccurrences(of: "-", with: "")
    let invocation = "0123456789abcdef0123456789abcdef"
    for command in ["bktest/run", "bktest/pool/run", "bktest/pool/exec", "bktest/pool/consume"] {
      let parent = "\(command)/\(invocation)"
      XCTAssertTrue(ProgramStatus.failureLine(test, parentID: parent).contains(":id=\(parent)/\(id):"))
      XCTAssertTrue(ProgramStatus.failureLine(test, parentID: command).contains(":id=\(id):"))
    }
    for parent in [
      "", "bktest/plan/\(invocation)", "bktest/pool/\(invocation)", "other/bktest/run/\(invocation)",
      "bktest/run/\(invocation.dropLast())", "bktest/run/\(invocation)0", "bktest/run/\(invocation.uppercased())",
      "bktest/run/\(invocation.dropLast())g", "bktest/run/\(invocation)\n", "bktest/run/\(invocation)/extra",
    ] {
      XCTAssertTrue(ProgramStatus.failureLine(test, parentID: parent).contains(":id=\(id):"), parent)
    }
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
      ProgramStatus.failureLine(test, parentID: nil),
      "\u{1b}]7501;state=error:id=0123456789ABCDEF0123456789ABCDEF:app=swift:"
        + "title=\(title):msg=\(message)\u{1b}\\Failed: Spec.\(name)\n"
    )
  }
}
