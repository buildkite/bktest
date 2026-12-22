import Foundation

enum ProgramStatus {
  static func enabled(_ environment: [String: String], isTerminal: Bool) -> Bool {
    switch environment["BUILDKITE_PROGRAM_STATUS"] {
    case "1", "t", "T", "true", "True", "TRUE": return true
    case "0", "f", "F", "false", "False", "FALSE": return false
    default:
      return isTerminal && environment["TERM"] != "dumb"
        && (environment["CI"] ?? "").isEmpty && (environment["BUILDKITE"] ?? "").isEmpty
    }
  }

  static func reportFailure(_ test: TestState) {
    let environment = ProcessInfo.processInfo.environment
    guard enabled(environment, isTerminal: isatty(STDERR_FILENO) == 1) else { return }
    let line = failureLine(test, parentID: environment["BKTEST_PROGRAM_STATUS_PARENT_ID"])
    _ = line.withCString { write(STDERR_FILENO, $0, line.utf8.count) }
  }

  static func failureLine(_ test: TestState, parentID: String?) -> String {
    var id = test.id.uuidString.replacingOccurrences(of: "-", with: "")
    let invocation = #"\Abktest/(run|pool/(run|exec|consume))/[0-9a-f]{32}\z"#
    if let parentID, parentID.range(of: invocation, options: .regularExpression) != nil {
      id = "\(parentID)/\(id)"
    }
    let controls = CharacterSet.controlCharacters.union(.newlines)
    var name = ""
    for scalar in "\(test.className).\(test.testName)".unicodeScalars where !controls.contains(scalar) {
      guard name.utf8.count + scalar.utf8.count <= 192 else { break }
      name.unicodeScalars.append(scalar)
    }
    // Assertion descriptions can contain diffs and captured output.
    let reason = test.issues.count > 1 ? "\(test.issues.count) XCTest issues" : "XCTest failure"
    let title = Data(name.utf8).base64EncodedString()
    let message = Data(reason.utf8).base64EncodedString()
    return "\u{1b}]7501;state=error:id=\(id):app=swift:title=\(title):msg=\(message)\u{1b}\\Failed: \(name)\n"
  }
}
