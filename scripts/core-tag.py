#!/usr/bin/env python3
"""The core release a component app builds, tests and packs with.

`component-core-tag` from the root Cargo.toml, unless the app is listed under
`[workspace.metadata.mero-apps.component-core-ahead]` (an app that runs on a newer
core ahead of the rest), whose tag wins. CI and release use it for the app's
`meroctl` (MEROCTL_TAG for scripts/install-meroctl.sh) and `merod`.

  scripts/core-tag.py mero-chat         # its ahead tag, if listed there
  scripts/core-tag.py kv-store          # component-core-tag
  scripts/core-tag.py --meroctl APP     # the meroctl release: the app's tag if ahead, else install-meroctl.sh's own
  scripts/core-tag.py --ahead           # the apps ahead, one per line
"""

from __future__ import annotations

import sys
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def values(root: Path = ROOT) -> dict:
    return tomllib.loads((root / "Cargo.toml").read_text()).get("workspace", {}).get("metadata", {}).get("mero-apps", {})


def ahead(root: Path = ROOT) -> dict[str, str]:
    return dict(values(root).get("component-core-ahead", {}))


def tag_for(app: str, root: Path = ROOT) -> str:
    v = values(root)
    return ahead(root).get(app) or v["component-core-tag"]


def main(argv: list[str]) -> int:
    if argv == ["--ahead"]:
        for app in sorted(ahead()):
            print(app)
        return 0
    if len(argv) == 2 and argv[0] == "--meroctl":
        # Empty: keep scripts/install-meroctl.sh's own pin.
        print(ahead().get(argv[1], ""))
        return 0
    if len(argv) != 1:
        print(__doc__, file=sys.stderr)
        return 2
    print(tag_for(argv[0]))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
