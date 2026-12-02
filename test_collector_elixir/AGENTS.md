# test_collector_elixir

An ExUnit formatter. `lib/buildkite_test_collector/formatter.ex` consumes ExUnit events, `payload.ex` and `http_transport.ex` build and send batches, and `ci_env/` detects CI metadata.

## Setup, test and lint

Run from this directory with Elixir 1.18 and OTP 27, as CI does.

- **Setup**: `mix local.hex --force`, `mix local.rebar --if-missing --force`, then `MIX_ENV=test mix deps.get --check-locked`.
- **Test**: `MIX_ENV=test mix test`. The "No CI environment detected" warning and the excluded `fixture` tests are expected.
- **Lint**: `MIX_ENV=test mix format --check-formatted`.
- Tests stub with Mimic; register a module in `test/test_helper.exs` before stubbing it. The deliberately failing modules under `test/support/fixture_tests/` are inputs to the formatter tests, not broken tests.
