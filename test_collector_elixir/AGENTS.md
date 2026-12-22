# test_collector_elixir

An ExUnit formatter. `lib/buildkite_test_collector/formatter.ex` consumes ExUnit events, `payload.ex` and `http_transport.ex` build and send batches, and `ci_env/` detects CI metadata.

## Build and test

Run these from this directory with Elixir 1.18 and OTP 27, as CI does.

- Set up with `mix local.hex --force && mix local.rebar --if-missing --force && MIX_ENV=test mix deps.get --check-locked`.
- Run the tests with `MIX_ENV=test mix test`. The "No CI environment detected" warning and the excluded `fixture` tests are expected.
- Check formatting with `MIX_ENV=test mix format --check-formatted`.

## Rules

- Tests stub with Mimic. Register a module in `test/test_helper.exs` before stubbing it.
- The modules in `test/support/fixture_tests/` fail on purpose; they're inputs to the formatter tests.
