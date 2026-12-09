#!/usr/bin/env python3
"""A PR into `production` may not move core or SDK pins alongside app changes.

`main` is staging and tracks core candidates; `production` tracks production's
core. A merge from main would otherwise carry candidate pins in silently, so a
PR into production either moves no pin, or is a pure pin bump: every file it
changes is a pin file or a lockfile (what the fleet bump opens).

Pins, compared as parsed values (a reformat is not a pin change):
  Cargo.toml                 core git deps in [workspace.dependencies], and under
                             [workspace.metadata.mero-apps]: min-runtime-version,
                             merod-image, component-core-tag,
                             component-min-runtime-version, component-core-ahead
  pnpm-workspace.yaml        catalog entries named @calimero-network/*
  scripts/install-meroctl.sh the TAG default
  apps/*/logic/Cargo.toml    every dependency on core's git
Lockfiles (Cargo.lock, apps/*/logic/Cargo.lock, pnpm-lock.yaml) are pin-adjacent.

Usage: scripts/check-production-pins.py --base <sha> --head <sha>
"""

from __future__ import annotations

import argparse
import fnmatch
import importlib.util
import re
import subprocess
import sys
import tomllib
from pathlib import Path

import yaml

# Reuse the component-pins parser rather than a second one.
_spec = importlib.util.spec_from_file_location("check_component_pins", Path(__file__).with_name("check-component-pins.py"))
_cp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_cp)

ROOT_KEYS = ("min-runtime-version", "merod-image", "component-core-tag", "component-min-runtime-version", "component-core-ahead")
PIN_FILES = ("Cargo.toml", "pnpm-workspace.yaml", "scripts/install-meroctl.sh", "apps/*/logic/Cargo.toml")
LOCKFILES = ("Cargo.lock", "apps/*/logic/Cargo.lock", "pnpm-lock.yaml")
TAG_RE = re.compile(r"^TAG=.*$", re.M)


def git(*args: str) -> str:
    return subprocess.run(["git", *args], capture_output=True, text=True, check=True).stdout


def show(rev: str, path: str) -> str | None:
    r = subprocess.run(["git", "show", f"{rev}:{path}"], capture_output=True, text=True)
    return r.stdout if r.returncode == 0 else None


def core_deps(manifest: dict) -> dict:
    out = {}
    for label, table in _cp.dependency_tables(manifest):
        for name, spec in table.items():
            if isinstance(spec, dict) and _cp.CORE in spec.get("git", ""):
                out[f"{label}.{name}"] = {k: spec.get(k) for k in ("git", "tag", "branch", "rev", "path")}
    return out


def pins_of(path: str, text: str | None) -> dict:
    """The pin values in one file, as {name: value}."""
    if text is None:
        return {}
    if path == "pnpm-workspace.yaml":
        catalog = (yaml.safe_load(text) or {}).get("catalog") or {}
        return {f"catalog.{k}": str(v) for k, v in catalog.items() if k.startswith("@calimero-network/")}
    if path == "scripts/install-meroctl.sh":
        return {"TAG": "".join(TAG_RE.findall(text))}
    manifest = tomllib.loads(text)
    if path == "Cargo.toml":
        ws = manifest.get("workspace", {})
        out = {f"workspace.dependencies.{k}": v for k, v in core_deps({"dependencies": ws.get("dependencies", {})}).items()}
        meta = ws.get("metadata", {}).get("mero-apps", {})
        out.update({f"mero-apps.{k}": meta[k] for k in ROOT_KEYS if k in meta})
        return out
    return core_deps(manifest)


def is_pin_file(path: str) -> bool:
    return any(fnmatch.fnmatchcase(path, g) for g in PIN_FILES + LOCKFILES)


def moved_pins(base: str, head: str, changed: list[str]) -> list[str]:
    moved = []
    for path in changed:
        if not any(fnmatch.fnmatchcase(path, g) for g in PIN_FILES):
            continue
        before, after = pins_of(path, show(base, path)), pins_of(path, show(head, path))
        for name in sorted(set(before) | set(after)):
            if before.get(name) != after.get(name):
                moved.append(f"{path}: {name}: {before.get(name)!r} -> {after.get(name)!r}")
    return moved


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", required=True)
    ap.add_argument("--head", required=True)
    args = ap.parse_args()
    # The PR's own change: from where the branch left the base, not the base tip.
    base = git("merge-base", args.base, args.head).strip()
    changed = [p for p in git("diff", "--name-only", base, args.head).splitlines() if p]
    moved = moved_pins(base, args.head, changed)
    if not moved:
        print(f"no core or SDK pin moves in {len(changed)} changed file(s)")
        return 0
    others = [p for p in changed if not is_pin_file(p)]
    if not others:
        print(f"pure pin bump ({len(moved)} pin(s) moved, only pin files and lockfiles changed)")
        return 0
    for m in moved:
        print(f"::error::pin moved: {m}")
    shown = ", ".join(others[:5]) + (f" and {len(others) - 5} more" if len(others) > 5 else "")
    print(f"::error::a PR into production may not move core or SDK pins together with other changes ({shown}). "
          "Land the pin bump as its own PR (pin files and lockfiles only).")
    return 1


if __name__ == "__main__":
    sys.exit(main())
