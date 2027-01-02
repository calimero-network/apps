#!/usr/bin/env python3
"""Which (app, target) pairs a release run builds.

  release-select.py --base SHA --head SHA [--root DIR]   what changed in base..head
  release-select.py --app DIR [--root DIR]               that app, both targets
  release-select.py --all [--root DIR]                   every app, both targets

Prints a sorted JSON list of {"app": ..., "target": ...}, no duplicates; release.yml
uses it as the publish matrix's `include`. An empty list publishes nothing.

THE BASE IS THE LAST SUCCESSFUL RELEASE, not the push's `before`. release.yml
finds it (the newest successful Release run on main) and passes its head_sha.
So the apps of a failed run, or of a run the concurrency group cancelled while
it waited, are still in base..head on the next run and are built again. With no
such run, or one whose commit is not in the checkout, release.yml passes --all.
A base that is not an ancestor of head (a re-run of an older run, rewritten
history) selects every app too: release.yml checks it, and so does this script.

EACH TARGET BUILDS ITS OWN TREE (scripts/apply-pins.py): production builds the
committed pins and lockfiles, staging overwrites every pin value and lockfile
with pins/staging/'s. So the rules are per target:

  * a file under apps/<app>/ selects (app, both), but a change that is ONLY pin
    values in apps/<app>/logic/Cargo.toml, or only its logic/Cargo.lock, is
    production's (staging replaces both);
  * SHARED (below) selects every app for both targets;
  * packages/<p>/ selects the apps whose frontend depends on <p>, transitively
    (ci-scope.py's reading of the package.json files), for both;
  * committed pins moved (pins.py keys, compared with every other byte of the
    file set aside) select production only, mapped by key (pin_key_apps);
    the rest of such a file is judged like any other file;
  * committed lockfiles select production only: pnpm-lock.yaml through
    lockfile-fanout.py, apps/<app>/logic/Cargo.lock for its app;
  * pins/staging/ selects staging only: pins.toml by the keys that moved, its
    pnpm-lock.yaml through lockfile-fanout.py, its apps/<app>/logic/Cargo.lock
    for its app;
  * the root Cargo.lock (either copy) reaches no component app: it belongs to a
    virtual manifest that excludes every one of them;
  * the root Cargo.toml outside its pins goes through lockfile-fanout.py's
    `manifest --for components` rule: excluding a crate reaches nobody,
    anything else reaches every app.

A NON-COMPONENT APP IS REFUSED (exit 1, one ::error:: per app on stderr) when the
selection reaches it: a v1 app has no staging path or e2e, so it is never
published from here.

The tree at --root is read as --head's (component apps, package.json files):
release.yml checks out the commit it releases.

Run the tests: python3 scripts/tests/release-select-test.py
"""

from __future__ import annotations

import argparse
import fnmatch
import importlib.util
import json
import re
import subprocess
import sys
import tempfile
import tomllib
from pathlib import Path

HERE = Path(__file__).resolve().parent


def _load(name: str, file: str):
    spec = importlib.util.spec_from_file_location(name, HERE / file)
    mod = importlib.util.module_from_spec(spec)
    sys.modules.setdefault(name, mod)
    spec.loader.exec_module(mod)
    return sys.modules[name]


fanout = _load("lockfile_fanout", "lockfile-fanout.py")
pins = _load("pins", "pins.py")
scope = _load("ci_scope", "ci-scope.py")

TARGETS = ("production", "staging")

# What every component app is built, checked or published with: a change here
# reaches every app, for both targets. pnpm-workspace.yaml,
# scripts/install-meroctl.sh and .github/actions/install-cargo-mero hold pins
# too; a change to ONLY their pin values is judged as a pin move instead.
#
# Outside apps/ and packages/, the build reads: the root package.json (pnpm
# overrides), pnpm-workspace.yaml, tsconfig.base.json (every app tsconfig
# `extends` it; Vite honours its jsx/target flags, `tsc -b` its strict flags),
# pnpm's and node's own config (.npmrc, .nvmrc, absent today), the Rust
# toolchain file (absent today), composite actions, and the release scripts and
# workflows themselves.
SHARED = re.compile(
    r"^("
    r"pnpm-workspace\.yaml|package\.json|tsconfig\.base\.json|\.npmrc|\.nvmrc"
    r"|rust-toolchain(\.toml)?"
    r"|packages/connect/|\.github/actions/"
    r"|scripts/(component-build\.sh|install-meroctl\.sh|component-apps\.sh|app_dirs\.py"
    r"|apply-pins\.py|pins\.py|pin-state\.py|check-component-pins\.py"
    r"|check-bundle\.sh|core-tag\.py|frontend-dir\.py|release-target\.py"
    r"|release-select\.py|lockfile-fanout\.py|ci-scope\.py"
    r"|registry-release\.sh|registry-unchanged\.py|publish-bundle\.sh"
    r"|release-stale-gate\.sh)$"
    r"|\.github/workflows/(release|publish-component)\.yml$"
    r")"
)

APP_RE = scope.APP_RE
PIN_FILES = ("Cargo.toml", pins.MEROCTL, pins.ACTION, pins.WORKSPACE)
STAGING = "pins/staging/"
PNPM_LOCK = "pnpm-lock.yaml"
ROOT_LOCK = "Cargo.lock"
PIN_MASK = "pin-value-masked"


class Refused(Exception):
    pass


# ── git ─────────────────────────────────────────────────────────────────────


def git(root: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True)


def show(root: Path, rev: str, path: str) -> str | None:
    r = git(root, "show", f"{rev}:{path}")
    return r.stdout if r.returncode == 0 else None


def changed_files(root: Path, base: str, head: str) -> list[str]:
    r = git(root, "diff", "--name-only", "--no-renames", base, head)
    if r.returncode != 0:
        raise SystemExit(f"::error::git diff {base} {head} failed: {r.stderr.strip()}")
    return [p for p in r.stdout.splitlines() if p]


# ── the repository ──────────────────────────────────────────────────────────


class Repo:
    def __init__(self, root: Path):
        self.root = root
        self.components = set(scope.component_apps(root))
        with_logic = {p.parent.parent.name for p in scope.find(root, "logic/Cargo.toml")}
        # Every app with a contract; the ones that are not component apps are v1.
        self.every = with_logic | self.components
        self.v1 = self.every - self.components
        self.members = scope.workspace_members(root)

    def path_apps(self, path: str) -> set[str]:
        """The apps a changed file reaches through the generic rules (both targets)."""
        if SHARED.match(path):
            return set(self.every)
        m = APP_RE.match(path)
        if m:
            return {m["app"]} & self.every
        m = scope.PKG_RE.match(path)
        if m:
            reached = scope.dependents(self.members, {f"packages/{m['pkg']}"})
            return {am["app"] for d in reached if (am := APP_RE.match(d))} & self.every
        return set()

    def pnpm_apps(self, base: str | None, head: str | None) -> set[str]:
        """The apps whose resolution moved between two pnpm lockfiles."""
        if base is None or head is None:
            return set(self.every)
        moved = fanout.pnpm_fanout(base, head)
        if fanout.ALL in moved:
            return set(self.every)
        out: set[str] = set()
        for importer in moved:
            out |= self.path_apps(importer.rstrip("/") + "/package.json")
        return out

    def pin_key_apps(self, key: str) -> set[str] | None:
        """The apps a moved pin reaches; None for a catalog pin (see its lockfile)."""
        file, _, name = key.partition(":")
        m = APP_RE.match(file)
        if m and m["rest"] == "logic/Cargo.toml":
            return {m["app"]} & self.every
        if file == "Cargo.toml" and name.startswith("mero-apps.component-core-ahead."):
            return {name.rsplit(".", 1)[1]} & self.every
        if file == pins.WORKSPACE:
            return None
        return set(self.every)


def is_pin_file(path: str) -> bool:
    return path in PIN_FILES or any(fnmatch.fnmatch(path, p) for p in pins.APP_MANIFESTS)


def pin_view(root: Path, rev: str, paths: list[str]) -> tuple[dict[str, str], dict[str, str | None]]:
    """At `rev`: the pin values of `paths`, and each file's text with its pin values masked."""
    with tempfile.TemporaryDirectory() as t:
        tmp = Path(t)
        present: list[str] = []
        for path in set(paths) | {"Cargo.toml"}:
            text = show(root, rev, path)
            if text is None and path != "Cargo.toml":
                continue
            (tmp / path).parent.mkdir(parents=True, exist_ok=True)
            (tmp / path).write_text(text or "")
            if text is not None:
                present.append(path)
        values = {k: v for k, v in pins.read(tmp).items() if k.partition(":")[0] in paths}
        pins.write(tmp, {k: PIN_MASK for k in pins.read(tmp)})
        masked = {p: ((tmp / p).read_text() if p in present else None) for p in paths}
    return values, masked


def moved_keys(before: dict[str, str], after: dict[str, str]) -> set[str]:
    return {k for k in set(before) | set(after) if before.get(k) != after.get(k)}


def staging_pin_keys(root: Path, base: str, head: str) -> set[str] | None:
    """Keys that moved in pins/staging/pins.toml; None when either side does not parse."""
    sides = []
    for rev in (base, head):
        text = show(root, rev, STAGING + "pins.toml")
        try:
            sides.append(tomllib.loads(text) if text is not None else {})
        except tomllib.TOMLDecodeError:
            return None
    return moved_keys(*sides)


# ── selection ───────────────────────────────────────────────────────────────


def staging_pin_apps(repo: Repo, base: str, head: str, changed: list[str] | None = None) -> set[str]:
    """The apps whose STAGING build base..head reaches through pins/staging/ alone:
    pins.toml by the keys that moved, its pnpm-lock.yaml by importer, its
    apps/<a>/logic/Cargo.lock by app. pins/staging/Cargo.lock reaches no app.
    components.yml uses this to add legs for a PR that changes only the set."""
    root = repo.root
    changed = changed_files(root, base, head) if changed is None else changed
    apps: set[str] = set()
    for path in changed:
        if not path.startswith(STAGING):
            continue
        rel = path[len(STAGING):]
        if rel == "pins.toml":
            keys = staging_pin_keys(root, base, head)
            if keys is None:
                apps |= repo.every
                continue
            pnpm_changed = STAGING + PNPM_LOCK in changed
            for key in keys:
                reach = repo.pin_key_apps(key)
                if reach is None:
                    reach = set() if pnpm_changed else set(repo.every)
                apps |= reach
        elif rel == PNPM_LOCK:
            apps |= repo.pnpm_apps(show(root, base, path), show(root, head, path))
        elif (m := APP_RE.match(rel)) and m["rest"] == "logic/Cargo.lock":
            apps |= {m["app"]} & repo.every
    return apps


def select_diff(repo: Repo, base: str, head: str) -> set[tuple[str, str]]:
    root = repo.root
    changed = changed_files(root, base, head)
    picked: set[tuple[str, str]] = set()

    def add(apps: set[str], targets=TARGETS) -> None:
        picked.update((a, t) for a in apps for t in targets)

    pin_paths = [p for p in changed if is_pin_file(p)]
    if pin_paths:
        b_vals, b_masked = pin_view(root, base, pin_paths)
        h_vals, h_masked = pin_view(root, head, pin_paths)
        for path in pin_paths:
            if b_masked[path] == h_masked[path]:
                continue  # only pin values moved: judged below, by key
            if path == "Cargo.toml" and b_masked[path] is not None and h_masked[path] is not None:
                if fanout.manifest_fanout(b_masked[path], h_masked[path], "components"):
                    add(repo.every)
            else:
                add(repo.path_apps(path))
        pnpm_changed = PNPM_LOCK in changed
        for key in moved_keys(b_vals, h_vals):
            apps = repo.pin_key_apps(key)
            if apps is None:
                # A catalog pin: its reach is what the lockfile records. A
                # catalog move the lockfile does not show cannot be confined.
                apps = set() if pnpm_changed else set(repo.every)
            add(apps, ["production"])

    picked.update((a, "staging") for a in staging_pin_apps(repo, base, head, changed))

    for path in changed:
        if is_pin_file(path) or path.startswith(STAGING):
            continue
        if path == ROOT_LOCK:
            continue
        if path == PNPM_LOCK:
            add(repo.pnpm_apps(show(root, base, path), show(root, head, path)), ["production"])
            continue
        if (m := APP_RE.match(path)) and m["rest"] == "logic/Cargo.lock":
            add({m["app"]} & repo.every, ["production"])
            continue
        add(repo.path_apps(path))
    return picked


def refuse_v1(repo: Repo, apps: set[str]) -> None:
    bad = sorted(apps & repo.v1)
    if bad:
        for app in bad:
            print(
                f"::error::{app} is selected for release but is not a component app "
                "(scripts/component-apps.sh): a v1 app has no staging path or e2e, so it is "
                "never published from here. Port it to the component SDK first.",
                file=sys.stderr,
            )
        raise Refused()


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--base", help="head_sha of the last successful release run")
    mode.add_argument("--app", help="one app, by its folder name (a dispatch)")
    mode.add_argument("--all", action="store_true", help="every app (a dispatch, or no usable base)")
    ap.add_argument("--head", default="HEAD")
    ap.add_argument("--staging-pins", action="store_true", help="with --base: only the apps pins/staging/ changes reach, as a JSON list (components.yml)")
    ap.add_argument("--root", type=Path, default=Path.cwd())
    args = ap.parse_args(argv)

    repo = Repo(args.root.resolve())
    if args.staging_pins:
        if not args.base:
            print("::error::--staging-pins needs --base", file=sys.stderr)
            return 1
        print(json.dumps(sorted(staging_pin_apps(repo, args.base, args.head)), separators=(",", ":")))
        return 0
    try:
        if args.app is not None:
            if args.app not in repo.components:
                if args.app not in repo.v1:
                    print(f"::error::{args.app} is not an app (scripts/app_dirs.py) with a logic/Cargo.toml", file=sys.stderr)
                    return 1
                refuse_v1(repo, {args.app})
            picked = {(args.app, t) for t in TARGETS}
        elif args.all:
            refuse_v1(repo, repo.every)
            picked = {(a, t) for a in repo.every for t in TARGETS}
            if not picked:
                print("::error::no component app to release", file=sys.stderr)
                return 1
        else:
            if git(repo.root, "cat-file", "-e", f"{args.base}^{{commit}}").returncode != 0:
                print(f"::error::base {args.base} is not a commit in {repo.root}", file=sys.stderr)
                return 1
            if git(repo.root, "merge-base", "--is-ancestor", args.base, args.head).returncode != 0:
                # A base that is not behind head (a re-run of an older run, or
                # a base from another line of history) cannot bound the change.
                print(f"::notice::base {args.base} is not an ancestor of {args.head}: selecting every app", file=sys.stderr)
                refuse_v1(repo, repo.every)
                picked = {(a, t) for a in repo.every for t in TARGETS}
            else:
                picked = select_diff(repo, args.base, args.head)
            refuse_v1(repo, {a for a, _ in picked})
    except Refused:
        return 1

    out = [{"app": a, "target": t} for a, t in sorted(picked)]
    print(json.dumps(out, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
