# test-collector-swift

A SwiftPM package that observes XCTest (including Quick and Nimble) and sends results over OpenTelemetry. `Sources/BuildkiteTestCollector/` is the public API, `Sources/Loader/` holds the C constructor that registers the collector automatically, and `Sources/Core/` contains the XCTest observer, result models and telemetry. The demo apps under `Examples/` are separate projects, not part of the root package.

## Setup and test

Run from this directory. CI runs Linux on Swift 5.10.1 and 6.0.3 and macOS on Xcode 15.4, 16.4 and 26.2; Apple-platform builds need macOS.

- **Setup**: `swift package resolve`. `Package.resolved` is not committed, and `Package.swift` pins exact dependency versions that keep Swift 5.10 support; don't raise them without checking that.
- **Test**: `swift test --parallel`, then `swift build --configuration release`, as CI does.
- On Xcode versions CI doesn't run, the package can fail for reasons unrelated to your change: Xcode 26.1.1 fails to build the current `swift-log`, and Xcode 27.3 fails a bundle-name assertion in `TelemetryClientTests`. Use one of CI's Xcode versions; on 27.3, `swift test --filter BuildkiteTestCollectorTests` skips that assertion, so say which tests you ran.
- CI has no lint step.
