# CHANGELOG

## Unreleased

* Fix `ArgumentError` when using WebMock 3.37.0 or later with HTTP clients
  such as Typhoeus.

## v2.18.0

* Add a separate OSC 7501 marker for each failed RSpec example, Minitest test
  or Cucumber scenario so you can jump to each failure in supported logs.

## v2.17.2

* Fix the collector failing to load in Bundler apps on Ruby 4.0 that don't already depend on `logger`.
* Fix `ThreadError: deadlock; recursive locking` when SIGINT or SIGTERM
  interrupts `buildkite-rspec` while it waits for more work.
* Fix missing test result uploads on Minitest 6.

## v2.17.1

* Failed tests with no instrumented work no longer send OpenTelemetry phase
  spans (`test.setup`, `test.body`, and `test.teardown`) to Buildkite, reducing
  billable child span ingest for uninstrumented suites. Test spans still carry
  the failure status and exception events. The trace identifies the failing
  phase only when it grouped a tracked child span.

## v2.17.0

* Export an OpenTelemetry `test.execution` span for examples that RSpec fails
  without running them, such as every example under a failing
  `before(:context)` hook. These spans carry the failure but time only its
  reporting and have no phase spans.
* Keep OpenTelemetry test span and event attributes (execution identity, result,
  and failure detail) when the process sets `OTEL_ATTRIBUTE_COUNT_LIMIT`,
  `OTEL_SPAN_ATTRIBUTE_COUNT_LIMIT`, or `OTEL_EVENT_ATTRIBUTE_COUNT_LIMIT`
  below the collector's needs.
* `buildkite-rspec` writes formatter `--out` files per batch instead of
  overwriting them, so earlier batches' output is no longer lost. A `%{batch}`
  placeholder in the path is replaced with the batch ID; otherwise the file name
  is prefixed with it (`--out tmp/rspec.json` writes `tmp/<batch>-rspec.json`).
  This applies to command-line and options-file formatters.

* Add `test.setup`, `test.body`, and `test.teardown` phase spans under each
  OpenTelemetry `test.execution` span. Instrumented child spans nest under the
  phase they ran in, each phase records its failures, and phase spans bypass
  `otel_span_filter`. Only phases that grouped a span or failed are exported,
  so examples with no instrumented work add no child spans.
  `Buildkite::TestCollector.annotate` records on the `test.execution` span
  rather than the current span, and does nothing outside an example.
* Send a `Buildkite-Tests-Span-Stream` header on every OpenTelemetry export:
  `test` on requests carrying `test.execution` spans and `child` on requests
  carrying child and phase spans. Relays between the collector and Buildkite
  should forward it.

## v2.16.0

* Report `code.line.number` for shared example inclusions (`it_behaves_like`,
  `include_examples`, `include_context`) in OpenTelemetry test spans; the line
  was previously omitted because RSpec's inclusion location includes the frame
  label.
* Prevent OpenTelemetry export failures outside `StandardError`, including
  WebMock network-blocking errors, from failing the test suite.
* Add the OTLP endpoint host to WebMock's allow list when WebMock is loaded.
* Validate OpenTelemetry run keys before export and fall back to the JSON upload
  with a warning when they are invalid (or report that results cannot be
  uploaded when no JSON token is available).
* Ignore empty `BUILDKITE_ANALYTICS_*` metadata overrides so they do not replace
  values detected from the CI environment.
* Read bktec's relay credential from `BUILDKITE_TESTS_OTLP_TOKEN` and stop
  reading `OTEL_EXPORTER_OTLP_*_HEADERS`, so credentials the process configures
  for other OpenTelemetry destinations are never sent to Buildkite.
* Pin OpenTelemetry export to gzip, peer-verified HTTPS, and the system
  certificate store, ignoring process-wide `OTEL_EXPORTER_OTLP_*` transport
  overrides. Requires `opentelemetry-exporter-otlp` 0.29+; older versions fall
  back to the JSON upload with a warning.
* Reduce the experimental OpenTelemetry test span batch size from 512 to 120 so
  a batch of failures with maximum-length output fits the server's 900 KiB
  request limit. Override the batch and queue sizes with
  `BUILDKITE_TESTS_OTEL_TEST_SPAN_BATCH_SIZE` and
  `BUILDKITE_TESTS_OTEL_TEST_SPAN_QUEUE_SIZE`; invalid values warn and use
  the defaults.
* Override the OpenTelemetry child span batch and queue sizes with
  `BUILDKITE_TESTS_OTEL_CHILD_SPAN_BATCH_SIZE` and
  `BUILDKITE_TESTS_OTEL_CHILD_SPAN_QUEUE_SIZE`, and warn when child spans are
  dropped instead of discarding them silently. `test.execution` results are
  unaffected by child span drops.
* Set every OpenTelemetry batch processor option explicitly, including the export
  timeout and starting the export thread on boot, so `OTEL_BSP_*` and
  `OTEL_RUBY_BSP_START_THREAD_ON_BOOT` no longer affect Buildkite export.
* Truncate OpenTelemetry test span attributes to 10,243 characters (test names
  keep the same identity as the JSON upload), exception messages to 10,243
  characters, other event attributes to 16,384 characters, events to the newest
  100 per span, and the failure summary in the span status to 1,024 characters.
* **Breaking change to the experimental OpenTelemetry support:** opt-in
  submission is now OTLP-only for RSpec. `otel_enabled: true` submits executions
  as spans without also uploading legacy JSON, and the separate `otel_only`
  option has been removed (passing it now raises `ArgumentError`). OpenTelemetry
  remains off by default, so suites that never opted in are unaffected. When
  OpenTelemetry cannot be used, the collector warns and uploads JSON instead:
  at configure time for a non-RSpec hook, and at suite start when the
  OpenTelemetry gems are missing or Ruby is older than 3.3. Without a token,
  `otel_enabled` stays off and nothing is exported, the same as the JSON path,
  which skips uploading without a token. When only `BUILDKITE_TESTS_OTLP_TOKEN`
  held the credential, the fallback warning says results will not be uploaded,
  since the JSON path has no token to use. Execution name
  affixes (`BUILDKITE_ANALYTICS_EXECUTION_NAME_PREFIX`/`SUFFIX`) and custom
  `env:` values have no OTLP equivalent and are not sent when `otel_enabled` is
  on; the JSON upload that carried them in the old dual mode no longer happens.
* **Breaking change to the experimental OpenTelemetry support:** remove the
  `otel_instrumentations` option (passing it now raises `ArgumentError`). It
  only accepted `nil` or `[]`, and `[]` skipped installing the instrumentation
  gems the suite had already required. Choose instrumentation by requiring the
  gems you want; the collector installs every registered instrumentation when it
  configures the SDK, and installs none when the suite configures the SDK
  itself. There is no replacement switch that disables all instrumentation at
  once: to skip one gem your bundle requires anyway, set the SDK's
  `OTEL_RUBY_INSTRUMENTATION_<NAME>_ENABLED=false`; to skip them all, configure
  the SDK yourself without `use_all` (see [Choosing
  instrumentation](docs/opentelemetry.md#choosing-instrumentation)).
* Warn prominently, usually naming the HTTP status or connection error, the first
  time Buildkite rejects or the collector drops `test.execution` spans, since
  OTLP is now the only upload path. A test span that could not be started counts
  as dropped too. When more are dropped after that, report the total at the
  suite-end flush and again at process exit for anything still draining.
* Keep stable suite, CI worker/run, and VCS identity on OpenTelemetry resources,
  while moving Test Engine run metadata, framework details, and configured tags
  to each `test.execution` span. Child spans no longer carry execution-only
  metadata as duplicated resource attributes.
* Send the Ruby version and configured location prefix with OpenTelemetry test
  executions so OTLP-only uploads retain their classic upload tags and selector
  paths.
* Add `otel_span_filter` to drop selected OpenTelemetry child spans before they
  are queued for export. `test.execution` spans are never filtered, and a
  filter that fails retains the span and warns once. Passing a value that does
  not respond to `call` raises `ArgumentError` at configure time.

## v2.15.0

* Add [experimental, opt-in OpenTelemetry trace export](docs/opentelemetry.md)
  for RSpec suites. Both modes share execution spans and run resources while
  preserving execution roots; `otel_only` skips legacy trace capture and JSON
  uploads. Standard OTLP header environment variables are supported for export
  authentication. Export requires Ruby 3.3 or newer and the OpenTelemetry SDK
  and OTLP exporter gems.

* Automatically tag executions with `ci.worker.id` from `BUILDKITE_AGENT_ID`,
  so failures can be grouped by the agent that ran them. An explicit
  caller-supplied `ci.worker.id` tag still takes precedence.

* Drop support for Ruby 2.x. Ruby 3.0 or newer is now required.

## v2.14.0

* Send `location_prefix` in `run_env`
* Send `test_runner` in `run_env`

**Full Changelog**: https://github.com/buildkite/test-collector-ruby/compare/v2.13.0...v2.14.0

## v2.13.0

* Remove `./` prefix from minitest collector file paths

**Full Changelog**: https://github.com/buildkite/test-collector-ruby/compare/v2.12.0...v2.13.0

## v2.12.0

* Prevent OOM with bounded thread pool and memory cleanup

**Full Changelog**: https://github.com/buildkite/test-collector-ruby/compare/v2.11.0...v2.12.0

## v2.11.0

* Add `location_prefix` option. Allows a file name prefix to be set which will be prepended to `file_name` and `location` in the test results.

**Full Changelog**: https://github.com/buildkite/test-collector-ruby/compare/v2.10.0...v2.11.0

## v2.10.0

* Add support for Cucumber

## v2.9.0

* `Buildkite::TestCollector.tag_execution(key, value)` by @pda in https://github.com/buildkite/test-collector-ruby/pull/240

**Full Changelog**: https://github.com/buildkite/test-collector-ruby/compare/v2.8.0...v2.9.0

## v2.8.0

* Buildkite::TestCollector.tags: specify tags for all executions by @pda in https://github.com/buildkite/test-collector-ruby/pull/235
* Add Ruby 3.4 to Buildkite build matrix by @gchan in https://github.com/buildkite/test-collector-ruby/pull/236

**Full Changelog**: https://github.com/buildkite/test-collector-ruby/compare/v2.7.2...v2.8.0

## v2.7.2

- Fixes RSpec library hook bug introduced in v2.7.1 #230 - @malclocke

## v2.7.1

- Removes test links from job logs
- Rename Test Analytics to Test Engine

## v2.7.0

Features:

- Add configurable span filters #220 - @catkins

Fixes:

- Correctly report HTTP error during upload #223 - @zhming0

## v2.6.1

- Fix missing failed examples if rspec hooks fail #221 - @zhming0

## v2.6.0

- Trace spans can be filtered by minimum duration #215 - @pda

## v2.5.0

- Remove ActiveSupport as a primary dependancy #212 - @pat

## v2.4.0

- Feature release: Output links to Test Analytic tests within the rspec log #209 - @meghan-kradolfer

## v2.3.2

- Add support for Codeship #198 - @swebb
- Restore compatibility with older Ruby versions #201 - @gchan
- Report Ruby version to Test Analytics #203 - @gchan

## v2.3.1

- Log standard error raised during upload #195 - @nprizal

## v2.3.0

- Stop sending execution id and safeguard SecureRandom.uuid #192 - @niceking
- Rescue from StandardError when sending upload request #191 - @niceking
- Fix nil pointer #188 - @ChrisBr

## v2.2.0

- Gzip payload of request to Upload API #183 - @niceking

## v2.1.0

- Major change: deprecates websocket connection in favour of sending HTTP requests to the Upload API. In future, websocket support will be completely removed from Buildkite and only version 2.1+ of this gem will continue to work.

## v2.1.0.pre

- Minitest plugin to use HTTP Upload API instead of websocket connection to send test data #178 #179 - @niceking

## v2.0.0.pre

- Major change: RSpec plugin to use HTTP Upload API instead of websocket connection to send test data #174 #175 - @niceking
- `identifier` field removed from trace #176 - @amybiyuliu
- Only warn on EOF errors and also catch SSLErrors #160 - @gchan

## v1.5.0

- Send `failure_expanded` from minitest #171 - @nprizal

## v1.4.2

- Update collector argument in the Analytics::API payload #170 - @KatieWright26

## v1.4.1

- Add in support to create file with trace data #167

## v1.3.1

- Cope with the gem being loaded but not configured when using minitest #165 - @billhorsman

## v1.3.0

- Fix ETIMEDOUT during socket connection causing non-zero exit code #162 - @blaknite
- Add ability to pass custom run env to Test Analytics API #163 - @blaknite

## v1.2.5

- Relax activesupport dependency to >= 4.2.0 #155 - @noodl

## v1.2.4

- Fix sleep instrumentation errors without argument #153 - @JuanitoFatas

## v1.2.3

- Add ability to specify execution prefix/suffix #140 - @JuanitoFatas

## v1.1.3

- Use a private reference to JSON.parse to prevent it being mocked #149 - @ghcan

## v1.1.2

- Remove branch reference prefix in Github Actions #136 - @gchan
- Make ruby collector work better for non-web app #128 - @JuanitoFatas
- Avoid linters complaining about double quotes #137 - @SocalNick
- Revert "Allow specifying run name prefix and suffix" #139 - @JuanitoFatas
- Update Code of Conduct contact email address #143 - @JuanitoFatas
- Suppress errors when connecting to Buildkite #145 - @swebb
- Add some design documentation to understand how the gem works #146 - @swebb
- Fix logging level from debug to error #147 - @gchan

## v1.1.1

- Strip CR/LF from token input #127 - @gchan
- Allow specify run name prefix and suffix #130 - @juanitofatas
- Improve Minitest support by using after_teardown #131 - @davidstosik
- Avoid breaking test suite stubs `Process.clock_gettime` #132 - @juanitofatas (thanks @ChrisBR)

## v1.1.0

- Remove an internal debugging change #115 — @juanitofatas
- Remove warnings #116 - @juanitofatas
- Fix old gem name still in debugging and warning messages #117 - @juanitofatas
- Include module from `Minitest` #118 - @juanitofatas
- Fix Minitest loading without using minitest hook #125 — @paulca

## v1.0.1

- Fix project_dir issue expecting a string, not a Pathname #112 — @paulca

## v1.0.0

- Option to disable detailed tracing #108 - @blanknite
- minitest support (beta) #103 - @mariovisic, @blaknite
- Handle re-raised disconnect exceptions #102 - @JuantoFatas
- Make trace lookup faster using a Hash #98 - @blaknite, @mariovisic
- Introduce more configurable logging #97 - @JuanitoFatas

## v0.8.1

- Improve the EOT confirmation #93 — @blaknite

## v0.8.0

- Support multiple CI platforms and generic env #80 — @blaknite
- Replace invalid UTF-8 characters in test names #85 — @mariovisic
- Relax Active Support constraint #87 — @ags
