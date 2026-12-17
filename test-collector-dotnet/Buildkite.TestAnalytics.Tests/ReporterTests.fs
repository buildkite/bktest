module ReporterTests

open System
open System.Text
open Xunit
open Xunit.Abstractions
open Buildkite.TestAnalytics.Common
open Buildkite.TestAnalytics.Xunit.reporters

[<Fact>]
let ``the override takes precedence over terminal and CI detection`` () =
    let enabled terminal vars =
        let env = Map.ofList vars
        ProgramStatus.enabled (fun key -> Map.tryFind key env |> Option.defaultValue null) terminal

    Assert.True(enabled false [ "CI", "true"; "BUILDKITE_PROGRAM_STATUS", "true" ])
    Assert.True(enabled false [ "BUILDKITE_PROGRAM_STATUS", "1" ])
    Assert.False(enabled true [ "BUILDKITE_PROGRAM_STATUS", "0" ])
    Assert.False(enabled true [ "CI", "1"; "BUILDKITE_PROGRAM_STATUS", "invalid" ])
    Assert.False(enabled true [ "BUILDKITE", "true" ])
    Assert.False(enabled true [ "TERM", "dumb" ])
    Assert.False(enabled false [])
    Assert.True(enabled true [])

let decode (line: string) =
    let pattern = @"^\x1b\]7501;state=error:id=([^:]+):app=xunit:title=([^:]+):msg=([^\x1b]+)\x1b\\Failed "
    let fields = RegularExpressions.Regex.Match(line, pattern)
    Assert.True(fields.Success, line)
    let text (index: int) = fields.Groups[index].Value |> Convert.FromBase64String |> Encoding.UTF8.GetString
    fields.Groups[1].Value, text 2, text 3

[<Fact>]
let ``only recognized bktest invocations parent failure markers`` () =
    let check parent prefix =
        let lines = ResizeArray<string>()
        ProgramStatus.report lines.Add parent "Row(1)" "Error" None
        let id, _, _ = decode (Assert.Single lines)
        Assert.Matches("^" + prefix + "[a-f0-9]{32}$", id)

    let invocation = "0123456789abcdef0123456789abcdef"
    for command in [ "bktest/run"; "bktest/pool/run"; "bktest/pool/exec"; "bktest/pool/consume" ] do
        check command ""
        let parent = command + "/" + invocation
        check parent (parent + "/")

    for parent in
        [ null; ""; "bktest/plan/" + invocation; "bktest/Run/" + invocation
          "bktest/run/" + invocation.Substring(1); "bktest/run/" + invocation + "0"
          "bktest/run/" + invocation.ToUpperInvariant(); "bktest/run/" + invocation.Replace('a', 'g')
          "bktest/run/" + invocation + "\n"; "bktest/pool/run/" + invocation + "/extra" ] do
        check parent ""

[<Fact>]
let ``markers stay on one line and truncate before a split UTF-8 character`` () =
    let prefix = String.replicate 191 "a"
    let lines = ResizeArray<string>()
    ProgramStatus.report lines.Add null ("\u001b[31m" + prefix + "😀") "Error\n" (Some "file\r\n.fs:1")
    let line = Assert.Single(lines)
    let _, title, reason = decode line
    Assert.Equal(prefix, title)
    Assert.Equal("Error", reason)
    Assert.EndsWith($"Failed {prefix} (file  .fs:1){Environment.NewLine}", line)

type private Rows() =
    [<Theory>]
    member _.Row(n: int) = ()

[<Fact>]
let ``the sink marks each matched failure once and submits all results at assembly finish`` () =
    let lines = ResizeArray<string>()
    let submissions = ResizeArray<Payload.Payload>()
    let parent = "bktest/run/0123456789abcdef0123456789abcdef"
    let sink = Sink.Collector(Payload.Init None, ProgramStatus.report lines.Add parent, submissions.Add) :> IMessageSink
    let send message = Assert.True(sink.OnMessage message)
    let assembly = Sdk.TestAssembly(Sdk.ReflectionAssemblyInfo(typeof<Rows>.Assembly))
    let collection = Sdk.TestCollection(assembly, null, "Rows")
    let testClass = Sdk.TestClass(collection, Sdk.ReflectionTypeInfo(typeof<Rows>))
    let row = typeof<Rows>.GetMethod("Row", Reflection.BindingFlags.Instance ||| Reflection.BindingFlags.NonPublic)
    let method = Sdk.TestMethod(testClass, Sdk.ReflectionMethodInfo(row))
    use testCase = new Sdk.XunitTestCase(sink, Sdk.TestMethodDisplay.Method, Sdk.TestMethodDisplayOptions.None, method)
    let start name =
        let test = Sdk.XunitTest(testCase, name)
        send (Sdk.TestStarting(test))
        test

    for name in [ "Row(1)"; "Row(2)" ] do
        let failed = Sdk.TestFailed(start name, 0.5M, "output", [| "Error"; "Inner" |], [| "diff"; "details" |], [| ""; "" |], [| -1; 0 |])
        send failed
        send failed

    send (Sdk.TestPassed(start "Row(1)", 0.1M, ""))
    send (Sdk.TestSkipped(start "Row(3)", "skip"))
    Assert.Empty(submissions)
    Assert.Equal(2, lines.Count)
    send (TestAssemblyExecutionFinished(XunitProjectAssembly(), TestFrameworkOptions.ForExecution(), ExecutionSummary()))
    Assert.Equal(2, lines.Count)
    let first, name1, reason = decode lines[0]
    let second, name2, _ = decode lines[1]
    Assert.NotEqual<string>(first, second)
    Assert.Equal("Row(1)", name1)
    Assert.Equal("Row(2)", name2)
    Assert.Equal("Error", reason)
    let results = (Assert.Single submissions).Data |> List.map _.Result
    let failure = TestData.TestResult.Failed(Some "diff\ndetails")
    let expected = [ TestData.TestResult.Skipped; TestData.TestResult.Passed; failure; failure ]
    Assert.Equal<TestData.TestResult list>(expected, results)
