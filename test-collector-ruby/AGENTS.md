# test-collector-ruby

The `buildkite-test_collector` gem. `lib/buildkite/test_collector/` holds the framework hooks, tracing, and upload code, and `lib/minitest/` holds the Minitest plugin entry point. `exe/buildkite-rspec` and `lib/buildkite/rspec_runner.rb` are the persistent RSpec runner that `bktest scheduler run` drives, separate from the RSpec hooks.

## Build and test

Run these from this directory. CI runs the `ruby:3.3` and `ruby:latest` images. The `Gemfile` loads the OpenTelemetry dependencies only on Ruby 3.3 or later, so older Rubies skip that coverage.

- Install dependencies with `bundle install`. `Gemfile.lock` isn't committed.
- Run RSpec with `bundle exec rake` and the features with `bundle exec cucumber`. Run both after changing shared collector code. Some specs configure the collector with a fake token, so `rake` ends with `HTTP Request Failed: 401 Unauthorized` and an upload error message; both are expected.
- Iterate on the RSpec runner with `bundle exec rspec spec/rspec_runner_spec.rb`.
- CI doesn't lint.
