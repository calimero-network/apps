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
    assert not (root.parent / ".repo.apply-pins").exists()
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
        assert not (root.parent / ".repo.apply-pins").exists()

    # killed while building (no journal): tree untouched, next run is clean
    root = make(tmp / "b")
    scratch = root.parent / ".repo.apply-pins"
    (scratch / "new").mkdir(parents=True)
    (scratch / "new/Cargo.toml").write_text("half")
    assert apply(root, "production").returncode == 0
    assert (root / "Cargo.toml").read_text() == BASE.format(v="rc.44")
    assert apply(root, "staging").returncode == 0
    assert "rc.43" in (root / "Cargo.toml").read_text()

print("ok")
