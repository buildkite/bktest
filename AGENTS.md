# bktest

This public repository holds the `bktest` CLI, written in Go at the root, and the eight Test Engine collectors that customers run in their CI. Each collector has its own toolchain, CI pipeline, release, and `AGENTS.md`; read that file before working in its directory.

## Rules

- The repository is public, so keep customer names out of commits, pull requests, docs, and code comments. Report suspected vulnerabilities privately, as [SECURITY.md](SECURITY.md) describes. Until a security fix is disclosed, describe it by the behavior it changes, such as "redact credentials from debug output", not as a vulnerability.
- Call the CLI `bktest` in new docs, help text, and changelog entries. `bktec` is its earlier name and remains a supported alias, so never call it deprecated. Keep `bktec` where it's a literal identifier: package, formula, and Buildkite Files names, `BKTEC_*` variables, the `X-Bktec-Session` header, the `collector: bktec` upload value, and command names in diagnostics.
- Record each user-visible change in its project's `CHANGELOG.md`, if it has one, following [writing changelog entries](.agents/skills/writing-changelog-entries/SKILL.md).
- Each project releases from its own tag, such as `test-collector-python/v1.10.0`, as [RELEASING.md](RELEASING.md) describes. Only maintainers push release tags or publish packages.

## Job log failure markers (OSC 7501)

- Give each failed execution one navigation stop. Retries and parameterized cases get distinct IDs, even when names match. Multiple assertions in one attempt share a marker.
- Wrap the framework's existing failure block with `working` and `error` on the same ID. If the collector can't reliably bracket that output, mark one named line on stderr instead. Don't duplicate tracebacks or guess where another formatter's output ends.
- Give each `bktest` invocation a fresh parent ID. Collectors nest their IDs under a valid `BKTEST_PROGRAM_STATUS_PARENT_ID` and use standalone IDs otherwise. This lets the log viewer prefer individual failures over that run's summary without hiding another run's failures.
- For the CLI fallback, highlight the Failed Tests header through the last failed test. Keep skipped tests outside the range. When there are no named failures, mark only the diagnostic line.
- Respect `BUILDKITE_PROGRAM_STATUS` and check the stream receiving the marker before enabling it automatically. Keep markers out of machine-readable reports. A failed write must not change test outcomes, exit codes or uploads.
- Bound marker metadata to a test name and short failure category. Truncate at UTF-8 boundaries and keep assertion values, captured output and backtraces out of metadata.
- Verify real runner output with passing, failing, skipped and retried tests. In the job log, check the highlighted lines and failure navigation, including two consecutive runs where only one has collector markers. Decoding the sequences alone won't catch a misplaced highlight.

## CLI

- `cmd/bktest` owns flags and environment variable bindings. `internal/command` runs `run`, `plan`, and `pool`; `internal/plan` handles selection and splitting; and `internal/runner` adapts each test runner, with `DetectRunner` mapping runner names to implementations.
- Each runner's fixture project is in `internal/runner/testdata/<runner>`. The Ruby and Python runner contracts run against the in-tree collectors, so a collector change can break CLI CI.
- Build with `go build ./cmd/bktest`. Release builds set the version in `packaging/cli/build.sh`, and the Homebrew formula's test expects `bktest --version` to print `v<version>`. CI also builds for macOS and Windows, so check platform-specific code with `CGO_ENABLED=0 GOOS=windows go build -o /dev/null ./cmd/bktest`.
- Lint with CI's version: `go run github.com/golangci/golangci-lint/v2/cmd/golangci-lint@v2.14.0 run`.
- Packages that don't run a test runner need no setup: `go test ./internal/plan ./internal/api ./internal/config ./cmd/bktest`.
- Most tests in `internal/runner` and `internal/command` run real test runners and fail when one is missing; a few Python tests skip instead. Run `bin/setup` once (2 to 3 minutes), then `bin/test` (about 100 seconds).
- Before `bin/setup`, install Yarn Classic, deactivate any virtualenv other than the root `.venv`, and put the directory `go install` writes to on `PATH`. On Linux, install Bats 1.14.0 first, as `.buildkite/cli/Dockerfile` does; the older Bats that `bin/setup` installs from apt can fail a custom runner test. `bin/setup` exits 0 even when a step fails, so read its output. On Debian 13, its Playwright `install-deps` step fails, and the tests pass without it.
- `bin/setup` installs the released Python collector, but CI tests the in-tree one. To match CI, run `pip install ./test-collector-python` with the root `.venv` active.
- On macOS, run tests that open Unix sockets, such as `internal/runnerexec`, with `TMPDIR=/tmp`. The default temporary path is too long, and they fail with `bind: invalid argument`.
- CI runs the Ruby runner contract for every CLI or Ruby collector change: run `bash .buildkite/cli/test.sh ruby` from the repository root after `bundle install` in `test-collector-ruby`. After changing the Python collector, run `bash .buildkite/cli/test.sh python` with the root `.venv` active. Neither needs credentials.
- To try `plan` or `run` without Test Engine, point `--base-url` at a fake server, as the tests in `cmd/bktest/cli_test.go` do.
- The README's runner feature table is generated. After changing a runner's `SupportedFeatures`, replace the table under `DO NOT MANUALLY EDIT` with the output of `go run ./util/supported_features`.
- Test the release tooling in `packaging/cli` with `python3 -B -m unittest discover -s packaging/cli` (about 2 seconds).

## CLI release PRs

- A CLI release PR only adds `## X.Y.Z - YYYY-MM-DD` directly below `## Unreleased` in the root `CHANGELOG.md`, leaving Unreleased empty. Title the commit and PR `Release bktest X.Y.Z`. Maintainers push the `vX.Y.Z` tag on the merge commit, as [the CLI release guide](docs/cli-release.md) describes.
- Compare against the latest stable tag: `git tag -l 'v3.*' --sort=-v:refname | grep -v -- -rc | head -1`. Check that each user-visible CLI change since then has an Unreleased entry, and that no entry already shipped in that tag (`git diff <tag> origin/main -- CHANGELOG.md`).
- Bump the minor version when any entry adds a feature, flag or option, and the patch version when every entry is a fix.
- In the PR description, list the PRs merged since the tag that touch `cmd/`, `internal/`, `go.mod` or `go.sum`, one bare reference per bullet, such as `- #123`; GitHub shows each title. This lists them:

  ```sh
  for m in $(git log --format=%h --merges --first-parent <tag>^{}..origin/main); do
    [ -n "$(git diff --name-only $m^1 $m -- cmd internal go.mod go.sum)" ] && git log -1 --format=%s $m
  done
  ```

## CI and end-to-end checks

- CI runs only on Buildkite, with no stored secrets. `.buildkite/pipeline.yml` uploads `.buildkite/pipeline.cli.yml` when the CLI changes and `<collector>/.buildkite/pipeline.yml` when a collector changes. Those files hold the exact commands CI runs.
- The separate `bktest-release` pipeline rehearses releases on untagged builds for the projects in `.buildkite/pipeline.release.yml`; only tags publish.
- CI runs each project's version matrix. Locally, test with the installed toolchain unless your change targets a specific version or the project's `AGENTS.md` names one.
- The `.github/workflows/` files in collector directories came from the old repositories and don't run.
- `bin/e2e rspec` runs the CLI against a real Test Engine suite and needs `BUILDKITE_ORGANIZATION_SLUG`, `BUILDKITE_TEST_ENGINE_API_ACCESS_TOKEN`, and `BUILDKITE_TEST_ENGINE_SUITE_SLUG`.
- The [bktest-examples](https://github.com/buildkite/bktest-examples) pipeline runs every example against Test Engine and checks what it records. Use it to test CLI and collector releases, as its [maintainer guide](https://github.com/buildkite/bktest-examples/blob/main/.buildkite/README.md) describes.

## In an orb

- JavaScript (including browsers), Python, Ruby, Rust and .NET dependencies are preinstalled. Before testing Android, Elixir or Swift, run `.agents/setup-collector <name>` once from the repository root with `android`, `elixir` or `swift`.
- After dependency changes, rerun `.agents/setup-collector <name>` for that collector. Use the lowercase name (`dotnet` for .NET).
- `.agents/setup` installs the toolchains pinned in `.agents/mise.toml`, which follow the collectors' CI rather than the root `.tool-versions`. Update those pins when a collector's toolchain requirement changes.
- If `ruby`, `cargo`, `dotnet`, `mix`, `swift`, or `java` is missing, start the command with `eval "$(~/.local/bin/mise -C .agents env -s bash)" &&` from the repository root. If that fails, read the end of `/home/user/.cache/amp/logs/setup.log` before installing anything.
- Orb setup doesn't run `bin/setup`; run it yourself before the full CLI suite.
- Orbs have no Android device or emulator, so they run only the Android collector's JVM tests.
