# test-collector-dotnet

F# xUnit collector. `Buildkite.TestAnalytics.Common/` holds the result models, timing and upload code, and `Buildkite.TestAnalytics.Xunit.reporters/Library.fs` adapts xUnit events to it. It has no changelog; releases are described in [`../RELEASING.md`](../RELEASING.md).

## Setup, build and test

Run from this directory with the .NET 9 SDK.

- **Setup**: `dotnet restore`.
- **Build**: `dotnet build --configuration Release --no-restore`.
- **Test**: `dotnet test --no-restore Buildkite.TestAnalytics.Tests/Buildkite.TestAnalytics.Tests.fsproj`.
- CI has no format check. To format a file you changed, run `dotnet tool restore`, then `dotnet fantomas <file>`. Pass files, not directories: Fantomas fails on a directory, and existing files are not all formatted.
- F# compiles files in project order: list a new file in its `.fsproj` before the files that use it.
