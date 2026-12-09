#!/usr/bin/env python3
"""The pushed ref decides the release target, by exact match."""

import importlib.util
import pathlib
import subprocess
import sys

SCRIPT = pathlib.Path(__file__).resolve().parents[1] / "release-target.py"

spec = importlib.util.spec_from_file_location("release_target", SCRIPT)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

assert mod.targets_for("refs/heads/main") == ["staging", "production"]

for ref in (
    "refs/heads/production",
    "refs/heads/feat/x",
    "refs/heads/chore/core-1.0.0-rc.45",
    "refs/heads/main2",
    "refs/heads/production/x",
    "refs/tags/v1",
    "refs/tags/main",
    "main",
    "",
):
    try:
        mod.targets_for(ref)
    except ValueError:
        continue
    raise AssertionError(f"{ref!r} must be refused")


def cli(ref):
    return subprocess.run([sys.executable, str(SCRIPT), ref], capture_output=True, text=True)


r = cli("refs/heads/main")
assert r.returncode == 0 and r.stdout.split() == ["staging", "production"], r
r = cli("refs/heads/production")
assert r.returncode == 2 and r.stdout == "", r
r = cli("refs/heads/feat/x")
assert r.returncode == 2 and r.stdout == "" and r.stderr.strip(), r
print("ok")
