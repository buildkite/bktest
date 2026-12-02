# test-collector-dotnet

An F# xUnit collector. `Buildkite.TestAnalytics.Common/` holds the result models, timing, and upload code, and `Buildkite.TestAnalytics.Xunit.reporters/Library.fs` adapts xUnit events to it. It has no changelog.

## Build and test

Run these from this directory with the .NET 9 SDK.

- Restore with `dotnet restore`.
- Build with `dotnet build --configuration Release --no-restore`.
- Test with `dotnet test --no-restore Buildkite.TestAnalytics.Tests/Buildkite.TestAnalytics.Tests.fsproj`.
- CI doesn't check formatting. To format a file you changed, run `dotnet tool restore`, then `dotnet fantomas <file>`. Pass files, not directories: Fantomas fails on a directory, and existing files aren't all formatted.

## Rules

- F# compiles files in project order, so list a new file in its `.fsproj` before the files that use it.
