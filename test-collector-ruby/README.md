# Buildkite Collectors for Ruby

**DEPRECATION NOTICE**
Versions prior to 2.1.x are unsupported and will not work after mid-2023. Please upgrade to the latest version.

Official [Buildkite Test Engine](https://buildkite.com/platform/test-engine) collectors for Ruby test frameworks ✨

⚒ **Supported test frameworks:** RSpec, Minitest, Cucumber, and [more coming soon](https://github.com/buildkite/bktest/issues).

📦 **Supported CI systems:** Buildkite, GitHub Actions, CircleCI, Codeship, and others via the `BUILDKITE_ANALYTICS_*` environment variables.

## 👉 Installing

### Step 1

[Create a test suite](https://buildkite.com/docs/test-analytics), and copy the API token that it gives you.

Add the [`buildkite-test_collector`](https://rubygems.org/gems/buildkite-test_collector) gem:

```shell
gem install buildkite-test_collector
```

Or add this to your Gemfile’s test group:

```ruby
group :test do
  gem 'buildkite-test_collector'
end
```

### Step 2

#### RSpec

See a [working RSpec example](https://github.com/buildkite/bktest-examples/tree/main/rspec-collector#readme).

Add the following code to your RSpec setup file:

```ruby
# spec/spec_helper.rb
require 'buildkite/test_collector'
Buildkite::TestCollector.configure(hook: :rspec)
```

Run your tests locally:

```shell
BUILDKITE_ANALYTICS_TOKEN=xyz rspec
```

#### Minitest

See a [working Minitest example](https://github.com/buildkite/bktest-examples/tree/main/minitest#readme).

Add the following code to your Minitest setup file:

```ruby
# test/test_helper.rb
require 'buildkite/test_collector'
Buildkite::TestCollector.configure(hook: :minitest)
```

If you use `minitest-reporters` with Minitest 6, call `Minitest::Reporters.use!` before `Buildkite::TestCollector.configure`.

Run your tests locally:

```shell
BUILDKITE_ANALYTICS_TOKEN=xyz rake
```

#### Cucumber

See a [working Cucumber example](https://github.com/buildkite/bktest-examples/tree/main/cucumber-collector#readme).

Add the following code to your Cucumber setup file:

```ruby
# features/support/env.rb
require 'buildkite/test_collector'
Buildkite::TestCollector.configure(hook: :cucumber)
```

Run your tests locally:

```shell
BUILDKITE_ANALYTICS_TOKEN=xyz cucumber
```

### Step 3

Add the `BUILDKITE_ANALYTICS_TOKEN` secret to your CI, push your changes to a branch, and open a pull request 🎉

### OpenTelemetry submission (experimental)

See a [working RSpec OpenTelemetry example](https://github.com/buildkite/bktest-examples/tree/main/rspec-otel#readme).

RSpec suites can submit each test execution as an OpenTelemetry trace. Each
trace is rooted in a `test.execution` span carrying the test's name, location,
result, and failure detail. Phase spans underneath it, `test.setup`,
`test.body`, and `test.teardown`, group the instrumented child spans by whether
they ran in before hooks, the example itself, or after hooks, and each records
the failure raised in its phase. Only phases that grouped at least one tracked
child span are sent to Buildkite, even if the child is later filtered out.
An uninstrumented suite sends no child spans, even when tests fail: the test
span still carries the failure. The trace identifies which phase failed only
when that phase grouped a child span. A suite-owned provider's own exporters
still receive every phase.

This feature is still under development and may change. OpenTelemetry is off by
default. Enable it when you configure the collector:

```ruby
Buildkite::TestCollector.configure(hook: :rspec, otel_enabled: true)
```

When enabled, OpenTelemetry is the only submission path. Buildkite synthesizes
each test execution from its `test.execution` span. Nothing is uploaded to
`/v1/uploads`.

This requires Ruby 3.3 or newer and the optional `opentelemetry-sdk` and
`opentelemetry-exporter-otlp` gems, which the collector does not install. If
OpenTelemetry cannot be configured, the collector warns and uploads results as
JSON instead.

If Buildkite rejects the exported `test.execution` spans, the collector prints a
prominent warning. Tests continue to run, but the affected results are not
uploaded. See the
[OpenTelemetry guide](docs/opentelemetry.md) for dependency setup,
instrumentation, filtering noisy child spans with `otel_span_filter`,
authentication, attributes, and current limitations.

## More information

For more use cases such as custom tags, annotations, and span tracking, please visit our [official Ruby collector documentation](https://buildkite.com/docs/test-engine/ruby-collectors) for details.

## ⚒ Developing

After cloning the repository, install the dependencies:

```
bundle
```

And run the tests:

```
bundle exec rspec
```

Useful resources for developing collectors include the [Buildkite Test Engine docs](https://buildkite.com/docs/test-engine).

See [DESIGN.md](DESIGN.md) for an overview of the design of this gem.

## 👩‍💻 Contributing

Bug reports and pull requests are welcome on GitHub at https://github.com/buildkite/bktest

## 🚀 Releasing

See the monorepo's [collector release guide](../RELEASING.md#ruby-rubygems).

## 📜 MIT License

The gem is available as open source under the terms of the [MIT License](https://opensource.org/licenses/MIT).
