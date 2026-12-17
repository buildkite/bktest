namespace Buildkite.TestAnalytics.Xunit.reporters

open Microsoft.VisualStudio.TestPlatform.ObjectModel
open Microsoft.VisualStudio.TestPlatform.ObjectModel.Client

// The xUnit Visual Studio adapter doesn't load xUnit v2 runner reporters.
// Write from VSTest itself, outside the test host's captured output.
[<FriendlyName("buildkite"); ExtensionUri("logger://buildkite/xunit")>]
type Logger() =
    interface ITestLogger with
        member _.Initialize(events, _) =
            events.TestResult.Add(fun args ->
                let result = args.Result
                let test = result.TestCase
                if result.Outcome = TestOutcome.Failed && test.ExecutorUri.Host = "xunit" then
                    let name = if System.String.IsNullOrEmpty(result.DisplayName) then test.DisplayName else result.DisplayName
                    let location =
                        if System.String.IsNullOrEmpty(test.CodeFilePath) then None
                        else Some $"{test.CodeFilePath}:{test.LineNumber}"
                    ProgramStatus.failure name "Test failed" location)
