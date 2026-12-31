"""Mark failed pytest executions in logs with OSC 7501."""

import os
import re
import sys
from base64 import b64encode
from dataclasses import dataclass
from typing import Callable, Generator, TextIO

import pytest
from _pytest.terminal import TerminalReporter

from ..collector.payload import TestData, TestResultFailed

_PARENT = re.compile(r"bktest/(?:run|pool/(?:run|exec|consume))/[0-9a-f]{32}")


def enabled(stream: TextIO | None) -> bool:
    """Follow bktest's program status settings."""
    # Match bktest's strconv.ParseBool overrides, including invalid-value fallback.
    value = os.getenv("BUILDKITE_PROGRAM_STATUS")
    if value in ("1", "t", "T", "TRUE", "true", "True"):
        return True
    if value in ("0", "f", "F", "FALSE", "false", "False"):
        return False
    return (not os.getenv("CI") and not os.getenv("BUILDKITE")
            and os.getenv("TERM") != "dumb" and stream is not None and stream.isatty())


def _encode(text: str) -> str:
    return b64encode(text.encode()).decode("ascii")


@dataclass
class _Marker:
    identifier: str
    title: str
    category: str

    def sequence(self, state: str) -> str:
        """Encode only the test name and category, never assertion or captured text."""
        return (f"\x1b]7501;state={state}:id={self.identifier}:app=pytest:"
                f"title={_encode(self.title)}:msg={_encode(self.category)}\x1b\\")

    def fallback(self) -> None:
        """Supply a named line for attempts pytest does not print in full."""
        if sys.stderr is not None:
            _write(sys.stderr.write, f"\n{self.sequence('error')}FAILED {self.title}\n")


def _write(write: Callable[[str], object], text: str) -> None:
    try:
        write(text)
    except (OSError, ValueError):
        pass


class FailureMarkers:
    """Match each settled failure to its first failing report, including subtests."""

    def __init__(self) -> None:
        parent = os.getenv("BKTEST_PROGRAM_STATUS_PARENT_ID", "")
        self._prefix = f"{parent}/" if _PARENT.fullmatch(parent) else ""
        self._first: dict[str, pytest.TestReport] = {}
        self._pending: dict[int, tuple[pytest.TestReport, _Marker]] = {}

    def remember(self, report: pytest.TestReport) -> None:
        """Prefer a failed call over a later teardown error."""
        self._first.setdefault(report.nodeid, report)

    def finalize(self, nodeid: str, test: TestData, subtest: bool) -> None:
        """Mark retries immediately when pytest omits their traceback."""
        report = self._first.pop(nodeid, None)
        if not isinstance(test.result, TestResultFailed):
            return
        clean = "".join(c if c.isprintable() else " " for c in nodeid)
        title = clean.encode()[:192].decode(errors="ignore")
        category = "Subtest failed" if subtest else "Test failed"
        marker = _Marker(self._prefix + test.id.hex, title, category)
        if report is None:
            marker.fallback()
        else:
            # Repeated attempts share a node ID. Keep the report alive until rendering.
            self._pending[id(report)] = (report, marker)

    @pytest.hookimpl(hookwrapper=True, tryfirst=True)
    def pytest_sessionfinish(self, session: pytest.Session) -> Generator[None, None, None]:
        """Scope the adapters to summary rendering and cover suppressed summaries."""
        reporter = session.config.pluginmanager.getplugin("terminalreporter")
        with pytest.MonkeyPatch.context() as patch:
            # Subclasses can replace the rendering order. Only adapt pytest itself.
            # pylint: disable=unidiomatic-typecheck
            if (self._pending and type(reporter) is TerminalReporter
                    and session.config.option.tbstyle not in ("no", "line")
                    and hasattr(reporter, "_getfailureheadline")
                    and hasattr(reporter, "_outrep_summary")):
                self._wrap_summary(reporter, patch)
            yield
        for _, marker in self._pending.values():
            marker.fallback()

    def _wrap_summary(self, reporter: TerminalReporter, patch: pytest.MonkeyPatch) -> None:
        # pytest exposes no per-block hook. These two methods bracket the native
        # heading and traceback without including the next report or short summary.
        # pylint: disable=protected-access
        writer = reporter._tw
        # pytest can write to a file even when stderr is a terminal.
        if not enabled(getattr(writer, "_file", None)):
            return
        headline = reporter._getfailureheadline
        summary = reporter._outrep_summary

        def start(rep: pytest.TestReport) -> str:
            heading = headline(rep)
            if id(rep) in self._pending:
                _write(writer.write, self._pending[id(rep)][1].sequence("working"))
            return heading

        def finish(rep: pytest.TestReport) -> None:
            entry = self._pending.pop(id(rep), None)
            if entry is None:
                summary(rep)
                return
            # Native tracebacks include line breaks in the text. Other styles
            # write them separately. Close the marker before either kind.
            write = writer.write
            trailing = ""

            def defer_newline(msg: str, **kwargs: bool) -> None:
                nonlocal trailing
                text = msg.rstrip("\n")
                if text:
                    if trailing:
                        write(trailing)
                        trailing = ""
                    write(text, **kwargs)
                trailing += msg[len(text):]

            with pytest.MonkeyPatch.context() as block:
                block.setattr(writer, "write", defer_newline)
                summary(rep)
            _write(write, entry[1].sequence("error"))
            if trailing:
                write(trailing)

        patch.setattr(reporter, "_getfailureheadline", start)
        patch.setattr(reporter, "_outrep_summary", finish)
