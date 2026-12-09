#!/usr/bin/env python3
"""A digest of every file that decides what a build is pinned to.

  pin-state.py [--root DIR]    one line per file: sha256 and path ("missing" for
                               a lockfile or manifest that is gone)

The files are scripts/apply-pins.py's: every file holding a pin
(scripts/pins.py), every lockfile and every app manifest. publish-component.yml
writes it right after `apply-pins.py "$TARGET"` and compares after the build,
so a build step that rewrites a lockfile or a pin (cargo without --locked, a
pnpm install that resolves) fails the job instead of signing a bundle built
from a tree that is neither target's pin set. For production the job also
re-runs `apply-pins.py production`; this covers staging, which has no
committed state to compare with.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("apply_pins", HERE / "apply-pins.py")
apply_pins = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(apply_pins)
pins = apply_pins.pins


def paths(root: Path) -> list[str]:
    found = set(apply_pins._pin_files(root)) | set(apply_pins._lockfiles(root))
    for pat in [pins.APP_MANIFESTS]:
        found |= {str(p.relative_to(root)) for p in root.glob(pat)}
    # Tracked files that no longer exist still count: a deleted lockfile is a
    # changed state, not a smaller one.
    globs = [":(glob)" + p for p in pins.LOCKFILES + [pins.APP_MANIFESTS]]
    r = subprocess.run(["git", "-C", str(root), "ls-files", "--", *globs], capture_output=True, text=True)
    if r.returncode == 0:
        found |= {line for line in r.stdout.splitlines() if line}
    return sorted(found)


def digest(root: Path) -> list[str]:
    out = []
    for rel in paths(root):
        p = root / rel
        h = hashlib.sha256(p.read_bytes()).hexdigest() if p.is_file() else "missing"
        out.append(f"{h}  {rel}")
    return out


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--root", type=Path, default=HERE.parent)
    args = ap.parse_args(argv)
    print("\n".join(digest(args.root.resolve())))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
