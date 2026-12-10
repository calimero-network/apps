#!/usr/bin/env python3
"""What a Release run does for each component app: release, promote, or nothing.

THE RELEASE PR PICKS THE VERSION. Each app records the version it releases in
apps/<app>/logic/release-version (one line, X.Y.Z), changed only by a reviewed
pull request. Neither registry picks a number any more.

Per app, with V its recorded version, the two registries decide the action:

  production has V                     nothing: V is released.
  production's newest is at least V    error: a release takes a number above
                                       production's newest.
  staging has V, yanked                error: V was never promoted and is on the
                                       deny-list; a retry takes the next number.
  staging has V                        promote: the same signed file goes from
                                       staging to production, after its e2e.
  neither has V                        release: sign once, publish to staging,
                                       e2e on that file, then promote it.

So a Release run is idempotent: re-running it after any failure picks up where
it stopped, and a version is signed at most once (a second build of V is
refused by the staging registry, which never takes a version twice).

Usage:
  scripts/release-plan.py [--app APP]     print the matrix: a JSON list of
                                          {app, package, version, action}
  scripts/release-plan.py --check [--app APP]
                                          the same checks, no matrix: for CI

Env: CALIMERO_STAGING_REGISTRY_URL (https://apps.staging.cloud.calimero.network)
and CALIMERO_REGISTRY_URL (https://apps.calimero.network). Read-only: GETs only.
"""

from __future__ import annotations

import argparse
import json
import os
import pathlib
import re
import subprocess
import sys
import tomllib
import urllib.error
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]
VERSION_RE = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")
PACKAGE_RE = re.compile(r"^[a-z0-9][a-z0-9.-]*$")

STAGING = os.environ.get(
    "CALIMERO_STAGING_REGISTRY_URL", "https://apps.staging.cloud.calimero.network"
)
PRODUCTION = os.environ.get("CALIMERO_REGISTRY_URL", "https://apps.calimero.network")


class PlanError(Exception):
    pass


def parse_version(text: str) -> tuple[int, int, int]:
    m = VERSION_RE.match(text)
    if not m:
        raise PlanError(f"'{text}' is not X.Y.Z")
    return tuple(int(x) for x in m.groups())  # type: ignore[return-value]


def recorded_version(app: str) -> str:
    path = ROOT / "apps" / app / "logic" / "release-version"
    if not path.is_file():
        raise PlanError(f"{app}: {path.relative_to(ROOT)} does not exist")
    text = path.read_text().strip()
    try:
        parse_version(text)
    except PlanError as e:
        raise PlanError(f"{app}: {path.relative_to(ROOT)}: {e}") from None
    return text


def package_id(app: str) -> str:
    with open(ROOT / "apps" / app / "logic" / "Cargo.toml", "rb") as f:
        package = tomllib.load(f)["package"]["metadata"]["calimero"]["package"]
    if not PACKAGE_RE.match(package):
        raise PlanError(f"{app}: unexpected package id '{package}'")
    return package


def published(registry: str, package: str) -> dict[str, bool]:
    """{version: yanked} for every version the registry lists for the package."""
    url = f"{registry.rstrip('/')}/api/bundles?" + urllib.parse.urlencode(
        {"package": package, "all_versions": "true"}
    )
    try:
        with urllib.request.urlopen(url, timeout=30) as r:
            body = json.load(r)
    except (urllib.error.URLError, json.JSONDecodeError, TimeoutError) as e:
        # Never guess: an unreadable registry must not read as "nothing there".
        raise PlanError(f"could not read {url}: {e}") from None
    if not isinstance(body, list):
        raise PlanError(f"{url} did not return a bundle list")
    return {
        b["appVersion"]: bool(b.get("yanked"))
        for b in body
        if isinstance(b, dict) and isinstance(b.get("appVersion"), str)
    }


def decide(version: str, production: dict[str, bool], staging: dict[str, bool]) -> str:
    """'released', 'promote' or 'release'; raises PlanError for a bad state."""
    v = parse_version(version)
    if version in production:
        return "released"
    newest = max(
        (parse_version(p) for p in production if VERSION_RE.match(p)), default=None
    )
    if newest is not None and newest >= v:
        raise PlanError(
            f"{version} is not above production's newest "
            f"{'.'.join(map(str, newest))}: a release takes a higher number"
        )
    if version in staging:
        if staging[version]:
            raise PlanError(
                f"{version} is on staging, yanked: it was never promoted, "
                "so it is denied; the release PR takes the next number"
            )
        return "promote"
    return "release"


def component_apps() -> list[str]:
    out = subprocess.check_output([str(ROOT / "scripts" / "component-apps.sh"), "all"])
    return json.loads(out)


def plan(apps: list[str]) -> tuple[list[dict], list[str]]:
    matrix, errors = [], []
    for app in apps:
        try:
            version = recorded_version(app)
            package = package_id(app)
        except PlanError as e:
            errors.append(str(e))
            continue
        try:
            action = decide(
                version, published(PRODUCTION, package), published(STAGING, package)
            )
        except PlanError as e:
            errors.append(f"{app} ({package}) {version}: {e}")
            continue
        print(f"::notice::{app} ({package}) {version}: {action}", file=sys.stderr)
        if action != "released":
            matrix.append(
                {"app": app, "package": package, "version": version, "action": action}
            )
    return matrix, errors


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--app")
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()

    apps = component_apps()
    if args.app:
        if args.app not in apps:
            print(f"::error::'{args.app}' is not a component app", file=sys.stderr)
            return 1
        apps = [args.app]

    matrix, errors = plan(apps)
    for e in errors:
        print(f"::error::{e}", file=sys.stderr)
    if not args.check:
        print(json.dumps(matrix))
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
