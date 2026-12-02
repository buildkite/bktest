# test-collector-python

A pytest plugin, registered through the `pytest11` entry point, that collects results and sends them to Test Engine. `src/buildkite_test_collector/collector/` builds and uploads payloads, `pytest_plugin/` holds the pytest hooks and the OpenTelemetry path, and `pytest_runner.py` is the persistent runner that the CLI's `pool run` drives over a socket.

## Setup, test and lint

Run from this directory with uv. CI tests Python 3.10 to 3.13.

- **Setup**: `uv sync --all-extras`.
- **Test**: `uv run pytest` runs about 300 tests in 80 s; pass a path or `-k` to narrow it. On macOS, prefix `TMPDIR=/tmp`, or the `pytest_runner` tests fail with `OSError: AF_UNIX path too long`.
- **Lint**: `uv run pylint src/` must score 10.00/10.
- A change to `pytest_runner.py` or the plugin also needs the CLI's Python runner contract: `bash .buildkite/cli/test.sh python` from the repository root.

## Conventions

- Payload and result models are frozen dataclasses: `test_data.passed()` returns a new instance, so reassign it, for example `self.in_flight[nodeid] = test_data.passed()`.
- New code needs type hints and a docstring on every public module, class and function, in the imperative mood.
- Catch specific exceptions. Where a broad `except Exception:` is deliberate, add `# pylint: disable=broad-except` and log through the module's logger with `logger.warning`; the collector must never fail the user's test run.
- Mock HTTP with the `responses` library.
