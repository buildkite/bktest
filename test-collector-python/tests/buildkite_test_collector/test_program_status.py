"""Check the failure lines visible outside pytest capture."""

import json
import os
import re
import subprocess
import sys
from base64 import b64decode
from pathlib import Path

import pytest

from buildkite_test_collector.collector.payload import TestData
from buildkite_test_collector.pytest_plugin.program_status import FailureMarkers, enabled as status_enabled
from otel_harness import OTLPReceiver, otel_env

INVOCATION = "0123456789abcdef0123456789abcdef"
OSC = re.compile(r"\x1b\]7501;state=(working|error):id=((?:bktest/run/[a-f0-9]{32}/)?[a-f0-9]{32}):app=pytest:"
                 r"title=([^:]+):msg=([^\x1b]+)\x1b\\")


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
    env.update(CI="true", BUILDKITE_PROGRAM_STATUS="true" if otel else "1",
               BKTEST_PROGRAM_STATUS_PARENT_ID=f"bktest/run/{INVOCATION}")
    run = subprocess.run([sys.executable, "-m", "pytest", "--json=results.json", *args],
                         cwd=tmp_path, env=env, capture_output=True, text=True, timeout=60)
    assert run.returncode == 1, run.stdout + run.stderr
    assert run.stderr.count("\x1b]7501;") == 1
    assert "\x1b\\FAILED test_cases.py::test_retry\n" in run.stderr
    native = OSC.findall(run.stdout)
    assert [m[0] for m in native] == ["working", "error", "working", "error"]
    assert native[0][1:] == native[1][1:]
    assert native[2][1:] == native[3][1:]
    markers = native[1::2] + OSC.findall(run.stderr)
    assert len({m[1] for m in markers}) == 3
    assert all(m[1].startswith(f"bktest/run/{INVOCATION}/") for m in markers)
    assert sorted(b64decode(m[2], validate=True).decode() for m in markers) == [
        "test_cases.py::test_both[42]", "test_cases.py::test_parts", "test_cases.py::test_retry",
    ]
    for state, _, _, message in markers:
        assert state == "error"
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


@pytest.mark.parametrize("args", [["--tb=short"], ["--tb=long"], ["--tb=native"],
                                  ["--tb=no"], ["--tb=line"], ["--no-summary"], ["-p", "no:terminal"]])
def test_native_blocks_or_single_line_fallback(tmp_path: Path, args: list[str]) -> None:
    (tmp_path / "test_blocks.py").write_text('''
import pytest

@pytest.fixture
def broken():
    raise RuntimeError("setup error")

def test_setup(broken): pass
def test_body(): assert False
''')

    def run(value: str) -> subprocess.CompletedProcess[str]:
        result = subprocess.run([sys.executable, "-m", "pytest", *args], cwd=tmp_path,
                                env=dict(os.environ, BUILDKITE_PROGRAM_STATUS=value),
                                capture_output=True, text=True, timeout=60)
        assert result.returncode == 1, result.stdout + result.stderr
        return result

    marked = run("true")
    if args[0] not in ("--tb=short", "--tb=long", "--tb=native"):
        assert "\x1b]7501;" not in marked.stdout
        assert marked.stderr.count("\x1b]7501;") == 2
        for name in ("test_setup", "test_body"):
            assert f"\x1b\\FAILED test_blocks.py::{name}\n" in marked.stderr
        return

    plain = run("0")
    assert "\x1b]7501;" not in plain.stdout + plain.stderr + marked.stderr
    assert re.sub(r"\d+\.\d+s", "", OSC.sub("", marked.stdout)) == re.sub(
        r"\d+\.\d+s", "", plain.stdout)
    starts = list(OSC.finditer(marked.stdout))
    assert len(starts) == 4
    for start, end in (starts[:2], starts[2:]):
        assert start[1] == "working" and end[1] == "error" and start[2] == end[2]
        assert marked.stdout[start.start()-1] == "\n"
        assert marked.stdout[start.end():].startswith("___")
        assert marked.stdout[end.start()-1] != "\n" and marked.stdout[end.end()] == "\n"
        assert marked.stdout[end.end()+1:].startswith("===")


@pytest.mark.parametrize("parent", ["bktest/run", "bktest/pool/run", "bktest/pool/exec",
                                    "bktest/pool/consume"])
def test_nested_id(parent: str, monkeypatch: pytest.MonkeyPatch, failed_test: TestData,
                   capsys: pytest.CaptureFixture[str]) -> None:
    monkeypatch.setenv("BKTEST_PROGRAM_STATUS_PARENT_ID", f"{parent}/{INVOCATION}")
    FailureMarkers().finalize("test.py::test_example", failed_test, False)
    assert f":id={parent}/{INVOCATION}/{failed_test.id.hex}:" in capsys.readouterr().err


@pytest.mark.parametrize("parent", [
    None, "", "bktest/run", "bktest/pool/run", "bktest/pool/exec", "bktest/pool/consume",
    f"bktest/plan/{INVOCATION}", f"bktest/run/{INVOCATION.upper()}", f"bktest/run/{INVOCATION}\n",
    f"bktest/run/{INVOCATION[:-1]}", f"bktest/run/{INVOCATION}0", f"bktest/run/{INVOCATION}/extra",
])
def test_standalone_id(parent: str | None, monkeypatch: pytest.MonkeyPatch, failed_test: TestData,
                       capsys: pytest.CaptureFixture[str]) -> None:
    monkeypatch.delenv("BKTEST_PROGRAM_STATUS_PARENT_ID", raising=False)
    if parent is not None:
        monkeypatch.setenv("BKTEST_PROGRAM_STATUS_PARENT_ID", parent)
    FailureMarkers().finalize("test.py::test_example", failed_test, False)
    assert f":id={failed_test.id.hex}:" in capsys.readouterr().err


def test_title_is_one_line_of_at_most_192_bytes(failed_test: TestData,
                                                capsys: pytest.CaptureFixture[str]) -> None:
    FailureMarkers().finalize("a\n\x1b" + "é" * 100, failed_test, False)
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
def test_terminal_defaults(monkeypatch: pytest.MonkeyPatch,
                           override: str | None, ci: str, buildkite: str, term: str,
                           tty: bool, enabled: bool) -> None:
    monkeypatch.delenv("BUILDKITE_PROGRAM_STATUS", raising=False)
    if override is not None:
        monkeypatch.setenv("BUILDKITE_PROGRAM_STATUS", override)
    monkeypatch.setenv("CI", ci)
    monkeypatch.setenv("BUILDKITE", buildkite)
    monkeypatch.setenv("TERM", term)
    monkeypatch.setattr(sys.stderr, "isatty", lambda: tty)
    assert status_enabled(sys.stderr) == enabled


@pytest.mark.skipif(not hasattr(os, "openpty"), reason="requires a pseudo-terminal")
def test_redirected_stdout_falls_back_to_terminal_stderr(tmp_path: Path) -> None:
    (tmp_path / "test_redirect.py").write_text("def test_failure(): assert False\n")
    env = dict(os.environ, TERM="xterm")
    for name in ("CI", "BUILDKITE", "BUILDKITE_PROGRAM_STATUS"):
        env.pop(name, None)
    master, slave = os.openpty()
    try:
        run = subprocess.run([sys.executable, "-m", "pytest", "-q"], cwd=tmp_path, env=env,
                             stdout=subprocess.PIPE, stderr=slave, timeout=60)
        assert run.returncode == 1, run.stdout
        assert b"\x1b]7501;" not in run.stdout
        os.set_blocking(master, False)
        output = os.read(master, 4096)
        assert output.count(b"\x1b]7501;") == 1
        assert b"\x1b\\FAILED test_redirect.py::test_failure" in output
    finally:
        os.close(slave)
        os.close(master)
