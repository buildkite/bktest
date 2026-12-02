# test-collector-ruby

The `buildkite-test_collector` gem. `lib/buildkite/test_collector/` holds the framework hooks, tracing and upload code, and `lib/minitest/` the Minitest plugin entry point. `exe/buildkite-rspec` and `lib/buildkite/rspec_runner.rb` are the persistent RSpec runner that the CLI's `pool run` drives, separate from the RSpec hooks.

## Setup and test

Run from this directory. CI tests Ruby 3.3 and the latest Ruby. The `Gemfile` loads the OpenTelemetry dependencies only on Ruby 3.3 or later, so older Rubies skip that coverage.

- **Setup**: `bundle install`. `Gemfile.lock` is not committed.
- **Test**: `bundle exec rake` runs RSpec and `bundle exec cucumber` runs the features; run both for shared collector code. Start with `spec/rspec_runner_spec.rb` for runner changes.
- A change to the runner or the RSpec hooks also needs the CLI's Ruby runner contract: `bash .buildkite/cli/test.sh ruby` from the repository root.
- CI has no lint step.
