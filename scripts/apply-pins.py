#!/usr/bin/env python3
"""Swap the staging pin set into the tree before a staging build.

  apply-pins.py staging [--root DIR]     pins/staging/pins.toml through pins.write,
                                         plus its lockfiles copied over the tree's
  apply-pins.py production [--root DIR]  no-op; fails if the tree is not the
                                         committed (production) state
  apply-pins.py --check <set> [--root DIR]
                                         the set's lockfiles agree with its pins and
                                         manifests, checked in a scratch copy

Atomicity. The whole new state of every changed file is built in a scratch dir
beside the root (`.<root>.apply-pins`), a journal naming the files is written
last, then each file is moved into place with os.replace. A kill before the
journal leaves the tree untouched (the half-built scratch is discarded on the
next run). A kill after it leaves some files moved: the next run, of any
command, sees the journal and ROLLS FORWARD, finishing the moves, so the tree
is always fully production or fully staging, never a mix. Roll-forward rather
than roll-back because the scratch already holds every new file, so it needs no
backup copies of the old ones.

`production` verifies via git (`git status --porcelain` over the pin files and
lockfiles), since "unmodified" is relative to the commit.

The root Cargo.lock belongs to a virtual manifest with no members, so --check
skips it (cargo metadata --locked cannot run there); the file is still copied.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import tomllib
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("pins", HERE / "pins.py")
pins = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(pins)

STAGING = Path("pins/staging")
FAIL_AFTER = "APPLY_PINS_FAIL_AFTER"  # test hook: raise after N os.replace calls


def _lockfiles(base: Path) -> list[str]:
    out: list[str] = []
    for pat in pins.LOCKFILES:
        out += sorted(str(p.relative_to(base)) for p in base.glob(pat))
    return out


def _pin_files(root: Path) -> list[str]:
    found = pins._scan(root)
    return sorted(found)


def _scratch(root: Path) -> Path:
    return root.parent / f".{root.name}.apply-pins"


def _finish(root: Path) -> bool:
    """Roll forward a journaled apply. True if one was pending."""
    scratch = _scratch(root)
    journal = scratch / "journal.json"
    if not journal.exists():
        shutil.rmtree(scratch, ignore_errors=True)  # killed while building: discard
        return False
    limit = int(os.environ[FAIL_AFTER]) if FAIL_AFTER in os.environ else None
    done = 0
    for rel in json.loads(journal.read_text()):
        src = scratch / "new" / rel
        if not src.exists():
            continue  # already moved by an earlier, interrupted run
        if limit is not None and done >= limit:
            raise RuntimeError(f"{FAIL_AFTER}={limit}: interrupted after {done} replaces")
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        os.replace(src, root / rel)
        done += 1
    shutil.rmtree(scratch)
    return True


def apply_staging(root: Path) -> None:
    root = root.resolve()
    if _finish(root):
        print("note: finished an interrupted apply-pins run")
    stage = root / STAGING
    values = tomllib.loads((stage / "pins.toml").read_text())
    scratch = _scratch(root)
    new = scratch / "new"
    work = scratch / "work"
    # pins.write works on a root: give it copies of the files that hold pins.
    for rel in _pin_files(root):
        (work / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(root / rel, work / rel)
    pins.write(work, values)
    changed: list[str] = []
    for rel in _pin_files(root):
        if (work / rel).read_bytes() != (root / rel).read_bytes():
            changed.append(rel)
            (new / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(work / rel, new / rel)
    for rel in _lockfiles(stage):
        if not (root / rel).exists() or (root / rel).read_bytes() != (stage / rel).read_bytes():
            changed.append(rel)
            (new / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(stage / rel, new / rel)
    shutil.rmtree(work)
    (scratch / "journal.tmp").write_text(json.dumps(changed))
    os.replace(scratch / "journal.tmp", scratch / "journal.json")  # commit point
    _finish(root)


def verify_production(root: Path) -> str | None:
    root = root.resolve()
    if (_scratch(root) / "journal.json").exists():
        return "an interrupted apply-pins run is pending; re-run `apply-pins.py staging` to finish it"
    paths = _pin_files(root) + _lockfiles(root)
    r = subprocess.run(["git", "-C", str(root), "status", "--porcelain", "--", *paths], capture_output=True, text=True)
    if r.returncode != 0:
        return f"git status failed: {r.stderr.strip()}"
    if r.stdout.strip():
        return "tree differs from the committed production state:\n" + r.stdout.rstrip()
    return None


def _run(cmd: list[str], cwd: Path) -> tuple[bool, str]:
    r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True)
    return r.returncode == 0, (r.stdout + r.stderr).strip()


def _try(cmd: list[str], cwd: Path, offline_flag: str) -> tuple[bool, str]:
    """Offline first (works with warm caches); fall back to online."""
    ok, out = _run(cmd + [offline_flag], cwd)
    return ok, out if ok else _run(cmd, cwd)[1]


def check(which: str, root: Path) -> list[str]:
    root = root.resolve()
    problems: list[str] = []
    with tempfile.TemporaryDirectory(prefix="apply-pins-check-") as tmp:
        scratch = Path(tmp) / root.name
        shutil.copytree(root, scratch, ignore=shutil.ignore_patterns("node_modules", "target", ".git", ".*.apply-pins"))
        if which == "staging":
            apply_staging(scratch)
        ok, out = _try(["pnpm", "install", "--frozen-lockfile", "--lockfile-only"], scratch, "--offline")
        if not ok:
            problems.append(f"pnpm-lock.yaml: {out[-600:]}")
        for lock in _lockfiles(scratch):
            if lock == "Cargo.lock" or not lock.endswith("Cargo.lock"):
                continue  # root Cargo.lock: virtual manifest, nothing builds from it
            manifest = scratch / lock[: -len("Cargo.lock")] / "Cargo.toml"
            cmd = ["cargo", "metadata", "--locked", "--format-version", "1", "--manifest-path", str(manifest)]
            ok, out = _try(cmd, scratch, "--offline")
            if not ok:
                problems.append(f"{lock}: {out[-600:]}")
    return problems


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("set", choices=["staging", "production"])
    ap.add_argument("--root", type=Path, default=HERE.parent)
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args(argv[1:])
    try:
        if a.check:
            problems = check(a.set, a.root)
            for p in problems:
                print(f"error: {p}", file=sys.stderr)
            if not problems:
                print(f"ok: {a.set} lockfiles agree with their pins and manifests")
            return 1 if problems else 0
        if a.set == "staging":
            apply_staging(a.root)
            print("ok: staging pins and lockfiles applied")
            return 0
        err = verify_production(a.root)
        if err:
            print(f"error: {err}", file=sys.stderr)
            return 1
        print("ok: tree is the production state")
        return 0
    except Exception as e:  # noqa: BLE001
        print(f"error: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
