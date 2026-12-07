#!/usr/bin/env python3
"""Assert scripts/check-bytes-egress.py catches what it claims to.

Stdlib only: this runs in the always-on `metadata` job.
"""

import importlib.util
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("check_bytes_egress", os.path.join(HERE, "..", "check-bytes-egress.py"))
chk = importlib.util.module_from_spec(spec)
spec.loader.exec_module(chk)

failures = []

STREAM = "impl A {\n    #[app::answers_stream]\n    pub fn image(&self) {}\n}\n"
FRONTEND = 'frontend-dir = "../app/dist"\n'
EGRESS = "\n[package.metadata.calimero.bytes]\negress = {}\n"


def run(label, source, calimero, expected):
    """`expected`: how many apps the checker must complain about."""
    with tempfile.TemporaryDirectory() as root:
        logic = os.path.join(root, "apps", "demo", "logic")
        os.makedirs(os.path.join(logic, "src"))
        with open(os.path.join(logic, "src", "lib.rs"), "w") as f:
            f.write(source)
        with open(os.path.join(logic, "Cargo.toml"), "w") as f:
            f.write("[package]\nname = \"demo\"\n\n[package.metadata.calimero]\n" + calimero)
        got = chk.check(root)
    if len(got) != expected or (expected and "demo" not in got[0]):
        failures.append(f"{label}: expected {expected} complaint(s), got {got}")


run("stream view, frontend, no declaration", STREAM, FRONTEND, 1)
run("egress = false", STREAM, FRONTEND + EGRESS.format("false"), 1)
run("declared", STREAM, FRONTEND + EGRESS.format("true"), 0)
run("no stream view", "pub fn f() {}\n", FRONTEND, 0)
run("stream view, no frontend-dir", STREAM, 'package = "x"\n', 0)
run("commented-out attribute", "// #[app::answers_stream]\n", FRONTEND, 0)

if failures:
    print("bytes-egress check no longer catches what it claims to:\n")
    for f in failures:
        print(f"  {f}")
    sys.exit(1)
print("bytes-egress-test: all cases pass.")
