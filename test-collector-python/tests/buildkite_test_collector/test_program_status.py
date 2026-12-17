"""Check the failure lines visible outside pytest capture."""

import json
import os
import re
import subprocess
import sys
from base64 import b64decode
from pathlib import Path
from uuid import uuid4

import pytest

from buildkite_test_collector.pytest_plugin.program_status import report_failure
from otel_harness import OTLPReceiver, otel_env


@pytest.mark.parametrize("args", [[], ["-n", "2"]], ids=["serial", "xdist"])
@pytest.mark.parametrize("otel", [False, True], ids=["json", "otel"])
def test_one_marker_per_failed_attempt(tmp_path: Path, receiver: OTLPReceiver,
                                       args: list[str], otel: bool) -> None:
    (tmp_path / "test_cases.py").write_text('''
import pytest

@pytest.fixture
def cleanup():
    yield
    raise RuntimeError("cleanup detail")

@pytest.mark.parametrize("value", [42])
def test_both(cleanup, value):
    print("captured output")
    assert value == 0

def test_parts(subtests):
    for i in range(2):
        with subtests.test(i=i):
            assert False

@pytest.mark.xfail
def test_expected():
    assert False

@pytest.mark.flaky(reruns=1)
def test_retry(request):
    assert request.node.execution_count == 2
''')
    env = otel_env(receiver) if otel else os.environ.copy()
    env.update(CI="true", BUILDKITE_PROGRAM_STATUS="true" if otel else "1")
    run = subprocess.run([sys.executable, "-m", "pytest", "--json=results.json", *args],
                         cwd=tmp_path, env=env, capture_output=True, text=True, timeout=60)
    assert run.returncode == 1, run.stdout + run.stderr
    assert "\x1b]7501;" not in run.stdout
    assert run.stderr.count("\x1b]7501;") == 3
    markers = re.findall(r"\x1b\]7501;state=error:id=([a-f0-9]{32}):app=pytest:"
                         r"title=([^:]+):msg=([^\x1b]+)\x1b\\FAILED (.*)\n", run.stderr)
    assert len({identifier for identifier, *_ in markers}) == 3
    assert sorted(line for *_, line in markers) == [
        "test_cases.py::test_both[42]", "test_cases.py::test_parts", "test_cases.py::test_retry",
    ]
    for _, title, message, line in markers:
        assert b64decode(title, validate=True).decode() == line
        assert b64decode(message, validate=True) in (b"Test failed", b"Subtest failed")
    results = json.loads((tmp_path / "results.json").read_text())
    assert sorted((r["name"], r["result"]) for r in results) == [
        ("test_both[42]", "failed"), ("test_expected", "skipped"), ("test_parts", "failed"),
        ("test_retry", "failed"), ("test_retry", "passed"),
    ]
    if otel:
        assert sorted(s.attributes["test.case.result.status"] for s in receiver.spans("test")) == [
            "fail", "fail", "fail", "pass", "skipped",
        ]


def test_title_is_one_line_of_at_most_192_bytes(monkeypatch: pytest.MonkeyPatch,
                                                capsys: pytest.CaptureFixture[str]) -> None:
    monkeypatch.setenv("BUILDKITE_PROGRAM_STATUS", "true")
    report_failure(uuid4(), "a\n\x1b" + "é" * 100, "Test failed")
    output = capsys.readouterr().err
    title = output.split(":title=")[1].split(":")[0]
    assert b64decode(title).decode() == "a  " + "é" * 94
    assert output.endswith("FAILED a  " + "é" * 94 + "\n")


@pytest.mark.parametrize("override, ci, buildkite, term, tty, enabled", [
    (None, "true", "", "xterm", True, False),
    (None, "", "true", "xterm", True, False),
    (None, "", "", "dumb", True, False),
    (None, "", "", "xterm", False, False),
    ("0", "", "", "xterm", True, False),
    ("false", "", "", "xterm", True, False),
    ("invalid", "", "", "xterm", True, True),
])
def test_terminal_defaults(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str],
                           override: str | None, ci: str, buildkite: str, term: str,
                           tty: bool, enabled: bool) -> None:
    monkeypatch.delenv("BUILDKITE_PROGRAM_STATUS", raising=False)
    if override is not None:
        monkeypatch.setenv("BUILDKITE_PROGRAM_STATUS", override)
    monkeypatch.setenv("CI", ci)
    monkeypatch.setenv("BUILDKITE", buildkite)
    monkeypatch.setenv("TERM", term)
    monkeypatch.setattr(sys.stderr, "isatty", lambda: tty)
    report_failure(uuid4(), "test.py::test_example", "Test failed")
    assert bool(capsys.readouterr().err) == enabled
