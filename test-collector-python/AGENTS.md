# test-collector-python

A pytest plugin, registered through the `pytest11` entry point, that sends results to Test Engine. `src/buildkite_test_collector/collector/` builds and uploads payloads, `pytest_plugin/` holds the pytest hooks and the OpenTelemetry path, and `pytest_runner.py` is the persistent runner that `bktest scheduler run` drives over a socket.

## Build and test

Run these from this directory with uv. CI tests Python 3.10 to 3.13.

- Install dependencies with `uv sync --all-extras`.
- Run the tests with `uv run pytest` (about 80 seconds), passing a path or `-k` to narrow them. On macOS, prefix `TMPDIR=/tmp`, or the `pytest_runner` tests fail with `OSError: AF_UNIX path too long`.
- Lint with `uv run pylint src/`, which must score 10.00/10.
- Iterate on the persistent runner with `uv run pytest tests/buildkite_test_collector/test_pytest_runner.py`, which drives it from a fake `bktest` host.

## Rules

- The collector must never fail the user's test run. Catch specific exceptions. Where a broad `except Exception:` is deliberate, add `# pylint: disable=broad-except` and log through the module's logger with `logger.warning`.
- Payload and result models are frozen dataclasses, so methods such as `test_data.passed()` return a new instance. Reassign it, as in `self.in_flight[nodeid] = test_data.passed()`.
- Give new code type hints, and give every public module, class, and function a docstring in the imperative mood.
- Mock HTTP with the `responses` library.
