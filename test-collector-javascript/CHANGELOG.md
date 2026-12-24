# Changelog

## Unreleased

- Jest: record inputs that dependency recording missed, such as copied directories, linked workspace packages, package entry points, modules loaded by transforms and servers started by global setup.
- Time out stalled JSON test result uploads after 60 seconds so reporters can finish.
- Jest: record local modules named in Jest config for runtimes, test runners, environments, global setup and teardown, transforms and resolvers.
- ⚠️ **BREAKING:** Jest: record dependencies when `BUILDKITE_TEST_ENGINE_UPLOAD_DEPENDENCIES=1` instead of `BUILDKITE_TEST_ENGINE_RECORD_DEPENDENCIES=1`. Use it with bktest, which uploads the records.

## 1.17.0

- Add a marker for each failed test execution so you can jump to it in job logs that support program status.
- Jest: add experimental [dependency recording](README.md#jest), disabled by default. Recording stays local and does not enable dependency-based test selection.

## 1.16.3

- Require axios 1.20.0 or later. To also get follow-redirects 1.16.2 or later, update axios to 1.22.0 or later in your lockfile.

## 1.16.2

- Jest and Vitest 3+: stop uploading the tests `--testNamePattern` filtered out, which were recorded as skipped although they didn't run. This fixes extra skipped executions when bktest retries failed tests.
- Redact upload credentials from debug output while keeping test upload details and HTTP status visible. Upload error messages show the HTTP status without the response body.

## 1.16.1

- Fix the Mocha reporter failing to load with Mocha 12, which dropped all results when run through mocha-multi-reporters. Mocha 12 also needs mocha-multi-reporters 1.5.2 or later.
- Stop sending the obsolete `buildkite.execution.via` attribute on OpenTelemetry test spans.

## 1.16.0

- Vitest: record package spans for database queries and framework calls in OpenTelemetry mode. See the [package instrumentation guide](docs/opentelemetry.md#vitest-package-instrumentation) for import limits.
- Vitest: disable OpenTelemetry in watch mode with a warning. Use `vitest run` to upload results.
- Vitest: keep incompatible Yarn Plug'n'Play package hooks from breaking tests; test results, HTTP and manual spans still record when package tracing is disabled.
- Jest and Playwright: omit reporter tokens from JSON reports and serialized reporter configuration. Prefer environment variables for credentials.
- Fix package-call failures caused by instrumentation metric initialization. Exclude `lru-memoizer` and `router` by default to preserve memoizer methods and avoid duplicate Express 5 spans.
- Remove rejected child-span spool files during the run, including after plan or allowance limits stop child uploads. Test results continue uploading independently.
- Warn about overlapping dd-trace HTTP/fetch instrumentation, which can hide HTTP server spans. See [Using dd-trace](docs/opentelemetry.md#using-dd-trace).

## 1.15.0

- Support OpenTelemetry JS SDK 3 in Jest, Vitest and Playwright. SDK 3 needs Node.js 22.15+ and API 1.10+.
- **Migration:** OTel mode now needs `@opentelemetry/sdk-trace` 2.9+ instead of `sdk-trace-base`; without it the collector warns and uploads nothing. See the [setup guide](docs/opentelemetry.md#setup-1).
- Child span failures, including plan limits, no longer affect test results.
- Playwright: redact API inputs from step names, and keep results on SIGTERM and global timeouts.
- Vitest: stop sending billed child spans for uninstrumented suites, and warn when a Vitest release breaks child span linking.

## 1.14.0

- Add experimental OpenTelemetry mode for Playwright. Each test attempt becomes a span, with `test.step` blocks, hooks, fixtures, assertions and actions as child spans. Enable it with reporter option `otelEnabled: true`; see the [Playwright guide](docs/opentelemetry.md#playwright).
- Add experimental OpenTelemetry mode for Vitest 4.0.11+. See hooks, manual spans and HTTP/fetch calls in a trace for each test. Retries share that trace. Follow the [setup guide](docs/opentelemetry.md#vitest) to enable it.
- JSON uploads remain the default. OpenTelemetry mode does not fall back to JSON on failure.
- When a span is too large to upload, the dropped-span summary now says so instead of blaming the drain deadline.

## 1.13.0

- Send Jest results to Test Engine as OpenTelemetry spans, with HTTP calls, database queries and manual spans underneath. Enable this experimental mode with reporter option `otelEnabled: true` and `runtime: 'buildkite-test-collector/jest/runtime'`. JSON uploads remain the default.
- Use Jest 29.7.0 or 30.x with `jest-circus`, OpenTelemetry SDK 2.x and exporter 0.200–0.2xx on Linux or macOS. Windows is untested. OpenTelemetry packages are optional; existing JSON users don't need them.
- In OpenTelemetry mode, configuration or setup problems warn and upload nothing. There is no JSON fallback: fix the warning and rerun, or turn OpenTelemetry off to use JSON.
- Upload from the parent process so test files no longer wait for the network. Retry temporary failures during the run. Missing test results are reported as `TEST RESULTS MISSING`.
- Allow ten seconds for uploads at completion; healthy runs finish as soon as uploads do. During an outage, an already-scheduled retry can keep Jest alive for up to ten more seconds. SIGTERM allows a five-second drain; SIGKILL loses results not yet uploaded. Interrupted results cannot be replayed.
- Count each test attempt as a test execution at no extra charge. Child spans are billed by data ingested and require a plan that includes them. Dropped children are counted and warned about separately; permanent child failures don't block later children, and test results are unaffected by child losses. Child spans can contain URLs, query strings and database statements.
- For beta users, replace `testEnvironment: 'buildkite-test-collector/jest/environment'` with `runtime` and keep your usual test environment.
- Batch-size environment variables now limit parent uploads, with a default and maximum of 1,000 test spans, also bounded by 750 KiB uncompressed. `BUILDKITE_TESTS_OTEL_CHILD_SPAN_QUEUE_SIZE` now caps children per file; `BUILDKITE_TESTS_OTEL_TEST_SPAN_QUEUE_SIZE` is ignored.
- Read the [OpenTelemetry guide](https://github.com/buildkite/bktest/blob/main/test-collector-javascript/docs/opentelemetry.md) for installation, instrumentation, billing and delivery limits. The OpenTelemetry feature remains experimental in 1.13.0.
