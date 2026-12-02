# bktest

This public repository holds the `bktest` CLI (Go, at the root) and eight Test Engine collectors, each in its own directory with its own toolchain, CI pipeline and release. Each collector directory has an `AGENTS.md` with its commands; read it before working there.

## House rules

- This repository is public. Keep customer names, internal URLs, Buildkite build links and build numbers, Linear issue IDs and Amp thread links out of commits, pull requests, docs and code comments. Describe a security fix by the behavior it changes, such as "redact credentials from debug output", and never call it a vulnerability; report vulnerabilities as [SECURITY.md](SECURITY.md) describes.
- Write commit subjects as one-line Conventional Commits in the imperative, scoped to the collector when there is one: `fix(javascript): support Mocha 12 reporters`, `docs(ruby): ...`, `chore(orb): ...`. Leave the body empty and remove the `Amp-Thread-ID` and `Co-authored-by` trailers that Amp adds.
- `bktest` is the CLI's name; `bktec` is its earlier name and remains a supported alias. Write `bktest` in new docs, help text and changelog entries. Keep `bktec` where it is a literal identifier: package, formula and Files names, `BKTEC_*` variables, the `X-Bktec-Session` header, the upload `collector: bktec` value and command names in diagnostics. Never describe `bktec` as deprecated.
- Each collector releases independently from a prefixed tag such as `test-collector-python/v1.10.0`. Follow [RELEASING.md](RELEASING.md); pushing tags and publishing packages need a maintainer.

## CLI

- `cmd/bktest` owns flags and environment variable bindings. `internal/command` orchestrates `run`, `plan` and `pool`; `internal/plan` handles selection and splitting; `internal/runner` adapts each test runner, with `DetectRunner` mapping runner names to implementations.
- Runner fixture projects live in `internal/runner/testdata/<runner>`, not in the collector directories. The Ruby and Python runner contracts run against the in-tree collectors, so a collector change can break CLI CI.
- The README's runner feature table is generated: after changing a runner's `SupportedFeatures`, run `go run ./util/supported_features` and replace the table under the `DO NOT MANUALLY EDIT` comment with its output.
- Use the Go version in `.tool-versions`. `go build ./cmd/bktest` builds for your platform; CI also builds Linux, macOS and Windows, so check platform-specific changes with `CGO_ENABLED=0 GOOS=windows go build -o /dev/null ./cmd/bktest`.
- Lint with the CI version: `go run github.com/golangci/golangci-lint/v2/cmd/golangci-lint@v2.14.0 run`.
- Packages that don't run a test runner pass with no setup, for example `go test ./internal/plan ./internal/api ./internal/config ./cmd/bktest`.
- `internal/runner` and `internal/command` run real runners against the fixtures. Without them, those packages fail with errors such as `exec: "rspec": executable file not found`, not skips. Run `bin/setup` first, with no other virtualenv active so that it creates the root `.venv`; it installs `gotestsum` (into `$(go env GOPATH)/bin`, which must be on `PATH`), Bats and the fixtures' Node, Ruby and Python dependencies in 2 to 3 minutes. Orb setup does not run it. `bin/setup` continues past failed steps and always exits 0, so read its output; on Debian 13, Playwright's browser dependency install fails. Then run the whole suite with `bin/test` (about 90 s).
- On macOS, set `TMPDIR=/tmp` for tests that open Unix sockets, such as `internal/runnerexec`. The default macOS temporary path makes socket paths too long, and the tests fail with `bind: invalid argument`.
- The runner contracts need no credentials: `bash .buildkite/cli/test.sh python` (with the root `.venv` active; it installs the in-tree Python collector) and, after `bundle install` in `test-collector-ruby`, `bash .buildkite/cli/test.sh ruby`. `bin/e2e <runner>` talks to a real Test Engine suite and needs `BUILDKITE_ORGANIZATION_SLUG`, `BUILDKITE_TEST_ENGINE_API_ACCESS_TOKEN` and `BUILDKITE_TEST_ENGINE_SUITE_SLUG`; it is not part of CI.
- Release tooling under `packaging/cli` has its own tests: `python3 -B -m unittest discover -s packaging/cli`.

## CI

- CI is Buildkite only. `.buildkite/pipeline.yml` uploads a project's pipeline only when that project's files change: `.buildkite/pipeline.cli.yml` for the CLI and `<collector>/.buildkite/pipeline.yml` for each collector. CI uses no stored secrets.
- `.buildkite/pipeline.release.yml` rehearses a project's release on untagged builds when that project changes; only tags publish.
- No GitHub Actions run. Workflows under collector `.github/workflows/` directories were inherited from the old repositories and are inactive.

## In an orb

- `.agents/setup` installs every collector's toolchain and dependencies from `.agents/mise.toml`, which follows the collectors' pins and CI images rather than the root `.tool-versions`. When a collector's toolchain requirement changes, update `.agents/mise.toml` to match.
- If `ruby`, `cargo`, `dotnet`, `mix`, `swift` or `java` is missing, activate the toolchains with `eval "$(~/.local/bin/mise -C .agents env -s bash)"` from the repository root. If that fails, read the end of `/home/user/.cache/amp/logs/setup.log` before installing anything yourself.

## CHANGELOG.md

These rules cover the CLI's root `CHANGELOG.md`. In a collector, follow the format of that collector's changelog.

Write changelog entries for bktest users, not for reviewers of the PR. Match the style of entries before 2.4.0 and the tightened 3.2.0 entries: short, plain, and outcome-focused.

- Add entries under `## Unreleased`, one bullet per user-visible change. If several PRs make up one feature, keep one bullet for that feature and update it; don't add a bullet per PR.
- Include only material changes: new features, behavior changes, notable bug fixes, deprecations, and breaking changes.
- Omit internal-only changes with no user-visible behavior change, such as refactors, test changes, dependency or tooling cleanup, and CI changes.
- Aim for one or two sentences per bullet. Start with a verb such as Add, Change, Fix, Remove, or Support.
- Say what users can now do or what behaves differently. If it fixes a bug, briefly say what was wrong before.
- Mention a consequence for existing users only when it changes what they see, such as an env var that was ignored and now takes effect. Mention required server support in one short sentence.
- Skip implementation details, such as API response fields, request contents, retry or lease internals, or every flag, env var, and edge case. Name a flag or env var only when users need it to use the change. Put full usage in the README or `docs/` and link there.
- Mark breaking changes with `⚠️ **BREAKING:**` and state the required user action in one sentence. Link to a migration guide if one exists.
- Do not rewrite released entries unless asked.

Good:

```
- Add support for the Cucumber test runner.
- Fix issue where the run would pass despite errors outside of tests, such as syntax or runtime errors.
- When a selection matches no tests, `bktest run` and `bktest plan` warn and run nothing instead of falling back to the full suite. Error plans still fall back.
- ⚠️ **BREAKING:** `bktest pool run` now requires a pool created once by `bktest pool plan`. Pass it to workers with `--pool-id`; see [Create the pool](./docs/pool-run.md#create-the-pool-with-bktec-pool-plan).
```

Too verbose: two bullets for the pool commands that list exported env vars, lease timing, signal handling, and fallback rules. That detail belongs in `docs/pool-run.md`. Also too verbose: a bullet that quotes API fields like `selection.applied: true` instead of saying what users see.
