# test-collector-ruby

The `buildkite-test_collector` gem. `lib/buildkite/test_collector/` holds the framework hooks, tracing, and upload code, and `lib/minitest/` holds the Minitest plugin entry point. `exe/buildkite-rspec` and `lib/buildkite/rspec_runner.rb` are the persistent RSpec runner that `bktest pool run` drives, separate from the RSpec hooks.

## Build and test

Run these from this directory. CI tests Ruby 3.3 and the latest Ruby. The `Gemfile` loads the OpenTelemetry dependencies only on Ruby 3.3 or later, so older Rubies skip that coverage.

- Install dependencies with `bundle install`. `Gemfile.lock` isn't committed.
- Run RSpec with `bundle exec rake` and the features with `bundle exec cucumber`. Run both after changing shared collector code.
- Iterate on the RSpec runner with `bundle exec rspec spec/rspec_runner_spec.rb`. After changing the runner or the RSpec hooks, also run the CLI's Ruby runner contract from the repository root: `bash .buildkite/cli/test.sh ruby`.
- CI doesn't lint.
