#!/usr/bin/env python3
"""Where an app lives: `apps/<app>`, or `apps/hyperfeed/products/<app>` for a Hyperfeed product.

An app is named by its own folder (`mero-crm`) everywhere: CI matrices, release
inputs, `meroctl` arguments. Everything that turns that name into a path, or a
path into a name, goes through here.

  python3 scripts/app_dirs.py mero-crm     # apps/hyperfeed/products/mero-crm
"""

from __future__ import annotations

import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent

# Every folder that holds apps, relative to the repository root. The products come
# first: a checkout from before they moved keeps their ignored build output under
# `apps/<app>`, which is no app.
HOMES = ("apps/hyperfeed/products", "apps")

# `dir` is the app's folder, `app` its name, `rest` what follows inside it.
APP_RE = re.compile(r"^(?P<dir>apps/(?:hyperfeed/products/)?(?P<app>[^/]+))/(?P<rest>.+)$")


def patterns(inside: str) -> list[str]:
    """The glob for `inside` (say `logic/Cargo.toml`) in every app, one per home."""
    return [f"{home}/*/{inside}" for home in HOMES]


def find(root: pathlib.Path | str, inside: str) -> list[pathlib.Path]:
    """Every app's `inside`, in order of app name."""
    root = pathlib.Path(root)
    hits = [(p.relative_to(root / home).parts[0], p) for home in HOMES for p in root.glob(f"{home}/*/{inside}")]
    return [p for _, p in sorted(hits)]


def names(root: pathlib.Path | str) -> list[str]:
    """Every app, by name."""
    return sorted({p.name for home in HOMES for p in pathlib.Path(root, home).glob("*") if p.is_dir()})


def app_dir(app: str, root: pathlib.Path | str = ROOT) -> str:
    """`app`'s folder relative to `root`; `apps/<app>` when there is none."""
    for home in HOMES:
        if (pathlib.Path(root) / home / app).is_dir():
            return f"{home}/{app}"
    return f"apps/{app}"


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print(__doc__, file=sys.stderr)
        return 2
    found = app_dir(argv[0])
    if "/" in argv[0] or not (ROOT / found).is_dir():
        print(f"no app named {argv[0]!r}", file=sys.stderr)
        return 1
    print(found)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
