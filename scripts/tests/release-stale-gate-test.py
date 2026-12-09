#!/usr/bin/env python3
"""release-stale-gate.sh: a re-run publishes only while its commit is main's tip."""

import pathlib
import subprocess

GATE = pathlib.Path(__file__).resolve().parents[1] / "release-stale-gate.sh"
OLD, NEW = "a" * 40, "b" * 40


def gate(*args):
    return subprocess.run(["bash", str(GATE), *args], capture_output=True, text=True)


# attempt 1 always publishes, even with main moved on (push order covers it)
assert gate("1", OLD, NEW).returncode == 0
assert gate("1", OLD, "").returncode == 0
# attempt 2 on main's tip publishes
assert gate("2", NEW, NEW).returncode == 0
# attempt 2 with main moved past it refuses, naming the newer merge
r = gate("2", OLD, NEW)
assert r.returncode == 1 and "::error::" in r.stdout and NEW in r.stdout and "newer merge" in r.stdout, r
# attempt 3 likewise; an unreadable tip fails closed
assert gate("3", OLD, NEW).returncode == 1
r = gate("2", OLD, "")
assert r.returncode == 1 and "::error::" in r.stdout, r
# garbage in is refused, not published
assert gate("x", OLD, OLD).returncode == 1
assert gate("2", OLD).returncode == 2

print("release-stale-gate-test: ok")
