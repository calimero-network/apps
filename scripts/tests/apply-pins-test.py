#!/usr/bin/env python3
"""apply-pins swaps exactly the staging set in, atomically; production verifies a clean tree."""

import os
import pathlib
import shutil
import subprocess
import sys
import tempfile

SCRIPTS = pathlib.Path(__file__).resolve().parents[1]
SCRIPT = SCRIPTS / "apply-pins.py"
BASE = '[workspace]\nmembers = []\n[workspace.dependencies]\ncalimero-sdk = {{ git = "https://github.com/calimero-network/core.git", tag = "{v}" }}\n[workspace.metadata.mero-apps]\nmin-runtime-version = "{v}"\n'


def sh(*cmd, cwd=None, env=None):
    return subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, env=env)


def make(tmp):
    root = tmp / "repo"
    (root / "pins/staging/apps/a/logic").mkdir(parents=True)
    (root / "apps/a/logic").mkdir(parents=True)
    (root / "Cargo.toml").write_text(BASE.format(v="rc.44"))
    (root / "apps/a/logic/Cargo.toml").write_text('[package]\nname = "a"\n[dependencies]\ncalimero-sdk = { git = "https://github.com/calimero-network/core", tag = "rc.44" }\n')
    (root / "Cargo.lock").write_text("prod-root\n")
    (root / "apps/a/logic/Cargo.lock").write_text("prod-a\n")
    (root / "pnpm-lock.yaml").write_text("prod-pnpm\n")
    (root / "pins/staging/pins.toml").write_text(
        '"Cargo.toml:workspace.dependencies.calimero-sdk" = "rc.43"\n'
        '"Cargo.toml:mero-apps.min-runtime-version" = "rc.43"\n'
        '"apps/a/logic/Cargo.toml:dependencies.calimero-sdk" = "rc.43"\n'
    )
    (root / "pins/staging/Cargo.lock").write_text("stg-root\n")
    (root / "pins/staging/apps/a/logic/Cargo.lock").write_text("stg-a\n")
    (root / "pins/staging/pnpm-lock.yaml").write_text("stg-pnpm\n")
    for c in (["init", "-q"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x"]):
        assert sh("git", *c, cwd=root).returncode == 0
    return root


def apply(root, *args, env=None):
    e = dict(os.environ, **(env or {}))
    return sh(sys.executable, str(SCRIPT), *args, "--root", str(root), env=e)


def snapshot(root):
    return {str(p.relative_to(root)): p.read_text() for p in root.rglob("*") if p.is_file() and ".git" not in p.parts}


with tempfile.TemporaryDirectory() as t:
    tmp = pathlib.Path(t)

    # staging changes exactly the pin values and the lockfiles
    root = make(tmp / "1")
    before = snapshot(root)
    r = apply(root, "staging")
    assert r.returncode == 0, r
    after = snapshot(root)
    changed = {k for k in before if before[k] != after[k]}
    assert changed == {"Cargo.toml", "apps/a/logic/Cargo.toml", "Cargo.lock", "apps/a/logic/Cargo.lock", "pnpm-lock.yaml"}, changed
    assert set(before) == set(after)
    assert after["Cargo.toml"] == before["Cargo.toml"].replace("rc.44", "rc.43")
    assert after["apps/a/logic/Cargo.toml"] == before["apps/a/logic/Cargo.toml"].replace("rc.44", "rc.43")
    assert after["pnpm-lock.yaml"] == "stg-pnpm\n" and after["apps/a/logic/Cargo.lock"] == "stg-a\n"
    assert not (root / ".git/apply-pins").exists()
    # idempotent
    assert apply(root, "staging").returncode == 0 and snapshot(root) == after
    # a staged tree is not production
    assert apply(root, "production").returncode == 1

    # production: clean tree 0, dirtied pin 1
    root = make(tmp / "2")
    r = apply(root, "production")
    assert r.returncode == 0, r
    p = root / "Cargo.toml"
    p.write_text(p.read_text().replace('min-runtime-version = "rc.44"', 'min-runtime-version = "rc.43"'))
    r = apply(root, "production")
    assert r.returncode == 1 and r.stderr.strip(), r

    # a kill between file writes: a re-run of the same command leaves the tree fully staging
    for n in range(0, 5):
        root = make(tmp / f"k{n}")
        full = make(tmp / f"f{n}")
        assert apply(full, "staging").returncode == 0
        r = apply(root, "staging", env={"APPLY_PINS_FAIL_AFTER": str(n)})
        assert r.returncode == 1 and "interrupted" in r.stderr, (n, r)
        # between files: the mix is recoverable, and production refuses it
        assert apply(root, "production").returncode == 1
        r = apply(root, "staging")
        assert r.returncode == 0, r
        assert snapshot(root) == snapshot(full), n
        assert not (root / ".git/apply-pins").exists()

    # killed while building (no journal): tree untouched, next run is clean
    root = make(tmp / "b")
    scratch = root / ".git/apply-pins"
    (scratch / "new").mkdir(parents=True)
    (scratch / "new/Cargo.toml").write_text("half")
    assert apply(root, "production").returncode == 0
    assert (root / "Cargo.toml").read_text() == BASE.format(v="rc.44")
    assert apply(root, "staging").returncode == 0
    assert "rc.43" in (root / "Cargo.toml").read_text()

    # I1: an app on main with no staging keys, or a missing staging lockfile: refused, nothing changed
    root = make(tmp / "i1a")
    (root / "apps/b/logic").mkdir(parents=True)
    (root / "apps/b/logic/Cargo.toml").write_text('[package]\nname = "b"\n[dependencies]\ncalimero-sdk = { git = "https://github.com/calimero-network/core", tag = "rc.44" }\n')
    (root / "apps/b/logic/Cargo.lock").write_text("prod-b\n")
    before = snapshot(root)
    r = apply(root, "staging")
    assert r.returncode == 1 and "apps/b/logic/Cargo.toml:dependencies.calimero-sdk" in r.stderr and "apps/b/logic/Cargo.lock" in r.stderr, r
    assert snapshot(root) == before
    assert apply(root, "--check", "staging").returncode == 1
    root = make(tmp / "i1b")
    (root / "pins/staging/apps/a/logic/Cargo.lock").unlink()
    before = snapshot(root)
    r = apply(root, "staging")
    assert r.returncode == 1 and "apps/a/logic/Cargo.lock" in r.stderr, r
    assert snapshot(root) == before

    # I2: a journal left by commit A is stale after commit B changes a staging lockfile
    root = make(tmp / "i2")
    r = apply(root, "staging", env={"APPLY_PINS_FAIL_AFTER": "1"})
    assert r.returncode == 1
    sh("git", "checkout", "-q", "--", ".", cwd=root)  # back to commit A's tree, journal left behind
    (root / "pins/staging/pnpm-lock.yaml").write_text("stg-pnpm-B\n")
    for c in (["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "B"]):
        assert sh("git", *c, cwd=root).returncode == 0
    r = apply(root, "staging")
    assert r.returncode == 0 and "stale" in r.stderr, r
    assert (root / "pnpm-lock.yaml").read_text() == "stg-pnpm-B\n"
    assert (root / "apps/a/logic/Cargo.lock").read_text() == "stg-a\n"
    assert not (root / ".git/apply-pins").exists()

    # Q2: a deleted lockfile fails production, and the message says how to restore
    root = make(tmp / "q2")
    (root / "apps/a/logic/Cargo.lock").unlink()
    r = apply(root, "production")
    assert r.returncode == 1 and "git checkout -- " in r.stderr and "apps/a/logic/Cargo.lock" in r.stderr, r

# the --check staging message names the pins/staging/ copy and the fix; production's stays as is
import importlib.util

_spec = importlib.util.spec_from_file_location("apply_pins", SCRIPT)
_ap = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_ap)
_out = "error: the lock file /tmp/x/Cargo.lock needs to be updated but --locked was passed\nIf you want, use --offline"
_m = _ap._problem("staging", "apps/a/logic/Cargo.lock", _out)
assert _m.startswith("pins/staging/apps/a/logic/Cargo.lock: error: the lock file"), _m
assert "--offline" not in _m and "apply-pins.py staging" in _m and "cargo update -p" in _m and "copy it back to pins/staging/apps/a/logic/Cargo.lock" in _m, _m
assert _ap._problem("production", "apps/a/logic/Cargo.lock", _out).startswith("apps/a/logic/Cargo.lock: error")

# a cold cache: offline fails, the online retry passes -> the check passes (every fresh CI runner)
_calls = []
# --check staging refuses a range among the staging npm pins, before installing anything
with tempfile.TemporaryDirectory() as t:
    root = make(pathlib.Path(t) / "x")
    (root / "pnpm-workspace.yaml").write_text('catalog:\n  "@calimero-network/mero-icons": ^1.0.0-rc.44\n  "@calimero-network/mero-platform": 0.1.0\n')
    with open(root / "pins/staging/pins.toml", "a") as f:
        f.write('"pnpm-workspace.yaml:catalog.@calimero-network/mero-icons" = "^1.0.0-rc.43"\n')
        f.write('"pnpm-workspace.yaml:catalog.@calimero-network/mero-platform" = "0.1.0"\n')
    r = apply(root, "--check", "staging")
    assert r.returncode == 1 and "mero-icons = '^1.0.0-rc.43' is a range" in r.stderr and "mero-platform" not in r.stderr, r
    assert [p for p in _ap.inexact(root) if "mero-icons" in p] and len(_ap.inexact(root)) == 1
for v in ("1.0.0-rc.43", "10.3.0", "2.4.0", "0.0.0-bootstrap.0"):
    assert _ap.EXACT.match(v), v
for v in ("^1.0.0-rc.43", "~5.8.3", ">=1.0.0", "1.x", "*", "latest", "1.0.0 || 2.0.0", "catalog:"):
    assert not _ap.EXACT.match(v), v

_real_run = _ap._run
_ap._run = lambda cmd, cwd: (_calls.append(cmd) or ("--offline" not in cmd), "offline miss" if "--offline" in cmd else "online ok")
assert _ap._try(["cargo", "metadata"], pathlib.Path("."), "--offline") == (True, "online ok"), _calls
assert _ap._try(["x"], pathlib.Path("."), "--offline")[0] is True
_ap._run = lambda cmd, cwd: (False, "both fail")
assert _ap._try(["x"], pathlib.Path("."), "--offline") == (False, "both fail")
_ap._run = _real_run

print("ok")
