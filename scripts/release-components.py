#!/usr/bin/env python3
"""Which component apps a push to main releases to the App Registry.

    scripts/release-components.py --base REV [--head REV] [--explain]
    scripts/release-components.py PATH...            (try paths locally)

Prints a JSON array of app directory names, for release.yml's matrix.

A component app is released when what its signed bundle carries can have
changed: its contract (`apps/<a>/logic/**`), its served frontend
(`apps/<a>/app/**`, which also holds the icon), a workspace package that
frontend imports (`packages/<p>/**`, followed transitively through the
package.json files), or what every bundle is built with. That covers an app's
own version bump, and both kinds of bot pin bump:

  * the core pin: the `calimero-sdk` tag in each `apps/<a>/logic/Cargo.toml`
    (per app) and `component-core-tag` / `component-min-runtime-version` in the
    root Cargo.toml (every app, judged by lockfile-fanout.py `manifest`);
  * the node / CLI pin: meroctl's release in scripts/install-meroctl.sh, which
    builds and packs every bundle (every app);
  * the JavaScript SDKs and components: the catalog in pnpm-workspace.yaml and
    the lockfile (lockfile-fanout.py `catalog` and `pnpm`: a moved pin covers
    every app, an added entry or one importer's block only its own app).

Everything else (mobile/, docs/, tests, other workflows) releases nothing.

The VERSION is not decided here. The registry owns it (registry-release.sh
next-version: the highest published X.Y.Z plus a patch), so a pin bump with no
change to any app's own files still gets a new, higher version; and
publish-component.yml skips a bundle equal to the registry's latest
(registry-unchanged.py), so selecting an app whose bytes did not move costs a
build, never a version.

The decision reuses ci-scope.py's reading of the repository (component apps,
the icons a logic manifest points at, the pnpm members and their dependents)
and lockfile-fanout.py's verdicts, so it agrees with what CI tested.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent


def _load_scope():
    spec = importlib.util.spec_from_file_location("ci_scope", ROOT / "scripts" / "ci-scope.py")
    mod = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    sys.modules.setdefault("ci_scope", mod)
    spec.loader.exec_module(mod)
    return mod


cs = _load_scope()
ALL = cs.ALL

# What builds or packs every bundle. A change here reaches every app.
EVERY_BUNDLE = re.compile(
    r"^("
    r"scripts/(component-build|install-meroctl)\.sh"
    r"|rust-toolchain(\.toml)?"
    r"|package\.json"
    r"|tsconfig\.base\.json"
    r")$"
)

APP_RE = re.compile(r"^apps/(?P<app>[^/]+)/(?P<part>logic|app)/")
PKG_RE = re.compile(r"^(?P<member>packages/[^/]+)/")
IMPORTER_APP_RE = re.compile(r"^apps/(?P<app>[^/]+)/app$")

# Tests and docs inside an app or package: never in a bundle.
NOT_SHIPPED = re.compile(
    r"/(tests?|e2e|__tests__)/"
    r"|\.(test|spec)\.[cm]?[jt]sx?$"
    r"|/playwright\.config\.[jt]s$"
    r"|\.md$"
)


def decide(paths: list[str], repo, verdicts: dict[str, list[str]] | None = None) -> tuple[list[str], list[str]]:
    """(apps, why). `verdicts` as in ci-scope.py; a shared file with none is `all`."""
    verdicts = verdicts or {}
    apps: set[str] = set()
    why: list[str] = []
    members: list[str] = []

    def everyone(reason: str):
        why.append(f"{reason} -> every component app")
        return sorted(repo.apps), why

    for p in (p.strip() for p in paths):
        if not p:
            continue
        if EVERY_BUNDLE.match(p):
            return everyone(p)
        if p == "Cargo.toml":
            if ALL in verdicts.get("manifest", [ALL]):
                return everyone("Cargo.toml (the core pin or the workspace moved)")
            why.append("Cargo.toml (only [workspace].exclude) -> nothing")
            continue
        if p == "pnpm-workspace.yaml":
            if ALL in verdicts.get("catalog", [ALL]):
                return everyone("pnpm-workspace.yaml (a catalog pin moved)")
            why.append("pnpm-workspace.yaml (only new catalog entries) -> nothing")
            continue
        if p == "pnpm-lock.yaml":
            v = verdicts.get("pnpm", [ALL])
            if ALL in v:
                return everyone("pnpm-lock.yaml (a shared resolution moved)")
            why.append(f"pnpm-lock.yaml -> importers {v or '[]'}")
            members += [i.rstrip("/") for i in v]
            continue
        if NOT_SHIPPED.search(p):
            continue
        m = APP_RE.match(p)
        if m:
            if m["app"] in repo.apps:
                apps.add(m["app"])
                why.append(f"{p} -> {m['app']}")
            continue
        m = PKG_RE.match(p)
        if m:
            members.append(m["member"])
            continue

    for member in sorted(set(members)):
        m = IMPORTER_APP_RE.match(member)
        if m:
            if m[1] in repo.apps:
                apps.add(m[1])
                why.append(f"{member} (its pnpm resolution moved) -> {m[1]}")
            continue
        if not PKG_RE.match(member + "/"):
            continue
        hit = []
        for d in sorted(cs.dependents(repo.members, {member})):
            dm = IMPORTER_APP_RE.match(d)
            if dm and dm[1] in repo.apps:
                apps.add(dm[1])
                hit.append(dm[1])
        why.append(f"{member} -> {', '.join(hit) if hit else 'no component app'}")

    return sorted(apps), why


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("paths", nargs="*")
    ap.add_argument("--base", help="the push's `before`; empty or all zeros releases every app")
    ap.add_argument("--head", default="HEAD")
    ap.add_argument("--explain", action="store_true", help="print why, per path, to stderr")
    args = ap.parse_args(argv)

    repo = cs.Repo(ROOT)
    if args.base is not None:
        # A new branch, a force-push past history, or a diff git cannot make:
        # nothing proves the change is confined, so release everything (the
        # registry check skips whatever did not change).
        paths = None if set(args.base) <= {"0"} else cs.changed_files(args.base, args.head)
        if paths is None:
            apps, why = sorted(repo.apps), [f"no usable base ({args.base!r}) -> every component app"]
        else:
            apps, why = decide(paths, repo, cs.git_verdicts(paths, args.base, args.head))
    else:
        apps, why = decide(args.paths or sys.stdin.read().split(), repo)

    if args.explain:
        for line in why:
            print(f"  {line}", file=sys.stderr)
    print(json.dumps(apps, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
