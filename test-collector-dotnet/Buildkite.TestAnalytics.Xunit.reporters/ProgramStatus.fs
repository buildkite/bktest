namespace Buildkite.TestAnalytics.Xunit.reporters

open System
open System.Text
open System.Text.RegularExpressions

module internal ProgramStatus =
    let enabled getenv isTerminal =
        match getenv "BUILDKITE_PROGRAM_STATUS" with
        | "1" | "t" | "T" | "true" | "True" | "TRUE" -> true
        | "0" | "f" | "F" | "false" | "False" | "FALSE" -> false
        | _ ->
            isTerminal
            && String.IsNullOrEmpty(getenv "CI")
            && String.IsNullOrEmpty(getenv "BUILDKITE")
            && getenv "TERM" <> "dumb"

    // Convert stops before the first scalar that won't fit in the UTF-8 budget.
    let private oneLine limit text =
        let clean = Regex.Replace(text, @"\x1b\[[0-?]*[ -/]*[@-~]|[\p{Cc}\p{Zl}\p{Zp}]", " ").Trim()
        let bytes = Array.zeroCreate<byte> limit
        let _, count, _ = Encoding.UTF8.GetEncoder().Convert(clean.AsSpan(), bytes.AsSpan(), true)
        Encoding.UTF8.GetString(bytes, 0, count)

    let private encode (text: string) = Encoding.UTF8.GetBytes(text) |> Convert.ToBase64String

    let report (write: string -> unit) parent name reason location =
        try
            let title = oneLine 192 name
            let msg = oneLine 192 reason
            let source =
                match location with
                | Some path -> $" ({oneLine 256 path})"
                | None -> ""
            let execution = Guid.NewGuid().ToString("N")
            let id =
                if not (isNull parent) && Regex.IsMatch(parent, @"\Abktest/(run|pool/(run|exec|consume))/[0-9a-f]{32}\z") then
                    $"{parent}/{execution}"
                else
                    execution
            let marker = $"\u001b]7501;state=error:id={id}:app=xunit:title={encode title}:msg={encode msg}\u001b\\"
            write $"{marker}Failed {title}{source}{Environment.NewLine}"
        with
        | :? IO.IOException | :? ObjectDisposedException -> ()

    let failure name reason location =
        if enabled Environment.GetEnvironmentVariable (not Console.IsErrorRedirected) then
            let parent = Environment.GetEnvironmentVariable("BKTEST_PROGRAM_STATUS_PARENT_ID")
            report Console.Error.Write parent name reason location
