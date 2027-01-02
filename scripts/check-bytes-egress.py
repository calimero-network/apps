#!/usr/bin/env python3
"""Assert every app with a public view declares bytes egress.

Core refuses a release with `400 PUBLIC_VIEW_NEEDS_EGRESS` when its ABI has a
`publicView` method and the manifest lacks `bytes.egress = true`. A visitor
method (`public`, reached through a public link) needs no declaration.

Stdlib only: this runs in the always-on `metadata` job.
"""

import json
import os
import sys
import tomllib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from app_dirs import app_dir, names  # noqa: E402

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

FIX = "[package.metadata.calimero.bytes]\negress = true"


def public_views(abi_path):
    with open(abi_path, encoding="utf-8") as fh:
        methods = json.load(fh).get("methods", {})
    return sorted(name for name, m in methods.items() if m.get("publicView") is True)


def check(root=ROOT):
    """Every complaint, as lines to print; empty when every app with a public view declares egress."""
    errors = []
    for app in names(root):
        home = app_dir(app, root)
        logic = os.path.join(root, home, "logic")
        manifest = os.path.join(logic, "Cargo.toml")
        abi = os.path.join(logic, "res", "abi.json")
        if not (os.path.isfile(manifest) and os.path.isfile(abi)):
            continue
        public = public_views(abi)
        if not public:
            continue
        with open(manifest, "rb") as fh:
            meta = tomllib.load(fh).get("package", {}).get("metadata", {}).get("calimero", {})
        if meta.get("bytes", {}).get("egress") is not True:
            errors.append(
                f"{app}: public view(s) {', '.join(public)} but no bytes egress; "
                f"add to {home}/logic/Cargo.toml:\n\n{FIX}\n"
            )
    return errors


def main():
    errors = check(sys.argv[1] if len(sys.argv) > 1 else ROOT)
    if errors:
        print("Core refuses a release with a public view unless bytes egress is declared:\n")
        for e in errors:
            print(f"  {e}")
        return 1
    print("check-bytes-egress: every app with a public view declares bytes egress.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
