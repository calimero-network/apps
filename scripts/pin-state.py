#!/usr/bin/env python3
"""A digest of every file that decides what a build is pinned to.

  pin-state.py [--root DIR]    one line per file: sha256 and path ("missing" for
                               a tracked lockfile or manifest that is gone)

The files are scripts/pins.py's `guarded_paths`, the same set apply-pins.py
swaps and verifies: every file holding a pin, every lockfile and every app
manifest. publish-component.yml writes it right after `apply-pins.py "$TARGET"`
and compares after the build, so a build step that rewrites a lockfile or a pin
(cargo re-resolving: `meroctl app build` has no --locked, or a pnpm install that
resolves) fails the job instead of signing a bundle built from a tree that is
neither target's pin set. For production the job also re-runs
`apply-pins.py production`; this covers staging, which has no committed state to
compare with.

Exits 1 when the set cannot be listed (git fails): the guarded set never
silently shrinks.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("pins", HERE / "pins.py")
pins = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(pins)


def digest(root: Path) -> list[str]:
    out = []
    for rel in pins.guarded_paths(root):
        p = root / rel
        h = hashlib.sha256(p.read_bytes()).hexdigest() if p.is_file() else "missing"
        out.append(f"{h}  {rel}")
    return out


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--root", type=Path, default=HERE.parent)
    args = ap.parse_args(argv)
    try:
        lines = digest(args.root.resolve())
    except (RuntimeError, OSError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    print("\n".join(lines))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
