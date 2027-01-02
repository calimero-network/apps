#!/usr/bin/env python3
"""Swap the staging pin set into the tree before a staging build.

  apply-pins.py staging [--root DIR]     pins/staging/pins.toml through pins.write,
                                         plus its lockfiles copied over the tree's
  apply-pins.py production [--root DIR]  no-op; fails if the tree is not the
                                         committed (production) state
  apply-pins.py --check <set> [--root DIR]
                                         the set's lockfiles agree with its pins and
                                         manifests, checked in a scratch copy; for
                                         staging, every npm pin is one exact version
  apply-pins.py --check-promotion --base SHA [--root DIR]
                                         committed pins move only to staged values
                                         (see check_promotion)

`staging` first refuses (exit 1, nothing changed) unless pins/staging/ is
complete: its pins.toml keys equal pins.read(root) keys, and every lockfile the
tree has has a staging copy and vice versa. Every missing or extra item is named.

Atomicity. The whole new state of every changed file is built in a scratch dir
inside the checkout's git dir (`<git-dir>/apply-pins/`, per checkout, never
committed), a journal is written last, then each file is moved into place with
os.replace. A kill before the journal leaves the tree untouched (the half-built
scratch is discarded on the next run). A kill after it can leave a MIXED tree
until `staging` is re-run, which finishes the moves (roll-forward: the scratch
already holds every new file, so no backups are needed). `production` refuses a
mixed tree (pending journal, or files differing from HEAD), so it fails closed.
The journal records HEAD and a hash of pins/staging/; one that differs from now
is stale and is deleted with a warning on stderr, then the apply starts fresh.

`production` verifies via git (`git status --porcelain` over the pin files and
lockfile globs), since "unmodified" is relative to the commit; a deleted
lockfile counts as modified.

The root Cargo.lock belongs to a virtual manifest with no members, so --check
skips it (cargo metadata --locked cannot run there); the file is still copied.
"""

from __future__ import annotations

import argparse
import fnmatch
import hashlib
import importlib.util
import json
import os
import re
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


def _scratch(root: Path) -> Path:
    r = subprocess.run(["git", "-C", str(root), "rev-parse", "--absolute-git-dir"], capture_output=True, text=True)
    if r.returncode == 0:
        return Path(r.stdout.strip()) / "apply-pins"
    return root.parent / f".{root.name}.apply-pins"  # no git (--check's scratch copy)


def _head(root: Path) -> str:
    r = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 else "nogit"


def _stage_hash(stage: Path) -> str:
    h = hashlib.sha256()
    for p in sorted(q for q in stage.rglob("*") if q.is_file()):
        h.update(str(p.relative_to(stage)).encode() + b"\0" + p.read_bytes() + b"\0")
    return h.hexdigest()


def completeness(root: Path) -> list[str]:
    """Everything the staging set lacks or has too much of, by name."""
    stage = root / STAGING
    if not (stage / "pins.toml").exists():
        return [f"{STAGING}/pins.toml is missing"]
    values = tomllib.loads((stage / "pins.toml").read_text())
    have = set(pins.read(root))
    out = [f"pins.toml lacks key: {k}" for k in sorted(have - set(values))]
    out += [f"pins.toml has key the tree does not: {k}" for k in sorted(set(values) - have)]
    tree, stg = set(pins.lockfiles(root)), set(pins.lockfiles(stage))
    out += [f"no staging copy of lockfile: {k}" for k in sorted(tree - stg)]
    out += [f"staging lockfile with no counterpart in the tree: {k}" for k in sorted(stg - tree)]
    return out


def _finish(root: Path) -> bool:
    """Roll forward a journaled apply. True if one was pending."""
    scratch = _scratch(root)
    journal = scratch / "journal.json"
    if not journal.exists():
        shutil.rmtree(scratch, ignore_errors=True)  # killed while building: discard
        return False
    meta = json.loads(journal.read_text())
    if meta["head"] != _head(root) or meta["stage"] != _stage_hash(root / STAGING):
        print("::warning::discarding a stale apply-pins journal (written for another commit or staging set)", file=sys.stderr)
        shutil.rmtree(scratch)
        return False
    limit = int(os.environ[FAIL_AFTER]) if FAIL_AFTER in os.environ else None
    done = 0
    for rel in meta["files"]:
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
    missing = completeness(root)
    if missing:
        raise RuntimeError("the staging set is incomplete, nothing changed:\n  " + "\n  ".join(missing))
    if _finish(root):
        print("note: finished an interrupted apply-pins run")
    stage = root / STAGING
    values = tomllib.loads((stage / "pins.toml").read_text())
    scratch = _scratch(root)
    new = scratch / "new"
    work = scratch / "work"
    # pins.write works on a root: give it copies of the files that hold pins.
    for rel in pins.pin_files(root):
        (work / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(root / rel, work / rel)
    pins.write(work, values)
    changed: list[str] = []
    for rel in pins.pin_files(root):
        if (work / rel).read_bytes() != (root / rel).read_bytes():
            changed.append(rel)
            (new / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(work / rel, new / rel)
    for rel in pins.lockfiles(stage):
        if not (root / rel).exists() or (root / rel).read_bytes() != (stage / rel).read_bytes():
            changed.append(rel)
            (new / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(stage / rel, new / rel)
    shutil.rmtree(work)
    (scratch / "journal.tmp").write_text(json.dumps({"head": _head(root), "stage": _stage_hash(stage), "files": changed}))
    os.replace(scratch / "journal.tmp", scratch / "journal.json")  # commit point
    _finish(root)


def verify_production(root: Path) -> str | None:
    root = root.resolve()
    if (_scratch(root) / "journal.json").exists():
        return f"an interrupted apply-pins run is pending: remove {_scratch(root)} (the tree is mixed: also restore it with `git checkout -- .`), or re-run `apply-pins.py staging` to finish it, which makes a staging tree"
    paths = pins.guarded_pathspecs(root)
    r = subprocess.run(["git", "-C", str(root), "status", "--porcelain", "--", *paths], capture_output=True, text=True)
    if r.returncode != 0:
        return f"git status failed: {r.stderr.strip()}"
    if r.stdout.strip():
        files = " ".join(line[3:] for line in r.stdout.splitlines())
        return f"tree differs from the committed production state:\n{r.stdout.rstrip()}\nrestore production with: git checkout -- {files}"
    return None


def _run(cmd: list[str], cwd: Path) -> tuple[bool, str]:
    r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True)
    return r.returncode == 0, (r.stdout + r.stderr).strip()


def _try(cmd: list[str], cwd: Path, offline_flag: str) -> tuple[bool, str]:
    """Offline first (works with warm caches); fall back to online."""
    ok, out = _run(cmd + [offline_flag], cwd)
    # The online retry decides the result: a cold cache (every fresh CI runner)
    # fails offline and must still pass when the lock agrees.
    return (ok, out) if ok else _run(cmd, cwd)


def _problem(which: str, lock: str, out: str) -> str:
    """One line per fact. Staging: name the pins/staging/ copy the author must fix."""
    if which != "staging":
        return f"{lock}: {out[-600:]}"
    first = next((ln for ln in out.splitlines() if "error" in ln.lower()), out.strip()[:200])
    return (
        f"pins/staging/{lock}: {first.strip()[:300]}\n"
        f"  fix: in a scratch copy run `python3 scripts/apply-pins.py staging`, refresh the lock there "
        f"(`cargo update -p <dep>` / `pnpm install`), then copy it back to pins/staging/{lock}"
    )


# One version, nothing a resolver could move: 1.0.0-rc.43, 10.3.0. Not ^1.0.0-rc.43,
# which a regenerated lock reads as "any later 1.0.0-rc.N", abandoned candidates included.
EXACT = re.compile(r"^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$")


def inexact(root: Path) -> list[str]:
    """Every staging npm pin that is a range rather than one version.

    The staging set names what a staging build runs; the lockfile only records
    it. A range there lets the next `pnpm install` (a cut's lock refresh, a hand
    fix) pick a different version than the one the set claims, and core's cut
    moves only pins it can read as a version."""
    values = tomllib.loads((root / STAGING / "pins.toml").read_text())
    return [
        f"pins/staging/pins.toml: {k} = {v!r} is a range; staging pins name one exact version (the one pins/staging/pnpm-lock.yaml resolves)"
        for k, v in values.items()
        if k.startswith(pins.WORKSPACE + ":") and not EXACT.match(v)
    ]


def check(which: str, root: Path) -> list[str]:
    root = root.resolve()
    problems: list[str] = completeness(root) if which == "staging" else []
    if which == "staging" and not problems:
        problems = inexact(root)
    if problems:
        return problems
    with tempfile.TemporaryDirectory(prefix="apply-pins-check-") as tmp:
        scratch = Path(tmp) / root.name
        shutil.copytree(root, scratch, ignore=shutil.ignore_patterns("node_modules", "target", ".git", ".*.apply-pins"))
        if which == "staging":
            apply_staging(scratch)
        ok, out = _try(["pnpm", "install", "--frozen-lockfile", "--lockfile-only"], scratch, "--offline")
        if not ok:
            problems.append(_problem(which, "pnpm-lock.yaml", out))
        for lock in pins.lockfiles(scratch):
            if lock == "Cargo.lock" or not lock.endswith("Cargo.lock"):
                continue  # root Cargo.lock: virtual manifest, nothing builds from it
            manifest = scratch / lock[: -len("Cargo.lock")] / "Cargo.toml"
            cmd = ["cargo", "metadata", "--locked", "--format-version", "1", "--manifest-path", str(manifest)]
            ok, out = _try(cmd, scratch, "--offline")
            if not ok:
                problems.append(_problem(which, lock, out))
    return problems


PROMOTION_HINT = "committed pins move only by promotion: run fleet-bump with mode: promotion after staging runs this version"


def _git_tree_files(root: Path, base: str) -> list[str]:
    r = subprocess.run(["git", "-C", str(root), "ls-tree", "-r", "--name-only", base], capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"cannot list {base} in {root}: {r.stderr.strip()} (does the checkout have fetch-depth: 0?)")
    return r.stdout.splitlines()


PIN_FILE_PATTERNS = ["Cargo.toml", pins.MEROCTL, pins.ACTION, pins.WORKSPACE, *pins.APP_MANIFESTS]


def _matches(rel: str, pats: list[str]) -> bool:
    """rel matches one of pins.py's glob patterns (`*` within one path segment)."""
    parts = rel.split("/")
    return any(len(parts) == len(p.split("/")) and all(fnmatch.fnmatchcase(a, b) for a, b in zip(parts, p.split("/"))) for p in pats)


def _materialize(root: Path, base: str, rels: list[str], dest: Path) -> None:
    for rel in rels:
        r = subprocess.run(["git", "-C", str(root), "show", f"{base}:{rel}"], capture_output=True)
        if r.returncode != 0:
            raise RuntimeError(f"git show {base}:{rel} failed: {r.stderr.decode().strip()}")
        (dest / rel).parent.mkdir(parents=True, exist_ok=True)
        (dest / rel).write_bytes(r.stdout)


def check_promotion(root: Path, base: str) -> list[str]:
    """Main's committed pins move only to the staged set.

    For every pin key present at `base` and in the working tree whose value
    differs, the new value must equal the working tree's pins/staging/pins.toml
    value. New and removed keys (an app added or deleted) are exempt. A change
    that moves a value in both sets at once (a non-core package bumped
    everywhere) passes; the old one-set bump of the committed pins does not.

    When at least one pin key moved, every lockfile that differs from `base`
    must be byte-identical to its pins/staging/ copy. When no pin key moved, a
    lockfile change is an app change (a dependency added) and is allowed:
    `--check staging` already forces its pins/staging/ copy to follow.

    A `base` without pins/staging/pins.toml predates the release line: there is
    nothing to promote from yet, so the guard does not apply (noted on stderr).
    """
    root = root.resolve()
    files = _git_tree_files(root, base)
    stage_rel = f"{STAGING}/pins.toml"
    if stage_rel not in files:
        print(f"note: {base} has no {stage_rel}: the release line starts with this change, nothing to guard", file=sys.stderr)
        return []
    if not (root / stage_rel).exists():
        return [f"{stage_rel} is missing from the tree"]
    guarded = [f for f in files if _matches(f, PIN_FILE_PATTERNS + pins.LOCKFILES)]
    with tempfile.TemporaryDirectory(prefix="apply-pins-base-") as tmp:
        old_root = Path(tmp)
        _materialize(root, base, guarded, old_root)
        old = pins.read(old_root)
        old_locks = {rel: (old_root / rel).read_bytes() for rel in pins.lockfiles(old_root)}
    new = pins.read(root)
    staged = tomllib.loads((root / stage_rel).read_text())
    stage = root / STAGING

    problems: list[str] = []
    moved = sorted(k for k in old.keys() & new.keys() if old[k] != new[k])
    for k in moved:
        want = staged.get(k)
        if new[k] != want:
            problems.append(f"{k}: {old[k]} -> {new[k]}, staged {want if want is not None else '(no staged value)'}")
    if moved:
        new_locks = set(pins.lockfiles(root))
        for rel in sorted(new_locks | set(old_locks)):
            here = (root / rel).read_bytes() if rel in new_locks else None
            if here == old_locks.get(rel):
                continue
            copy = (stage / rel).read_bytes() if (stage / rel).exists() else None
            if here is None:
                problems.append(f"{rel}: deleted while pins moved")
            elif copy is None:
                problems.append(f"{rel}: changed while pins moved, and pins/staging/{rel} does not exist")
            elif here != copy:
                problems.append(f"{rel}: changed while pins moved, and differs from pins/staging/{rel}")
    return problems


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("set", nargs="?", choices=["staging", "production"])
    ap.add_argument("--root", type=Path, default=HERE.parent)
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--check-promotion", action="store_true")
    ap.add_argument("--base", help="with --check-promotion: the commit the change is measured from")
    a = ap.parse_args(argv[1:])
    if a.check_promotion:
        if a.set or a.check or not a.base:
            ap.error("--check-promotion takes --base SHA and no set")
    elif not a.set:
        ap.error("a set (staging or production) is required")
    try:
        if a.check_promotion:
            problems = check_promotion(a.root, a.base)
            for p in problems:
                print(f"error: {p}", file=sys.stderr)
            if problems:
                print(f"hint: {PROMOTION_HINT}", file=sys.stderr)
                return 1
            print(f"ok: every committed pin that moved since {a.base} moved to its staged value")
            return 0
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
