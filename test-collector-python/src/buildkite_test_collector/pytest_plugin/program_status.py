"""Mark failed pytest executions in logs with OSC 7501."""

import os
import sys
from base64 import b64encode
from uuid import UUID


def _enabled() -> bool:
    # Match bktest's strconv.ParseBool overrides, including invalid-value fallback.
    value = os.getenv("BUILDKITE_PROGRAM_STATUS")
    if value in ("1", "t", "T", "TRUE", "true", "True"):
        return True
    if value in ("0", "f", "F", "FALSE", "false", "False"):
        return False
    return (not os.getenv("CI") and not os.getenv("BUILDKITE")
            and os.getenv("TERM") != "dumb" and sys.stderr.isatty())


def _encode(text: str) -> str:
    return b64encode(text.encode()).decode("ascii")


def report_failure(execution: UUID, nodeid: str, category: str) -> None:
    """Write a named line because pytest can group many failures on one progress line."""
    try:
        if sys.stderr is None or not _enabled():
            return
        clean = "".join(c if c.isprintable() else " " for c in nodeid)
        title = clean.encode()[:192].decode(errors="ignore")
        # Assertion text and captured output can contain secrets even in Base64.
        sys.stderr.write(
            f"\n\x1b]7501;state=error:id={execution.hex}:app=pytest:"
            f"title={_encode(title)}:msg={_encode(category)}\x1b\\FAILED {title}\n"
        )
    except (OSError, ValueError):
        # A closed or unwritable stderr must not change the test outcome.
        pass
