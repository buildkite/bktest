# Buildkite Test Engine CLI and Collectors

Official [Buildkite Test Engine](https://buildkite.com/platform/test-engine)
[`bktest` CLI](#test-engine-cli) and test collectors, together in one repository.
To run or split tests, [install the CLI](#installation).

## Test collectors

Every collector lives here — code, issues, pull requests, and releases —
each having arrived with its full git history:

| Collector | Language | Home | Package |
|---|---|---|---|
| ruby | Ruby | [test-collector-ruby/](test-collector-ruby/) | [buildkite-test_collector](https://rubygems.org/gems/buildkite-test_collector) on RubyGems |
| python | Python | [test-collector-python/](test-collector-python/) | [buildkite-test-collector](https://pypi.org/project/buildkite-test-collector/) on PyPI |
| javascript | JavaScript | [test-collector-javascript/](test-collector-javascript/) | [buildkite-test-collector](https://www.npmjs.com/package/buildkite-test-collector) on npm |
| swift | Swift | [test-collector-swift/](test-collector-swift/) | BuildkiteTestCollector via SwiftPM |
| elixir | Elixir | [test_collector_elixir/](test_collector_elixir/) | [buildkite_test_collector](https://hex.pm/packages/buildkite_test_collector) on Hex |
| dotnet | .NET | [test-collector-dotnet/](test-collector-dotnet/) | [Buildkite.TestAnalytics](https://www.nuget.org/packages/Buildkite.TestAnalytics.Common) on NuGet |
| android | Android | [test-collector-android/](test-collector-android/) | com.buildkite.test-collector-android on Maven Central |
| rust | Rust | [test-collector-rust/](test-collector-rust/) | [buildkite-test-collector](https://crates.io/crates/buildkite-test-collector) on crates.io |

The original single-collector repositories are archived with pointer
READMEs back to their directories here.

To get started, [create a test suite](https://buildkite.com/docs/test-engine)
and follow the README for your language's collector.

## Supported runners and features

Choose your runner below for setup instructions. JSON uploads are the default
unless noted. OpenTelemetry (OTel) submission sends test results as
`test.execution` spans over OTLP instead of JSON uploads; child spans show
the work performed within a test.

Custom tags are key-value metadata: run-wide tags apply to every test, while
per-test tags apply to individual executions; **Both** means both scopes are
supported. Annotations are custom messages recorded through a collector API,
not Buildkite pipeline annotations or arbitrary events added to your own OTel
spans.

**OTel child spans require a plan that includes them and are billed by data
ingested.** Test-result spans count as normal test executions.

| Collector / runner | JSON uploads | OTel submission | Child tracing (OTel) | Tags | Annotations |
|---|:---:|---|---|---|---|
| Ruby / [RSpec](test-collector-ruby/README.md#rspec) | Yes | [Experimental, opt-in](test-collector-ruby/docs/opentelemetry.md) | [Instrumented + manual](test-collector-ruby/docs/opentelemetry.md#choosing-instrumentation) | Both | JSON and OTel |
| Ruby / [Minitest](test-collector-ruby/README.md#minitest) | Yes | Not supported | Not supported | Both | JSON |
| Ruby / [Cucumber](test-collector-ruby/README.md#cucumber) | Yes | Not supported | Not supported | Both | JSON |
| Python / [pytest](test-collector-python/README.md) | Yes | [Experimental, opt-in](test-collector-python/docs/opentelemetry.md) | [Instrumented + manual](test-collector-python/docs/opentelemetry.md#child-spans-and-instrumentation) | Per-test | JSON and OTel (`spans` fixture) |
| JavaScript / [Jest](test-collector-javascript/README.md#jest) | Yes | [Experimental, opt-in](test-collector-javascript/docs/opentelemetry.md#jest) | [Instrumented + manual](test-collector-javascript/docs/opentelemetry.md#what-gets-recorded) | Run-wide | No collector API |
| JavaScript / [Vitest](test-collector-javascript/README.md#vitest) | Yes | [Experimental, opt-in](test-collector-javascript/docs/opentelemetry.md#vitest) | [HTTP/fetch + manual (native tracing required)](test-collector-javascript/docs/opentelemetry.md#vitest) | Run-wide | No collector API |
| JavaScript / [Playwright](test-collector-javascript/README.md#playwright) | Yes | [Experimental, opt-in](test-collector-javascript/docs/opentelemetry.md#playwright) | [Playwright steps](test-collector-javascript/docs/opentelemetry.md#playwright) | Both | No collector API |
| JavaScript / [Jasmine](test-collector-javascript/README.md#jasmine) | Yes | Not supported | Not supported | Run-wide | No collector API |
| JavaScript / [Mocha](test-collector-javascript/README.md#mocha) | Yes | Not supported | Not supported | Run-wide | No collector API |
| JavaScript / [Cypress](test-collector-javascript/README.md#cypress) | Yes | Not supported | Not supported | Run-wide | No collector API |
| Swift / [XCTest (including Quick/Nimble)](test-collector-swift/README.md) | No in 2.0 beta | [Default, OTLP-only (2.0 beta)](test-collector-swift/README.md#opentelemetry-behavior-and-delivery) | [Sampled instrumented + manual](test-collector-swift/README.md#opentelemetry-behavior-and-delivery) | [Both](test-collector-swift/README.md#execution-level-tags) | Deprecated API (OTel) |
| Elixir / [ExUnit](test_collector_elixir/README.md) | Yes | Not supported | Not supported | Not supported | JSON (`Tracing.measure`) |
| .NET / [xUnit](test-collector-dotnet/README.md) | Yes | Not supported | Not supported | Not supported | No collector API |
| Android / [Gradle unit tests](test-collector-android/README.md#step-3---unit-test-collector) | Yes | Not supported | Not supported | [Run-wide](test-collector-android/README.md#upload-level-tags) | No collector API |
| Android / [Instrumented tests](test-collector-android/README.md#step-4---instrumented-test-collector) | Yes | Not supported | Not supported | [Both](test-collector-android/README.md#execution-level-tags-instrumented-tests) | No collector API |
| Rust / [libtest / cargo test](test-collector-rust/README.md) | Yes | Not supported | Not supported | Not supported | No collector API |

For test splitting, automatic retries, muting and skipping, see
[bktest's runner feature table](#cli-runner-features).
Those are execution features, separate from collector support here.

When changing runner support or submission behavior, update this table and
the affected collector's guide together.

## About this repository

Each collector arrived with its full git history —
`git log <its-directory>` traces back to that project's very first
commit — and its release tags namespaced by directory
(e.g. `test-collector-ruby/v2.9.0`).

CI runs per project: a change under a project's directory triggers that
project's own pipeline (`<project>/.buildkite/pipeline.yml`), uploaded by
the dispatcher in [.buildkite/pipeline.yml](.buildkite/pipeline.yml).

## Releasing

See [RELEASING.md](RELEASING.md) for collector releases and the planned CLI
release contract.
Anyone can prepare a release pull request. Publishing packages and creating
releases require the appropriate maintainer permissions.

## Contributing

Open CLI issues and pull requests here. Make source changes here, not in
the generated legacy Go source in
[buildkite/test-engine-client](https://github.com/buildkite/test-engine-client).
See [CLI development](#development) to build and test in this checkout.
Contribute pipeline examples and the Tests plugin in their own repositories:
[bktest-examples](https://github.com/buildkite/bktest-examples)
and [tests-buildkite-plugin](https://github.com/buildkite-plugins/tests-buildkite-plugin).

Issues and pull requests are welcome right here! A PR touching one
collector runs only that collector's CI, and cross-collector changes are
fine too — that's rather the point. Each collector is licensed MIT; see
the LICENSE file in its directory.

### Working in Amp orbs

On Debian 12 and 13 Linux orbs, [`.agents/setup`](.agents/setup) installs
system packages and toolchains, then installs dependencies for JavaScript
(including Chromium and Cypress), Python, Ruby, Rust and .NET in parallel.
Amp snapshots them for reuse.

Before testing Android, Elixir or Swift, run `.agents/setup-collector android`,
`.agents/setup-collector elixir` or `.agents/setup-collector swift` from the
repository root. Each command installs dependencies for just that collector.

Orb-only versions are in [`.agents/mise.toml`](.agents/mise.toml), based on
the collectors' pins and CI versions. Setup installs prebuilt toolchains;
[`.agents/resume`](.agents/resume) restores the login-shell hook that activates
them because shared snapshots do not preserve it. Agents and supervised services
receive the same environment. This does not change local developer defaults
or replace the CI compatibility matrices. Keep the orb versions in sync when
changing a collector's toolchain requirements.

Run these commands from the corresponding collector directory:

| Collector | Local verification |
|---|---|
| JavaScript | `npm test -- --runInBand` |
| Python | `uv run --locked pytest` |
| Ruby | `bundle exec rake && bundle exec cucumber` |
| Rust | `cargo test --locked && cargo clippy --locked` |
| Elixir | `MIX_ENV=test mix test` |
| .NET | `dotnet test --no-restore Buildkite.TestAnalytics.Tests/Buildkite.TestAnalytics.Tests.fsproj` |
| Swift | `swift test --parallel --jobs 2` |
| Android | `support/scripts/lint && support/scripts/sdk-unit-tests` |

The orb includes JDK 17. `.agents/setup-collector android` accepts the Android
SDK licenses and installs SDK 34 and test/lint dependencies. It skips the
example app's published collector dependency. Instrumented tests still
require a device or emulator. Swift's
Linux tests work here; Apple-platform builds still require macOS/Xcode.

No staff-only endpoints, credentials, registry logins, or release actions
are part of setup. Keep any credentials for real uploads or releases in
Amp secrets, not committed files or snapshot-time authentication. Follow
[RELEASING.md](RELEASING.md) for publishing.

After editing manifests, rerun `.agents/setup-collector <name>` from the
repository root. Use the lowercase collector name (`dotnet` for .NET).
The npm cache key includes all workspace
manifests, the lockfile, and Node/npm versions. If `node_modules` was
manually damaged, remove `test-collector-javascript/node_modules/.orb-dependencies`
before rerunning `.agents/setup-collector javascript` to force a clean install.
Other collectors use their package managers' normal cache checks. To verify
lifecycle changes, syntax-check all three scripts, time setup twice, and check
tool availability in a new login shell after resume rather than sourcing the profile.

## Test Engine CLI

`bktest` is the new name for the Buildkite Test Engine CLI (`bktec`).
For new installs, use the exact versioned `bktest` routes below. Existing
pipelines can keep their `bktec` commands and pinned installs.

Its main responsibilities are discovering runnable tests, requesting a test plan from Test Engine, running the tests assigned to the current parallel job, reading runner results, and uploading results when configured.

Use `bktec` to split test work across parallel Buildkite jobs using timing data from Test Engine. It can also retry failed tests and mute or skip known failures for runners that support those features, while leaving you in control of the command your test runner executes.

For runner-specific setup, see the [runner guides](#runner-guides). For the canonical setup guide, see [Installing and using the Test Engine Client](https://buildkite.com/docs/pipelines/configure/tests/bktec/installing-and-using-the-client).

## How bktec works

In a Buildkite parallel step, `bktec run` follows this general flow:

```mermaid
flowchart LR
    discover["Discover test targets"] --> plan["Request or reuse a Test Engine plan"]
    plan --> slice["Select this parallel job's tests"]
    slice --> run["Run the test framework"]
    run --> results["Read results<br/>Upload when configured"]
    results --> done(["Report and exit"])
    results -.->|"Retry eligible failures"| run

    classDef boundary fill:#0f172a,color:#fff,stroke:#334155
    classDef local fill:#eff6ff,color:#172554,stroke:#3b82f6
    classDef remote fill:#ecfdf5,color:#064e3b,stroke:#10b981
    class done boundary
    class discover,slice,run,results local
    class plan remote
```

<details>
<summary>Detailed flow: planning, fallback, retries, and reporting</summary>

```mermaid
flowchart TD
    subgraph job["Buildkite parallel job · bktec"]
        start(["bktec run"]) --> config["Load configuration<br/>and select runner"]
        config --> discover["Discover test targets<br/>Selector file, file list, or runner discovery"]
        discover --> request["Request a test plan"]
        fallback["Local fallback<br/>Alphabetical round-robin split"]
        slice["Take this job's assigned tests<br/>BUILDKITE_PARALLEL_JOB"]
        slice --> run["Run the test framework<br/>Stream output and parse results"]
        run --> upload["Upload raw results after each attempt<br/>Only when configured"]
        upload --> retry{"Retry eligible failures?"}
        retry -->|"Enabled, supported, budget remaining"| failed["Select only failed tests"]
        failed --> run
        retry -->|"No"| report["Print final report"]
        report --> done(["Exit with final status"])
        fallback --> slice
    end

    subgraph engine["Buildkite Test Engine"]
        plan["Return cached plan<br/>or create a new split"]
        results["Collect test results<br/>for future timing data"]
        metadata["Receive plan timing<br/>and statistics"]
    end

    request --> plan
    plan -->|"Plan available"| slice
    plan -.->|"Recoverable failure or empty plan"| fallback
    upload -.->|"Upload enabled"| results
    report -.->|"Unless using fallback"| metadata

    classDef boundary fill:#0f172a,color:#fff,stroke:#334155
    classDef local fill:#eff6ff,color:#172554,stroke:#3b82f6
    classDef remote fill:#ecfdf5,color:#064e3b,stroke:#10b981
    classDef optional fill:#fffbeb,color:#78350f,stroke:#d97706
    class start,done boundary
    class config,discover,request,slice,run,report local
    class plan,results,metadata remote
    class fallback,upload,retry,failed optional
```

The local fallback is not timing-aware. Retries and built-in result uploads are off by default. Retry eligibility depends on the runner, remaining retry budget, and muted-test retry settings; non-test runner errors stop retries.

This shows the general flow, not every error exit or optional integration. A job with no assigned tests skips the runner and succeeds unless `--fail-on-no-tests` is set.

</details>

`bktec` discovers tests using the configured runner, requests a cached plan or sends the discovered work and parallel job details to Test Engine to create one, and selects the current job's task. It then runs only the assigned tests by expanding runner-specific placeholders such as `{{testExamples}}` and `{{resultPath}}` in the test command.

Splitting quality depends on the timing data available for the suite. First runs, newly added tests, or large changes to the test suite may be less evenly balanced until Test Engine has more recent results. Different runners support different features, and Buildkite Pipelines provides `BUILDKITE_PARALLEL_JOB` and `BUILDKITE_PARALLEL_JOB_COUNT` when `parallelism` is configured on the step.

## CLI runner features

`bktec` supports multiple test runners. The table below shows the features supported by each runner:

<!-- DO NOT MANUALLY EDIT THE TABLE BELOW. The contents can be generate with `go run util/supported_features/main.go` -->

| Feature | RSpec | Jest | Vitest | Playwright | Cypress | pytest | gotest | Cucumber | Custom test runner |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| [Selector-based test splitting](#selector-based-test-splitting) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| [Split slow files by individual test example](./docs/rspec.md#split-slow-files-by-individual-test-example) | ✅ | ❌ | ❌ | ✅ | ❌ | ✅ | ❌ | ✅ | ❌ |
| Filter test files | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ | ✅ |
| Filter tests by tag | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ | ❌ |
| Automatically retry failed test | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ | ✅ | ✅ | ❌ |
| Mute tests (ignore test failures) | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ | ✅ | ✅ | ✅ |
| Skip tests | ✅ | ❌ | ❌ | ❌ | ❌ | ✅ | ❌ | ✅ | ❌ |

## Installation

> [!IMPORTANT]
> These instructions pin `v3.6.0`. They do not change any channel's default
> version. Existing pipelines can keep their installed CLI and version pins.

### Download `bktest` from GitHub

Choose the asset for your OS and architecture from the
[v3.6.0 release](https://github.com/buildkite/bktest/releases/tag/v3.6.0).
Filenames omit the leading `v`.

On Linux or macOS, run this from a new directory. This example selects Linux
AMD64; change `target` to `linux_arm64`, `darwin_amd64`, or `darwin_arm64` as
appropriate. Verification happens before the binary is made executable.

```sh
(
  set -eu
  tag=v3.6.0
  version=${tag#v}
  target=linux_amd64
  asset="bktest_${version}_${target}"
  sums="bktest_${version}_checksums.txt"
  base="https://github.com/buildkite/bktest/releases/download/${tag}"
  curl -fsSL "$base/$asset" -o "$asset"
  curl -fsSL "$base/$sums" -o "$sums"
  entry=$(awk -v file="$asset" '$2 == file { print }' "$sums")
  test -n "$entry" || { echo "Missing checksum for $asset" >&2; exit 1; }
  case "$(uname -s)" in
    Darwin) printf '%s\n' "$entry" | /usr/bin/shasum -a 256 -c ;;
    Linux)  printf '%s\n' "$entry" | sha256sum -c ;;
    *)      echo "Use the verification instructions for your OS" >&2; exit 1 ;;
  esac
  mv "$asset" bktest
  chmod +x bktest
  ./bktest --version
)
```

On Windows, download `bktest_3.6.0_windows_amd64.exe` or
`bktest_3.6.0_windows_arm64.exe` and `bktest_3.6.0_checksums.txt`
from the same release. Run `Get-FileHash -Algorithm SHA256` on the downloaded
file and compare the hash with its exact filename entry in the checksum file.
Do not run it if the entry is missing or the hash differs. Rename the verified
file to `bktest.exe` and run `./bktest.exe --version` in PowerShell.

The version check should report `bktest v3.6.0`. Place the verified
executable in a directory on your `PATH` to use it from other directories.

### Install with Go

With Go 1.27.3 or later, install the exact version from the canonical module:

```sh
go install github.com/buildkite/bktest/v3/cmd/bktest@v3.6.0
```

Go places the executable in `GOBIN`, or the `bin` directory under `GOPATH`
when `GOBIN` is unset. A Go-built binary may report `bktest dev` because
`go install` does not stamp the release version. Run
`go version -m /path/to/bktest` and check that the `mod` line shows
`github.com/buildkite/bktest/v3` at `v3.6.0`.

### Existing install routes

Existing installs can keep their [legacy downloads](https://github.com/buildkite/test-engine-client/releases).
The [paired v3.6.0 release](https://github.com/buildkite/test-engine-client/releases/tag/v3.6.0)
retains the `bktec` filename prefix. The legacy Go route remains:

```sh
go install github.com/buildkite/test-engine-client/v3@v3.6.0
```

Go writes `test-engine-client` (`test-engine-client.exe` on Windows). If your
pipeline calls `bktec`, keep your existing rename or wrapper.

The existing Buildkite Files route uses versioned filenames, such as
[`bktec-linux-amd64-3.6.0.bin`](https://packages.buildkite.com/buildkite/bktec/files/bktec-linux-amd64-3.6.0.bin).
Verify the exact filename against the
[v3.6.0 checksums](https://packages.buildkite.com/buildkite/bktec/files/bktec-checksums-3.6.0.txt)
before running it.

To pin a container to `3.6.0`, use one of these existing repositories:

- `docker.io/buildkite/test-engine-client:3.6.0`
- `public.ecr.aws/buildkite/test-engine-client:3.6.0`
- `packages.buildkite.com/buildkite/test-engine-client-docker/test-engine-client:3.6.0`

These images include both executable names and retain the `bktec` entrypoint.
Keep existing apt/dnf and Homebrew installs on the `bktec` package or formula.
Existing installs do not need to change routes or version pins.

Keep any pinned Tests plugin steps unchanged unless you want to choose the
CLI yourself. For an explicitly installed binary, set `install-client: false`
and invoke the intended binary in `command`. Keep the plugin's runner, suite,
and upload configuration.

### Fresh Homebrew install

On Apple Silicon macOS or Linux x86-64, add the official tap, trust the owning
`bktec` formula, and install its `bktest` alias:

```sh
brew tap buildkite/buildkite
brew trust --formula buildkite/buildkite/bktec
brew install buildkite/buildkite/bktest
bktest --version
```

The alias installs the same formula, not a second package. Both `bktest`
and `bktec` are available after installation.

### Supported OS/Architecture

CLI releases provide Linux, macOS (Darwin), and Windows binaries for AMD64
and ARM64. Windows binaries have an `.exe` extension.

## Quickstart

Install [`bktest` v3.6.0](#installation), make it available in your test
environment, and configure your Test Engine suite for
[OIDC authentication](#authentication). If your pipeline still installs
`bktec`, keep using `bktec run`.

This example runs RSpec across 10 parallel Buildkite jobs and uploads results
using the CLI's built-in uploader, available since `bktec` 2.7.0:

```yaml
steps:
  - label: ":rspec: RSpec"
    command: bktest run
    parallelism: 10
    env:
      BUILDKITE_TEST_ENGINE_SUITE_SLUG: my-suite
      BUILDKITE_TEST_ENGINE_TEST_RUNNER: rspec
      BUILDKITE_TEST_ENGINE_RESULT_PATH: tmp/rspec-result.json
      BUILDKITE_TEST_ENGINE_UPLOAD_RESULTS: "true"
```

This setup does not require a Buildkite Test Collector. If your test suite already uses a collector, set `BUILDKITE_TEST_ENGINE_UPLOAD_RESULTS: false` to avoid double uploads. See Upload test results to Test Engine section below.

The RSpec runner defaults to:

```sh
bundle exec rspec --format progress --format json --out {{resultPath}} {{testExamples}}
```

`bktec` replaces `{{testExamples}}` with the tests assigned to the current parallel job and `{{resultPath}}` with the configured result path. Other runners may need different result output settings or commands; see the [runner guides](#runner-guides) before adapting this example.

For complete Buildkite pipeline examples across supported runners, see the [bktest-examples repository](https://github.com/buildkite/bktest-examples).

## Check that it worked

After the step runs, use the Buildkite job log and Test Engine suite page to check that `bktec`:

- authenticated successfully, either with OIDC or an API access token
- created or reused a test plan for the current build step
- received tests for the current parallel job
- ran the configured test command with assigned test files, examples, packages, or selectors
- uploaded results to Test Engine when `BUILDKITE_TEST_ENGINE_UPLOAD_RESULTS=true`

If the first run is uneven, check whether the suite has recent timing data. You can inspect the generated plan with `bktec plan --plan-out -`, or enable debug output with `BUILDKITE_TEST_ENGINE_DEBUG_ENABLED=true`.

## Using bktec

### Buildkite Pipeline environment variables

bktec uses the following Buildkite Pipeline provided environment variables.

| Environment Variable | Description|
| -------------------- | ----------- |
| `BUILDKITE_BUILD_ID` | The UUID of the Buildkite build. bktec uses this UUID along with `BUILDKITE_STEP_ID` to uniquely identify the test plan. |
| `BUILDKITE_JOB_ID` | The UUID of the job in Buildkite build. |
| `BUILDKITE_ORGANIZATION_SLUG` | The slug of your Buildkite organization. |
| `BUILDKITE_PARALLEL_JOB` | The index number of a parallel job created from a Buildkite parallel build step. Defaults to `0` when the command step does not set `parallelism`. |
| `BUILDKITE_PARALLEL_JOB_COUNT` | The total number of parallel jobs created from a Buildkite parallel build step. Defaults to `1`; configure `parallelism` in your pipeline definition to split tests across multiple jobs. You can read more about Buildkite parallel build steps on this [page](https://buildkite.com/docs/pipelines/controlling-concurrency#concurrency-and-parallelism). |
| `BUILDKITE_STEP_ID` | The UUID of the step group in Buildkite build. bktec uses this UUID along with `BUILDKITE_BUILD_ID` to uniquely identify the test plan. |

> [!IMPORTANT]
> Please make sure that the above environment variables are available in your testing environment, particularly if you use Docker or some other type of containerization to run your tests.

### Authentication

From bktec 2.6.0, bktec automatically requests a [Buildkite Agent OIDC token](https://buildkite.com/docs/agent/cli/reference/oidc) for authentication. You don't need to create or configure an API access token. You will need to [configure an OIDC policy for your Test Engine suite](https://buildkite.com/docs/pipelines/configure/tests/test-collection/oidc) to allow this.

If you're running bktec older than 2.6.0, or if you want to use an API access token instead, you can create a Buildkite API access token with `read_suites`, `read_test_plan`, and `write_test_plan` scopes from your [Personal Settings](https://buildkite.com/user/api-access-tokens) in Buildkite, then set:

```sh
export BUILDKITE_TEST_ENGINE_API_ACCESS_TOKEN=token
```

### Configure Test Engine suite slug

To use bktec, you need to configure the `BUILDKITE_TEST_ENGINE_SUITE_SLUG` environment variable with your Test Engine suite slug. You can find the suite slug in the URL of your suite. For example, in the URL `https://buildkite.com/organizations/my-organization/analytics/suites/my-suite`, the slug is `my-suite`.

```sh
export BUILDKITE_TEST_ENGINE_SUITE_SLUG=my-slug
```

### Upload test results to Test Engine

Test Engine needs test result data to provide timing data for intelligent test splitting and to support features such as retry and muting. Choose one method to upload results from each test run. A Buildkite Test Collector is not required to use bktec.

> [!IMPORTANT]
> Do not activate both result upload methods for the same test run. If bktec and a Buildkite Test Collector both upload the results, Test Engine records duplicate test executions.

**Option 1: Use bktec's built-in upload (requires bktec 2.7.0 or later)**

Built-in upload is off by default. If your test suite already uses a collector, remove or turn off its reporter, plugin, or test integration. Then, set `BUILDKITE_TEST_ENGINE_UPLOAD_RESULTS` to `true`:

```sh
export BUILDKITE_TEST_ENGINE_UPLOAD_RESULTS=true
```

bktec uses `BUILDKITE_ANALYTICS_TOKEN` as the upload token when it is set. Otherwise, bktec requests an OIDC token. See [Authentication](#authentication) for details.

You can attach key/value tags to each upload using `--tag` or `BUILDKITE_TEST_ENGINE_TAGS`. Tags are useful for filtering and grouping test results in Test Engine.

```sh
# As CLI flags (repeatable)
bktec run --tag env=production --tag region=us-east-1

# As an environment variable (comma-separated)
export BUILDKITE_TEST_ENGINE_TAGS="env=production,region=us-east-1"
```

**Option 2: Let a [Buildkite Test Collector](https://buildkite.com/docs/test-engine/test-collection) upload results**

Test collectors are available for many languages and frameworks. Some collectors also provide richer data collection such as execution-level tagging and span tracing. bktec can continue to discover, split, run, and retry tests while the collector uploads the results.

Leave `BUILDKITE_TEST_ENGINE_UPLOAD_RESULTS` unset, or set it to `false` if it is enabled elsewhere in your pipeline:

```sh
export BUILDKITE_TEST_ENGINE_UPLOAD_RESULTS=false
```

Some runner-specific features require an installed collector package. In those cases, let the collector upload the results and keep built-in upload off. See the [runner guides](#runner-guides) and [test collector docs](https://buildkite.com/docs/test-engine/test-collection) for details on your framework.

### Relay OpenTelemetry traces

For test collectors and OpenTelemetry SDKs that export OTLP/HTTP protobuf
traces, bktec can receive those traces on loopback and relay them to Buildkite.
Enable it on `bktec run` with:

```sh
export BUILDKITE_TESTS_OTLP_RELAY=true
```

The relay injects the standard `OTEL_EXPORTER_OTLP_TRACES_*` configuration into
the test process, acknowledges local exports immediately, and retries delivery
to Buildkite in the background. It obtains and refreshes the upstream credential
through `buildkite-agent oidc request-token`, reusing bktec's own OIDC-minted
collector upload token when one exists; `--no-oidc` cannot be used with the
relay. Exporters authenticate to the relay with a random, per-run local
credential; existing collector upload credentials are left unchanged.

A transient credential failure (endpoint outage, timeout) never fails the job:
the relay starts anyway, buffers traces, and keeps retrying in the background,
reporting any traces it had to drop when the run ends. The job only fails at
startup when the Buildkite API positively refuses to issue the token (agent
exit status 77, e.g. a disallowed audience), since that cannot succeed by
retrying.

After the final test attempt, bktec spends at most 10 seconds draining queued
requests and prints the number of forwarded and dropped requests. It warns
`TEST RESULTS MISSING` for test-result requests dropped at the deadline, or
`TEST RESULTS MAY BE MISSING` for unlabelled or unknown-stream requests.
Requests over 900 KiB are rejected synchronously.

Child requests have their own queue and forwarding worker, so a slow or
throttled child upload cannot block accepted test results. Test, unlabelled and
unknown streams share the results worker. Both queues share a 64 MiB budget
(including in-flight requests and per-request overhead), with children limited
to 32 MiB to leave room for test results. A full shared budget or child queue
returns HTTP 429 so the SDK can apply backpressure. Accepted requests remain
in memory only.

#### Batch relay requests

Without batching, each worker forwards one request at a time. Fast suites can
queue more requests than the relay can deliver before the 10-second drain
deadline. To reduce HTTP uploads, opt in with
`BUILDKITE_TESTS_OTLP_RELAY_BATCHING=true` or `--otlp-relay-batching` alongside
the relay setting above. Batching is off by default.

A **request** is one OTLP/HTTP export exactly as a collector sent it, possibly
gzipped. A **batch** is a `TraceRequestBatch` protobuf holding those requests
byte for byte, grouped by **span stream**: `test`, `child` or unlabelled, from
the `Buildkite-Tests-Span-Stream` header. The relay sends batches to the same
`POST /v1/traces` endpoint with
`Content-Type: application/vnd.buildkite.otlp-trace-batch.v1+protobuf`.
The receiver checks the whole batch, then publishes each request as its own
Kafka record. Keeping requests unchanged leaves ingestion and the Kafka
contract unchanged.

Batches contain at most 750 KiB including framing and 1,000 requests. The relay
waits up to 250 ms from the oldest test or unlabelled request, or 1 s for child
requests, and sends immediately when draining. A request too large for a batch
goes on its own. Unknown span-stream labels are kept separate when batching
and use the unlabelled wait time.

If the receiver returns HTTP 415 Unsupported Media Type for a batch, the relay
logs once, turns batching off for the rest of the run, and resends those requests
one at a time. Their bodies, compression and span-stream headers stay unchanged;
the 415 itself does not count as a refusal or drop.

Deploy child rate limiting
([buildkite/buildkite#37675](https://github.com/buildkite/buildkite/pull/37675)),
then receiver batch support
([buildkite/buildkite#37677](https://github.com/buildkite/buildkite/pull/37677)),
then a bktec release with batching support, before enabling it per pipeline.
The receiver counts a child batch as N requests against the child rate limit;
child HTTP 429 responses cannot delay test results in the separate worker.

Batches retry as a whole. A partial Kafka publish or a lost response can cause
up to N duplicate records when a batch of N requests is retried; stable request
IDs are planned to address this. A permanent refusal drops every request in
the batch.

With batching enabled, the summary adds per-stream requests in, uploads out,
requests per upload (p50 and max), queue wait (p50 and max), and drain time.
Uploads out and requests per upload count HTTP attempts, including retries,
refusals and a rejected batch before fallback. Queue wait measures accepted
requests until their first HTTP attempt, not subsequent retry backoff. Drain
time runs from shutdown until the stream's last pending request completes or
is dropped (zero if none were pending).
Unknown streams are included in unlabelled statistics. Percentiles use bounded
reservoir samples; maxima and counters are exact.

#### Relay resource attribute

The child resource also receives
`buildkite.otlp.endpoint=<loopback URL>` through
`OTEL_RESOURCE_ATTRIBUTES`. This is a Buildkite-specific attribute—OpenTelemetry
does not define a semantic convention for the relay route—and lets stored spans
show that their SDK exported through bktec without modifying the opaque OTLP
payload in the relay.

### Plan identifier

`--plan-identifier` (or `BUILDKITE_TEST_ENGINE_PLAN_IDENTIFIER`) sets the
identifier the `plan` command generates the plan under. The identifier is the
plan's server-side cache key: distinct values produce distinct plans, while
reusing a value returns the previously cached plan for that identifier.

Inside a Buildkite build you don't need to set this; the identifier defaults to
`${BUILDKITE_BUILD_ID}/${BUILDKITE_STEP_ID}`. Supply `--plan-identifier`
explicitly when generating a plan **off-agent** (for example, running it in your
local development environment or on your own machine). Doing so also removes the
need to set `BUILDKITE_BUILD_ID` and `BUILDKITE_STEP_ID`, which are otherwise
required.

> [!IMPORTANT]
> The identifier must be unique per **step**, not just per build. It is the
> cache key for the plan, so two steps sharing an identifier get the *same*
> cached plan, and the second step runs the first step's test split instead of
> its own. The default `${BUILDKITE_BUILD_ID}/${BUILDKITE_STEP_ID}` includes the
> step id for exactly this reason. When setting it yourself, use a unique value
> per request; a UUIDv7 works well, but any unique string is fine.

```sh
# UUIDv7 via Python (3.14+); use uuid4() on older versions
./bktec plan --json --plan-identifier "$(python3 -c 'import uuid; print(uuid.uuid7())')"

# UUIDv4 via uuidgen (preinstalled on macOS and most Linux)
./bktec plan --json --plan-identifier "$(uuidgen)"
```

`bktec run` accepts the same flag. It fetches the plan cached under the
identifier, or, on a cache miss, creates and caches one under it. A reused
identifier therefore returns the previously cached plan even if the inputs have
changed, so keep the value unique per distinct plan.

### Inspecting the full plan

`--plan-out` makes `bktec plan` write the full test plan without running any
tests. Unlike `--json`, which emits only the plan identifier and parallelism,
`--plan-out` writes the whole plan: the tasks, the per-node breakdown of tests,
the muted and skipped tests, and the timing metadata. It takes a destination:
`-` for stdout, or a file path.

```sh
./bktec plan --plan-out -            # stdout
./bktec plan --plan-out plan.json    # a file
```

The human-readable planning summary and any warnings are written to stderr, so
stdout carries only the plan. `--json`, `--plan-out` and `--pipeline-upload`
are mutually exclusive; choose one.

Both `plan` and `run` distinguish this invocation's requested selection and
split settings (`Requested`) from the returned `Selection summary` and `Split
summary`. The returned plan may be cached: `Using existing plan` identifies a
successful fetch, while a create response makes no claim about cache status.
Returned selection parameters appear only when they differ from this invocation;
matching values do not establish that the invocation created the plan. Ordinary
values use `key = value`; whitespace/control characters are escaped, long values
are bounded, and unknown request payloads are omitted.
Returned strategy names are displayed as bounded, escaped text, including names
introduced by newer servers. Applied/skipped status comes from the returned
metadata, not the strategy name or this invocation's settings.

Selection counts use the backend's eligible denominator, labelled **test
selectors**, even when it includes a mixture of file and example formats.
`Estimated compute` compares selected and candidate cumulative mean durations
using the same candidate-pool median/default fallbacks. It requires supported
metadata and at least 50% candidate timing coverage. Its share is not the
requested duration cutoff or a wall-clock saving; a zero candidate total has no
defined share. It does not use the separate top-level duration estimates.

`Estimated nodes needed` is the pre-cap count and labels the returned sizing
basis (mean or P90 durations, including median/default fallbacks). `Node limit:
capped at N` appears only for an independently binding cap, not merely a reached
limit; tied constraints are not independently binding. The longest-node estimate
uses the actual P90-packed allocation. `P90 durations; target exceeded` compares
that estimate with the target used by sizing, not the mean decision estimate or
whole-build runtime. Sparse-history and unusable-timing sizing do not use the
configured target. Estimates are not runtime guarantees, and zero estimates do
not promise instant execution. Older plans and unknown estimators leave details
unavailable rather than inferring them from current flags. Historical timing
counts and missing-history median/default estimates remain visible separately.

`--plan-out` writes what the server returns, unmodified. If the server cannot
generate a plan it returns an empty plan, which is emitted as-is (a warning is
printed to stderr). Only when the server cannot be reached at all does `bktec`
fall back to a minimal locally-generated plan; this carries the identifier and
parallelism but no tasks (it is not a computed split), and is noted on stderr.

### Saving the plan used by a run

`bktec run --plan-out <path>` writes the full plan before running tests, so
verification tools can compare results against the actual split and selection
without fetching the plan again or managing another API token:

```sh
bktec run --plan-out tmp/test-engine/plan.json
# Or configure the output path through the environment:
BUILDKITE_TEST_ENGINE_PLAN_OUT=tmp/test-engine/plan.json bktec run
```

The flag takes precedence over `BUILDKITE_TEST_ENGINE_PLAN_OUT`. Parent
directories are created and existing files are overwritten. If the file cannot
be created, written, or closed, the run stops before executing tests (exit 16).
Otherwise test execution and exit statuses are unchanged. Unlike `bktec plan`,
`run --plan-out` accepts only file paths: `-` names a literal file, not stdout.

For cached and freshly created plans, the file is the API's full `test_plan`
JSON response, indented with a trailing newline. All server fields are retained,
including `identifier`, `parallelism`, all nodes in `tasks`, test `format`,
`path`, `identifier`, and `value`, and `selection`, `skipped_reason`, and timing
metadata when present. It is saved before node-specific location-prefix
adjustments or retries. Every parallel node writes the entire plan without any
additional network requests; consumers can upload the file from node 0.

When bktec falls back to local splitting (including an empty server error plan),
the file instead records the actual local tasks with an explicit `fallback: true`:

```json
{
  "identifier": "build-id/step-id",
  "parallelism": 2,
  "tasks": {
    "0": {"node_number": 0, "tests": [{"path": "spec/apple_spec.rb"}]},
    "1": {"node_number": 1, "tests": [{"path": "spec/banana_spec.rb"}]}
  },
  "fallback": true
}
```

This is a local full-suite split, not a server selection. Verification tools
should check `fallback` before interpreting the document as a server plan.

### Selector-based test splitting

By default, `bktec` discovers tests and requests a plan by sending runner-specific **selectors**, the values Test Engine looks up when computing a split for the current job. For every runner except gotest, the selector is the same file path that bktec discovers, so selector splitting doesn't change which tests run where, only how that path is reported and matched. gotest is the exception: its selector is a Go package import path from `go list`, and selector splitting replaces the legacy even-count package split with duration-aware splitting, so Go users may see a different (and better balanced) split once historical timing data is available.

> [!NOTE]
> bktec v3 always uses selector splitting for supported runners. Existing bktec v2 releases continue to use file-based splitting; remain on v2 if file-based requests are required.
> The deprecated `--selector-splitting` flag and `BUILDKITE_TEST_ENGINE_SELECTOR_SPLITTING` environment variable are accepted so existing pipeline configuration continues to work, but their values have no effect in v3.

See [Migrating from bktec v2 to v3](./docs/migrating-to-v3.md) for collector requirements, runner-specific changes, and upgrade verification steps.

This is supported for RSpec, Jest, Vitest, Cypress, Playwright, pytest, gotest, Cucumber, and the custom runner.

By default, `bktec` discovers selectors itself using file discovery for every runner except gotest (which uses `go list` output) and custom (which falls back to its configured file pattern). You can instead provide a fixed list of selectors with `--selector-file` (or `BUILDKITE_TEST_ENGINE_SELECTOR_FILE`), a path to a newline-delimited file of selector values:

```sh
export BUILDKITE_TEST_ENGINE_SELECTOR_FILE=selectors.txt
```

#### How selectors are matched

When Test Engine computes a plan, it matches the selectors bktec sends against historical executions tagged with `test.selector.primary`. That tag is attributed automatically when results are uploaded via bktec's built-in upload, or via the Ruby, JavaScript, or Python collector at the minimum version noted in the [runner guides](#runner-guides).

If an execution has no `test.selector.primary` (for example an older collector, or the custom runner), Test Engine falls back to the file name for matching. If no selector history can be matched, Test Engine uses default duration estimates rather than legacy file timings, and bktec prints a warning. Run the tests once to record selector timings, or update to the minimum collector version noted in the runner guides if historical executions should already be available. The file-name fallback strips a configured location prefix on a best-effort basis, so updating matters most if you use a location prefix.

The custom runner is the main case that needs attention, since its selector might not be a file path. See the [custom runner guide](./docs/custom-test-runner.md#selector-based-test-splitting).

See the [runner guides](#runner-guides) for runner-specific selector details and collector requirements.

### Test selection

Manual test selection runs only the tests you list, instead of the full suite.
Set the selection strategy to `manual` and pass the tests as a newline-separated
`selectors` selection parameter:

```sh
bktec run --selection-strategy manual \
  --selection-param "selectors=$(cat tests-to-run.txt)"
```

The strategy and selectors can also be set with environment variables. A
`--selection-param selectors=` or `files=` entry takes precedence over
`BUILDKITE_TEST_ENGINE_SELECTION_SELECTORS`. If the variable is set but empty,
the list is empty and no tests are selected.

```sh
export BUILDKITE_TEST_ENGINE_SELECTION_STRATEGY=manual
export BUILDKITE_TEST_ENGINE_SELECTION_SELECTORS="$(cat tests-to-run.txt)"
bktec run
```

Other `--selection-param` entries are only supported as a repeatable CLI flag.

Each line must match a [selector](#how-selectors-are-matched) as bktec
discovers it (or as listed in `--selector-file`): relative to the directory
bktec runs in, and without any location prefix. For most runners a selector is
a test file path. A leading `./`, surrounding whitespace and blank lines are
ignored. If none of the listed selectors match a test, `bktec run` and
`bktec plan` fail rather than falling back to the full suite. Set
`--fail-on-no-tests=false` (or `BUILDKITE_TEST_ENGINE_FAIL_ON_NO_TESTS=false`)
to warn and pass instead.

The `files` selection parameter is still accepted in place of `selectors`.

`bktec plan` accepts the same flags. The plan is cached under its plan
identifier, so the plan step and every run node that shares the identifier
must pass the same strategy and selector list.

For trying out selection, the `random` strategy runs a random sample of test
files. Pass the fraction to run as `sample_rate`, between 0 and 1:

```sh
bktec run --selection-strategy random --selection-param sample_rate=0.25
```

The sample is fixed per plan identifier, so every node in a step runs the same
sample. If no tests are sampled, bktec runs nothing and the job passes.

The experimental `result_history` strategy asks Test Engine to skip tests that
previously passed with the same inputs, using
[uploaded Jest dependencies](./docs/jest.md#upload-dependencies). It can skip
tests whose untracked inputs changed, so run the full suite on your default
branch. To opt in, use `--selection-strategy result_history` with `bktest run`
or `bktest plan`:

```sh
bktest run --selection-strategy result_history
```

If `bktest` can't get usable dependency fingerprints, or if the job uploads
dependencies but its API access token isn't from OIDC, it requests the full suite.
If Test Engine selects zero tests, `bktest` runs nothing. It doesn't report
previous passes as new results.

#### Git metadata

When a selection strategy is set, `plan`, `run` and `pool` also collect git
metadata from the current repository and send it with the plan request. This
includes:

- commit information (SHA, author, committer, message)
- diff data against the merge base with the base branch: files changed,
  numstat, and the **full `git diff`**, which contains your source changes
- context fields (branch name, base branch, pipeline slug, build UUID)

With `--selection-strategy result_history`, `bktest run` and `bktest plan`
collect commit and context fields but skip all diff data. They send dependency
fingerprints even when you opt out of Git metadata collection.

To opt out, for example because of large diffs, request size, or not wanting
to send source diffs, pass `--collect-git-metadata=false` or set:

```sh
export BUILDKITE_TEST_ENGINE_COLLECT_GIT_METADATA=false
```

Set the opt-out for the whole build (for example as a pipeline-level `env`),
not on individual steps. The pool request, including its metadata, identifies
the pool, so nodes that disagree on the opt-out get a pool conflict error.

The diff is computed against a base branch, resolved in this order:

1. `--metadata base_branch=<branch>`
2. `BUILDKITE_PULL_REQUEST_BASE_BRANCH` (set by Buildkite on pull request builds)
3. `<remote>/HEAD`, then `<remote>/main`, then `<remote>/master`

`<remote>` is `origin` unless you set `--remote` (or
`BUILDKITE_TEST_ENGINE_REMOTE`). Most repositories don't need to configure
anything. Set `base_branch` if your default branch has another name (for
example `develop` or `trunk`) and `<remote>/HEAD` isn't set, or if bktec warns
that it couldn't resolve the base branch. That warning doesn't affect which
tests manual selection runs, but setting the base branch keeps the collected
metadata accurate.

To pass additional metadata or override auto-collected values, see the
[Manual Metadata Overrides](./docs/manual-metadata-overrides.md) guide.

### Where to go next

- Configure the runner-specific command and result output for your test framework.
- Inspect a generated plan with `bktec plan --plan-out -` when you need to understand how work was split.
- Choose one result upload method so future runs have timing data: enable built-in upload with `BUILDKITE_TEST_ENGINE_UPLOAD_RESULTS=true`, or let a Buildkite Test Collector upload the results and leave this environment variable unset or set to `false`.
- Configure retries, muting, or skipping where your runner supports them.
- Use `BUILDKITE_TEST_ENGINE_DEBUG_ENABLED=true` when troubleshooting authentication, uneven splits, or runner command issues.
- Run `bktec --help`, `bktec run --help`, or `bktec plan --help` for the current CLI options.

You can also find example configurations and usage instructions for each test runner in the [examples repository](https://github.com/buildkite/bktest-examples).

### Runner guides

- [Jest](./docs/jest.md)
- [Vitest](./docs/vitest.md)
- [Playwright](./docs/playwright.md)
- [Cypress](./docs/cypress.md)
- [pytest](./docs/pytest.md)
- [go test](./docs/gotest.md)
- [RSpec](./docs/rspec.md)
- [Cucumber](./docs/cucumber.md)
- [Custom Test Runner](./docs/custom-test-runner.md)

### Debugging

To enable debug mode, set the `BUILDKITE_TEST_ENGINE_DEBUG_ENABLED` environment variable to `true`. This will print detailed output to assist in debugging bktec.

### Terminal status

In a terminal, `bktest` reports whether it's working, done, or failed with the [OSC 7501 program status protocol](https://www.superlogical.com/rex/docs/build/program-status), so terminals that support it can show it, such as in a tab. A failure includes a short summary, such as `3 failed, 120 passed`. Reports are off in CI and when stderr isn't a terminal. Set `BUILDKITE_PROGRAM_STATUS=false` to turn them off, or `true` to always send them.

When reporting is enabled, each test run gets a unique record, such as `bktest/run/<run-id>`. `bktest` passes the full record ID to test processes as `BKTEST_PROGRAM_STATUS_PARENT_ID` so collectors can group individual failures under the right run.

### Possible exit statuses

bktec may exit with a variety of exit statuses, outlined below:

- If there is a configuration error, bktec will exit with
  status 16.
- If the test runner (e.g. RSpec) exits cleanly, the exit status of
  the runner is returned. This will likely be 0 for successful test runs, 1 for
  failing test runs, but may be any other error status returned by the runner.
  If Vitest exits with status 0 but non-muted test failures remain from an
  earlier attempt, bktec exits with status 1.
- If the test runner is terminated by an OS level signal, such as SIGSEGV or
  SIGABRT, the exit status returned will be equal to 128 plus the signal number.
  For example, if the runner raises a SIGSEGV, the exit status will be (128 +
  11) = 139.

## Development

Open CLI issues and pull requests in [buildkite/bktest](https://github.com/buildkite/bktest).
Make changes here rather than editing generated Go source in the legacy repo.
The Go command lives in `cmd/bktest`. Build it from the repository root with
`go build ./cmd/bktest`. See the [CLI import and delta runbook](./docs/cli-import.md)
for the relationship between the canonical and legacy trees.

Make sure you have Go, Ruby, and Node.js installed in your environment. You can follow the installation guides for each of these tools:

- [Go Installation Guide](https://golang.org/doc/install)
- [Ruby Installation Guide](https://www.ruby-lang.org/en/documentation/installation/)
- [Node.js Installation Guide](https://nodejs.org/en/download/package-manager/)

Once you have these dependencies installed, run `bin/setup` to install dependencies for the sample projects for testing purposes.

`bin/setup` installs pytest into a `.venv` virtualenv. If you use [mise](https://mise.jdx.dev), run `mise trust` once and it activates `.venv` whenever you're in this directory, so `pytest` and `go test` work without extra steps. Otherwise, run `source .venv/bin/activate` first.

To test, run:
```sh
./bin/test
```
