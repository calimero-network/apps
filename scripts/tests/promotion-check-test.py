#!/usr/bin/env python3
"""apply-pins --check-promotion: main's committed pins move only to the staged set."""

import pathlib
import subprocess
import sys
import tempfile

SCRIPT = pathlib.Path(__file__).resolve().parents[1] / "apply-pins.py"
ROOT_TOML = '[workspace]\nmembers = []\n[workspace.dependencies]\ncalimero-sdk = {{ git = "https://github.com/calimero-network/core.git", tag = "{v}" }}\n[workspace.metadata.mero-apps]\nmin-runtime-version = "{v}"\n'
APP_TOML = '[package]\nname = "{a}"\n[dependencies]\ncalimero-sdk = {{ git = "https://github.com/calimero-network/core", tag = "{v}" }}\n{extra}'
HINT = "committed pins move only by promotion: run fleet-bump with mode: promotion after staging runs this version"


def sh(*cmd, cwd=None):
    return subprocess.run(cmd, cwd=cwd, capture_output=True, text=True)


def git(root, *args):
    r = sh("git", "-c", "user.name=t", "-c", "user.email=t@t", *args, cwd=root)
    assert r.returncode == 0, r
    return r.stdout.strip()


def make(tmp, staging=True):
    """main: production rc.44, staging rc.45 (pins and lockfiles). Returns (root, base sha)."""
    root = tmp / "repo"
    (root / "apps/a/logic").mkdir(parents=True)
    (root / "Cargo.toml").write_text(ROOT_TOML.format(v="rc.44"))
    (root / "apps/a/logic/Cargo.toml").write_text(APP_TOML.format(a="a", v="rc.44", extra=""))
    (root / "Cargo.lock").write_text("prod-root\n")
    (root / "apps/a/logic/Cargo.lock").write_text("prod-a rc.44\n")
    (root / "pnpm-lock.yaml").write_text("prod-pnpm\n")
    if staging:
        (root / "pins/staging/apps/a/logic").mkdir(parents=True)
        (root / "pins/staging/pins.toml").write_text(
            '"Cargo.toml:workspace.dependencies.calimero-sdk" = "rc.45"\n'
            '"Cargo.toml:mero-apps.min-runtime-version" = "rc.45"\n'
            '"apps/a/logic/Cargo.toml:dependencies.calimero-sdk" = "rc.45"\n'
        )
        (root / "pins/staging/Cargo.lock").write_text("prod-root\n")
        (root / "pins/staging/apps/a/logic/Cargo.lock").write_text("stg-a rc.45\n")
        (root / "pins/staging/pnpm-lock.yaml").write_text("prod-pnpm\n")
    git(root, "init", "-q")
    git(root, "add", "-A")
    git(root, "commit", "-qm", "main")
    return root, git(root, "rev-parse", "HEAD")


def set_version(root, v):
    (root / "Cargo.toml").write_text(ROOT_TOML.format(v=v))
    (root / "apps/a/logic/Cargo.toml").write_text(APP_TOML.format(a="a", v=v, extra=""))


def run(root, base):
    return sh(sys.executable, str(SCRIPT), "--check-promotion", "--base", base, "--root", str(root))


with tempfile.TemporaryDirectory() as t:
    tmp = pathlib.Path(t)

    # an old-style fleet-bump: committed pins to rc.46 while staging holds rc.45 -> fails, names each pin
    root, base = make(tmp / "1")
    set_version(root, "rc.46")
    (root / "apps/a/logic/Cargo.lock").write_text("bumped-a rc.46\n")
    r = run(root, base)
    assert r.returncode == 1, r
    assert "Cargo.toml:workspace.dependencies.calimero-sdk: rc.44 -> rc.46, staged rc.45" in r.stderr, r.stderr
    assert "Cargo.toml:mero-apps.min-runtime-version: rc.44 -> rc.46, staged rc.45" in r.stderr, r.stderr
    assert "apps/a/logic/Cargo.toml:dependencies.calimero-sdk: rc.44 -> rc.46, staged rc.45" in r.stderr, r.stderr
    assert "apps/a/logic/Cargo.lock: changed while pins moved, and differs from pins/staging/apps/a/logic/Cargo.lock" in r.stderr, r.stderr
    assert HINT in r.stderr, r.stderr

    # the same bump, committed (CI checks a commit, not a dirty tree) -> still fails
    git(root, "commit", "-qam", "bump")
    assert run(root, base).returncode == 1

    # a promotion that copies staging (pins and lockfiles) -> passes
    root, base = make(tmp / "2")
    set_version(root, "rc.45")
    for lock in ("Cargo.lock", "apps/a/logic/Cargo.lock", "pnpm-lock.yaml"):
        (root / lock).write_bytes((root / "pins/staging" / lock).read_bytes())
    r = run(root, base)
    assert r.returncode == 0, r
    assert r.stdout.startswith("ok:"), r

    # an app PR adding a dependency, no pin moves -> passes (its staging copy follows, per --check staging)
    root, base = make(tmp / "3")
    (root / "apps/a/logic/Cargo.toml").write_text(APP_TOML.format(a="a", v="rc.44", extra='serde = "1"\n'))
    (root / "apps/a/logic/Cargo.lock").write_text("prod-a rc.44 + serde\n")
    (root / "pins/staging/apps/a/logic/Cargo.lock").write_text("stg-a rc.45 + serde\n")
    (root / "pnpm-lock.yaml").write_text("prod-pnpm + dep\n")
    r = run(root, base)
    assert r.returncode == 0, r

    # pins moved to the staged values, but a lockfile differs from its staged copy -> fails
    root, base = make(tmp / "4")
    set_version(root, "rc.45")
    (root / "apps/a/logic/Cargo.lock").write_text("regenerated-a rc.45\n")
    r = run(root, base)
    assert r.returncode == 1, r
    assert "apps/a/logic/Cargo.lock: changed while pins moved, and differs from pins/staging/apps/a/logic/Cargo.lock" in r.stderr, r.stderr
    assert "->" not in r.stderr, r.stderr  # every pin itself was fine

    # a value moved in both sets in one change (a non-core package bumped everywhere) -> passes
    root, base = make(tmp / "5")
    set_version(root, "rc.46")
    (root / "pins/staging/pins.toml").write_text((root / "pins/staging/pins.toml").read_text().replace("rc.45", "rc.46"))
    assert run(root, base).returncode == 0

    # a new app's keys are exempt (nothing to move from)
    root, base = make(tmp / "6")
    (root / "apps/b/logic").mkdir(parents=True)
    (root / "apps/b/logic/Cargo.toml").write_text(APP_TOML.format(a="b", v="rc.44", extra=""))
    (root / "apps/b/logic/Cargo.lock").write_text("prod-b\n")
    (root / "pins/staging/apps/b/logic").mkdir(parents=True)
    (root / "pins/staging/apps/b/logic/Cargo.lock").write_text("stg-b\n")
    assert run(root, base).returncode == 0

    # a base before the release line (no pins/staging/) is not guarded
    root, base = make(tmp / "7", staging=False)
    set_version(root, "rc.46")
    r = run(root, base)
    assert r.returncode == 0 and "nothing to guard" in r.stderr, r

    # an unknown base fails closed
    root, _ = make(tmp / "8")
    r = run(root, "0" * 40)
    assert r.returncode == 1 and "fetch-depth" in r.stderr, r

    # --check-promotion needs --base
    r = sh(sys.executable, str(SCRIPT), "--check-promotion", "--root", str(root))
    assert r.returncode == 2, r

print("ok: promotion-check")
