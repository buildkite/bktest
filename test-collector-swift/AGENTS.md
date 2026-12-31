# test-collector-swift

A SwiftPM package that observes XCTest, including Quick and Nimble, and sends results over OpenTelemetry. `Sources/BuildkiteTestCollector/` is the public API, `Sources/Loader/` holds the C constructor that registers the collector automatically, and `Sources/Core/` holds the XCTest observer, result models, and telemetry. The demo apps in `Examples/` are separate projects, not part of the root package.

## Build and test

Run these from this directory. CI runs Linux on Swift 5.10.1 and 6.0.3, and macOS on the Xcode versions in this directory's `.buildkite/pipeline.yml`. Apple-platform builds need macOS.

- Run `swift test --parallel`, then `swift build --configuration release`, as CI does. `Package.resolved` isn't committed, so they resolve dependencies themselves.
- On macOS, use one of CI's Xcode versions. Other versions can fail to build dependencies or fail unrelated assertions; when you can't use one, say which Xcode and which tests you ran.
- CI doesn't lint.

## Rules

- `Package.swift` pins exact dependency versions that keep Swift 5.10 support. Check Swift 5.10 before raising one.
