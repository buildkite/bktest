"""Run bktest against a local, synthetic test plan."""

import os
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer


class Plan(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b'{"identifier":"checkout","parallelism":1,"tasks":{"0":{"node_number":0,"tests":[{"format":"file","path":"test_checkout.py"}]}}}')

    def do_POST(self) -> None:
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b'{}')

    def log_message(self, format: str, *args: object) -> None:
        pass


with HTTPServer(("127.0.0.1", 0), Plan) as server:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    command = "pytest -v --tb=short {{testExamples}} --json={{resultPath}}"
    if sys.argv[1] == "summary":
        command = "env BUILDKITE_PROGRAM_STATUS=0 " + command
    sys.exit(subprocess.call([
        "bktest", "run", "--no-oidc", "--plan-identifier", "checkout", "--parallelism", "1",
        "--organization-slug", "demo", "--suite-slug", "checkout", "--access-token", "unused",
        "--base-url", f"http://127.0.0.1:{server.server_port}", "--test-runner", "pytest",
        "--test-file-pattern", "test_checkout.py", "--test-command", command,
    ], env={"PATH": os.environ["PATH"], "HOME": os.environ["HOME"], "CI": "true",
            "BUILDKITE_PROGRAM_STATUS": "true", "BUILDKITE_TEST_ENGINE_UPLOAD_RESULTS": "false"}))
