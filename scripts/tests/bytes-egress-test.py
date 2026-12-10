#!/usr/bin/env python3
"""Assert scripts/check-bytes-egress.py catches what it claims to.

Stdlib only: this runs in the always-on `metadata` job.
"""

import importlib.util
import json
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("check_bytes_egress", os.path.join(HERE, "..", "check-bytes-egress.py"))
chk = importlib.util.module_from_spec(spec)
spec.loader.exec_module(chk)

failures = []

EGRESS = "\n[package.metadata.calimero.bytes]\negress = {}\n"


def abi(public_view):
    return json.dumps({"methods": {"a": {"publicView": False}, "b": {"publicView": public_view}}})


def run(label, abi_json, extra, expected):
    """`expected`: how many apps the checker must complain about."""
    with tempfile.TemporaryDirectory() as root:
        logic = os.path.join(root, "apps", "demo", "logic")
        os.makedirs(os.path.join(logic, "res"))
        if abi_json is not None:
            with open(os.path.join(logic, "res", "abi.json"), "w") as f:
                f.write(abi_json)
        with open(os.path.join(logic, "Cargo.toml"), "w") as f:
            f.write('[package]\nname = "demo"\n\n[package.metadata.calimero]\npackage = "x"\n' + extra)
        got = chk.check(root)
    if len(got) != expected or (expected and "demo" not in got[0]):
        failures.append(f"{label}: expected {expected} complaint(s), got {got}")


run("public view, no declaration", abi(True), "", 1)
run("public view, egress = false", abi(True), EGRESS.format("false"), 1)
run("public view, declared", abi(True), EGRESS.format("true"), 0)
run("no public view, no declaration", abi(False), "", 0)
run("no public view, declared", abi(False), EGRESS.format("true"), 0)
run("no abi.json", None, "", 0)
run("method named publicView but not flagged", json.dumps({"methods": {"publicView": {"publicView": False}}}), "", 0)
run("visitor method (public) needs no declaration", json.dumps({"methods": {"a": {"public": True}}}), "", 0)

if failures:
    print("\n".join(failures))
    sys.exit(1)
print("bytes-egress-test: all cases pass.")
