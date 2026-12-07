#!/usr/bin/env python3
"""Assert every app with a stream view and a served page declares bytes egress.

Cloud core answers 404 "no such stream" to a view stream sent to a session on
the app's own node-served page unless the release declares bytes egress.

Stdlib only: this runs in the always-on `metadata` job.
"""

import os
import re
import sys
import tomllib

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

STREAM_ATTR = re.compile(r"^\s*#\[app::answers_stream\b")

FIX = "[package.metadata.calimero.bytes]\negress = true"


def has_stream_view(logic):
    for dirpath, _, filenames in os.walk(os.path.join(logic, "src")):
        for f in filenames:
            if not f.endswith(".rs"):
                continue
            with open(os.path.join(dirpath, f), encoding="utf-8", errors="ignore") as fh:
                if any(STREAM_ATTR.match(line) for line in fh):
                    return True
    return False


def check(root=ROOT):
    """Every complaint, as lines to print; empty when every such app declares egress."""
    errors = []
    apps_dir = os.path.join(root, "apps")
    for app in sorted(os.listdir(apps_dir)):
        logic = os.path.join(apps_dir, app, "logic")
        manifest = os.path.join(logic, "Cargo.toml")
        if not os.path.isfile(manifest):
            continue
        with open(manifest, "rb") as fh:
            meta = tomllib.load(fh).get("package", {}).get("metadata", {}).get("calimero", {})
        if "frontend-dir" not in meta or not has_stream_view(logic):
            continue
        if meta.get("bytes", {}).get("egress") is not True:
            errors.append(
                f"{app}: has an `#[app::answers_stream]` view and a `frontend-dir` but no bytes egress; "
                f"add to apps/{app}/logic/Cargo.toml:\n\n{FIX}\n"
            )
    return errors


def main():
    errors = check(sys.argv[1] if len(sys.argv) > 1 else ROOT)
    if errors:
        print("Cloud refuses a stream view to the app's own page unless bytes egress is declared:\n")
        for e in errors:
            print(f"  {e}")
        return 1
    print("check-bytes-egress: every app with a stream view and a frontend declares bytes egress.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
