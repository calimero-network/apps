#!/usr/bin/env python3
"""release-select picks (app, target) from what changed since the last good release, per target."""

import json
import pathlib
import subprocess
import sys
import tempfile

SCRIPTS = pathlib.Path(__file__).resolve().parents[1]
SCRIPT = SCRIPTS / "release-select.py"
CORE = "https://github.com/calimero-network/core"
APPS = ("a", "b", "c")
BOTH = ("production", "staging")

ROOT_TOML = """[workspace]
members = []
exclude = []
[workspace.dependencies]
calimero-sdk = {{ git = "{core}.git", tag = "{v}" }}
[workspace.metadata.mero-apps]
min-runtime-version = "{v}"
component-core-tag = "{v}"
"""
APP_TOML = """[package]
name = "{app}"
version = "0.1.0"
[dependencies]
calimero-sdk = {{ git = "{core}", tag = "{v}" }}
serde = "1"
"""
MEROCTL = '#!/usr/bin/env bash\nTAG="${{MEROCTL_TAG:-{v}}}"\necho {extra}\n'
WORKSPACE = 'packages:\n  - apps/*/app\n  - packages/*\ncatalog:\n  "@calimero-network/mero-js": {js}\n'


def lock(js_a="1.0.0", js_b="1.0.0"):
    """A pnpm lockfile: a and b use mero-js, c does not."""
    versions = sorted({js_a, js_b})
    pkgs = "".join(f"  '@calimero-network/mero-js@{v}':\n    resolution: {{integrity: sha-{v}}}\n\n" for v in versions)
    pkgs += "  lodash@4.0.0:\n    resolution: {integrity: sha-lodash}\n\n"
    snaps = "".join(f"  '@calimero-network/mero-js@{v}': {{}}\n\n" for v in versions) + "  lodash@4.0.0: {}\n"
    return (
        "lockfileVersion: '9.0'\n\n"
        "importers:\n\n"
        "  .: {}\n\n"
        f"  apps/a/app:\n    dependencies:\n      '@calimero-network/mero-js':\n        specifier: ^1\n        version: {js_a}\n      glass:\n        specifier: workspace:*\n        version: link:../../../packages/glass\n\n"
        f"  apps/b/app:\n    dependencies:\n      '@calimero-network/mero-js':\n        specifier: ^1\n        version: {js_b}\n\n"
        "  apps/c/app:\n    dependencies:\n      lodash:\n        specifier: ^4\n        version: 4.0.0\n\n"
        "  packages/glass: {}\n\n"
        f"packages:\n\n{pkgs}"
        f"snapshots:\n\n{snaps}"
    )


def staging_pins(v="rc.43", js="1.0.0", over=None):
    keys = {
        "Cargo.toml:workspace.dependencies.calimero-sdk": v,
        "Cargo.toml:mero-apps.min-runtime-version": v,
        "Cargo.toml:mero-apps.component-core-tag": v,
        "scripts/install-meroctl.sh:TAG": v,
        "pnpm-workspace.yaml:catalog.@calimero-network/mero-js": js,
    }
    for app in APPS:
        keys[f"apps/{app}/logic/Cargo.toml:dependencies.calimero-sdk"] = v
    keys.update(over or {})
    return "".join(f'"{k}" = "{val}"\n' for k, val in keys.items())


def sh(*cmd, cwd):
    return subprocess.run(cmd, cwd=cwd, capture_output=True, text=True)


def write(root, files):
    for path, text in files.items():
        p = root / path
        if text is None:
            p.unlink()
            continue
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text)


def commit(root, files, msg="x"):
    write(root, files)
    assert sh("git", "add", "-A", cwd=root).returncode == 0
    r = sh("git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", msg, "--allow-empty", cwd=root)
    assert r.returncode == 0, r
    return sh("git", "rev-parse", "HEAD", cwd=root).stdout.strip()


def make(tmp, v1=()):
    root = tmp / "repo"
    root.mkdir(parents=True)
    assert sh("git", "init", "-q", cwd=root).returncode == 0
    files = {
        "Cargo.toml": ROOT_TOML.format(core=CORE, v="rc.44"),
        "Cargo.lock": "root\n",
        "package.json": '{"name": "root"}\n',
        "tsconfig.base.json": '{"compilerOptions": {"strict": true}}\n',
        ".github/actions/install-cargo-mero/action.yml": 'inputs:\n  version:\n    default: "rc.44"\n',
        "pnpm-workspace.yaml": WORKSPACE.format(js="1.0.0"),
        "pnpm-lock.yaml": lock(),
        "scripts/install-meroctl.sh": MEROCTL.format(v="rc.44", extra="hi"),
        "scripts/apply-pins.py": "# apply\n",
        ".github/workflows/publish-component.yml": "name: p\n",
        ".github/workflows/ci.yml": "name: ci\n",
        "docs/README.md": "docs\n",
        "packages/connect/package.json": '{"name": "@calimero-network/connect"}\n',
        "packages/connect/index.ts": "export {}\n",
        "packages/glass/package.json": '{"name": "glass"}\n',
        "packages/glass/index.ts": "export {}\n",
        "pins/staging/pins.toml": staging_pins(),
        "pins/staging/pnpm-lock.yaml": lock(),
        "pins/staging/Cargo.lock": "root-stg\n",
    }
    for app in APPS:
        dep = '"glass": "workspace:*"' if app == "a" else ""
        files[f"apps/{app}/logic/Cargo.toml"] = APP_TOML.format(app=app, core=CORE, v="rc.44")
        files[f"apps/{app}/logic/Cargo.lock"] = f"{app}-prod\n"
        files[f"apps/{app}/app/package.json"] = f'{{"name": "{app}-app", "dependencies": {{{dep}}}}}\n'
        files[f"apps/{app}/app/main.ts"] = "export {}\n"
        files[f"pins/staging/apps/{app}/logic/Cargo.lock"] = f"{app}-stg\n"
    for app in v1:
        # A v1 app: calimero-sdk inherited from the root workspace, not git.
        files[f"apps/{app}/logic/Cargo.toml"] = f'[package]\nname = "{app}"\n[dependencies]\ncalimero-sdk = {{ workspace = true }}\n'
        files[f"apps/{app}/app/main.ts"] = "export {}\n"
    base = commit(root, files, "base")
    return root, base


def select(root, *args):
    return subprocess.run([sys.executable, str(SCRIPT), "--root", str(root), *args], capture_output=True, text=True)


def picks(root, base, head="HEAD"):
    r = select(root, "--base", base, "--head", head)
    assert r.returncode == 0, r
    out = json.loads(r.stdout)
    assert out == sorted(out, key=lambda d: (d["app"], d["target"])), out
    assert len(out) == len({(d["app"], d["target"]) for d in out}), out
    assert all(set(d) == {"app", "target"} for d in out), out
    return {(d["app"], d["target"]) for d in out}


def every(apps=APPS, targets=BOTH):
    return {(a, t) for a in apps for t in targets}


with tempfile.TemporaryDirectory() as t:
    tmp = pathlib.Path(t)
    n = iter(range(1000))

    def fresh(v1=()):
        return make(tmp / str(next(n)), v1)

    # an app-only change selects that app for both targets
    root, base = fresh()
    commit(root, {"apps/a/app/main.ts": "export const x = 1\n"})
    assert picks(root, base) == every(["a"]), picks(root, base)

    # a packages/connect change selects every app for both
    root, base = fresh()
    commit(root, {"packages/connect/index.ts": "export const y = 2\n"})
    assert picks(root, base) == every()

    # a pins/staging/ bump moving only mero-js selects the apps using mero-js, staging only
    root, base = fresh()
    commit(root, {
        "pins/staging/pins.toml": staging_pins(js="1.1.0"),
        "pins/staging/pnpm-lock.yaml": lock("1.1.0", "1.1.0"),
    })
    assert picks(root, base) == {("a", "staging"), ("b", "staging")}, picks(root, base)

    # a committed production pin bump (an app's core tag + its lockfile) selects production only
    root, base = fresh()
    commit(root, {
        "apps/b/logic/Cargo.toml": APP_TOML.format(app="b", core=CORE, v="rc.45"),
        "apps/b/logic/Cargo.lock": "b-prod-2\n",
    })
    assert picks(root, base) == {("b", "production")}, picks(root, base)

    # a docs-only change selects nothing
    root, base = fresh()
    commit(root, {"docs/README.md": "more docs\n"})
    assert picks(root, base) == set()

    # base = the last SUCCESSFUL release; a failed run in between changed app a;
    # a new unrelated change on top: a is still selected
    root, base = fresh()
    commit(root, {"apps/a/logic/src.rs": "fn main() {}\n"}, "failed release")
    head = commit(root, {"docs/README.md": "unrelated\n"}, "next merge")
    assert picks(root, base, head) == every(["a"])

    # ── the rest of the rules ──

    # release machinery is a shared input
    for path in ("scripts/apply-pins.py", ".github/workflows/publish-component.yml"):
        root, base = fresh()
        commit(root, {path: "# changed\n"})
        assert picks(root, base) == every(), path
    # an unrelated workflow is not
    root, base = fresh()
    commit(root, {".github/workflows/ci.yml": "name: ci2\n"})
    assert picks(root, base) == set()

    # a committed mero-js bump in the lockfile: its users, production only
    root, base = fresh()
    commit(root, {"pnpm-workspace.yaml": WORKSPACE.format(js="1.1.0"), "pnpm-lock.yaml": lock("1.1.0", "1.1.0")})
    assert picks(root, base) == {("a", "production"), ("b", "production")}, picks(root, base)
    # ... and a catalog pin moved with no lockfile change cannot be confined: every app
    root, base = fresh()
    commit(root, {"pnpm-workspace.yaml": WORKSPACE.format(js="1.1.0")})
    assert picks(root, base) == every(targets=["production"]), picks(root, base)
    # ... a non-pin edit to pnpm-workspace.yaml is a shared input
    root, base = fresh()
    commit(root, {"pnpm-workspace.yaml": WORKSPACE.format(js="1.0.0") + "onlyBuiltDependencies: [esbuild]\n"})
    assert picks(root, base) == every()

    # a staging-only per-app lockfile
    root, base = fresh()
    commit(root, {"pins/staging/apps/c/logic/Cargo.lock": "c-stg-2\n"})
    assert picks(root, base) == {("c", "staging")}

    # a staging workspace-wide pin (component-core-tag) reaches every app, staging only
    root, base = fresh()
    commit(root, {"pins/staging/pins.toml": staging_pins(over={"Cargo.toml:mero-apps.component-core-tag": "rc.42"})})
    assert picks(root, base) == every(targets=["staging"])
    # a staging per-app pin reaches that app
    root, base = fresh()
    commit(root, {"pins/staging/pins.toml": staging_pins(over={"apps/c/logic/Cargo.toml:dependencies.calimero-sdk": "rc.42"})})
    assert picks(root, base) == {("c", "staging")}

    # meroctl's pin alone: every app, production only; anything else in that script: both
    root, base = fresh()
    commit(root, {"scripts/install-meroctl.sh": MEROCTL.format(v="rc.45", extra="hi")})
    assert picks(root, base) == every(targets=["production"])
    root, base = fresh()
    commit(root, {"scripts/install-meroctl.sh": MEROCTL.format(v="rc.44", extra="bye")})
    assert picks(root, base) == every()

    # an app manifest's non-pin edit is an app change: both targets
    root, base = fresh()
    commit(root, {"apps/c/logic/Cargo.toml": APP_TOML.format(app="c", core=CORE, v="rc.44").replace('serde = "1"', 'serde = "1.0.1"')})
    assert picks(root, base) == every(["c"])

    # the root Cargo.toml: excluding a crate reaches nobody; another edit reaches every app
    root, base = fresh()
    commit(root, {"Cargo.toml": ROOT_TOML.format(core=CORE, v="rc.44").replace("exclude = []", 'exclude = ["apps/a/logic"]')})
    assert picks(root, base) == set(), picks(root, base)
    root, base = fresh()
    commit(root, {"Cargo.toml": ROOT_TOML.format(core=CORE, v="rc.44") + "[profile.release]\nopt-level = 3\n"})
    assert picks(root, base) == every()

    # the root Cargo.lock (a virtual manifest, no members) reaches no component app
    root, base = fresh()
    commit(root, {"Cargo.lock": "root-2\n", "pins/staging/Cargo.lock": "root-stg-2\n"})
    assert picks(root, base) == set()

    # a workspace package reaches the apps that depend on it
    root, base = fresh()
    commit(root, {"packages/glass/index.ts": "export const g = 1\n"})
    assert picks(root, base) == every(["a"])

    # dispatch: one app, or every app
    root, base = fresh()
    r = select(root, "--app", "b")
    assert r.returncode == 0 and {(d["app"], d["target"]) for d in json.loads(r.stdout)} == every(["b"]), r
    r = select(root, "--all")
    assert r.returncode == 0 and {(d["app"], d["target"]) for d in json.loads(r.stdout)} == every(), r
    r = select(root, "--app", "nope")
    assert r.returncode == 1 and "nope" in r.stderr, r

    # a v1 app is refused, never published: touched, fanned out to, or dispatched
    root, base = fresh(v1=("old",))
    commit(root, {"apps/old/app/main.ts": "export const z = 1\n"})
    r = select(root, "--base", base, "--head", "HEAD")
    assert r.returncode == 1 and "old" in r.stderr and "component" in r.stderr, r
    root, base = fresh(v1=("old",))
    commit(root, {"packages/connect/index.ts": "export const y = 2\n"})
    r = select(root, "--base", base, "--head", "HEAD")
    assert r.returncode == 1 and "old" in r.stderr, r
    r = select(root, "--all")
    assert r.returncode == 1 and "old" in r.stderr, r
    r = select(root, "--app", "old")
    assert r.returncode == 1 and "old" in r.stderr, r
    # ... but a change that does not reach it is fine
    root, base = fresh(v1=("old",))
    commit(root, {"apps/a/app/main.ts": "export const x = 1\n"})
    assert picks(root, base) == every(["a"])

    # build inputs outside apps/ and packages/ are shared: tsconfig.base.json, .github/actions
    root, base = fresh()
    commit(root, {"tsconfig.base.json": '{"compilerOptions": {"strict": false}}\n'})
    assert picks(root, base) == every(), picks(root, base)
    root, base = fresh()
    commit(root, {".github/actions/install-cargo-mero/action.yml": 'inputs:\n  version:\n    default: "rc.44"\n    description: x\n'})
    assert picks(root, base) == every(), picks(root, base)
    # ... while its pin alone moving is production's
    root, base = fresh()
    commit(root, {".github/actions/install-cargo-mero/action.yml": 'inputs:\n  version:\n    default: "rc.45"\n'})
    assert picks(root, base) == every(targets=["production"]), picks(root, base)

    # a base that is not an ancestor of head selects every pair: a base newer than
    # head (a stale re-run), or one on an unrelated branch
    root, base = fresh()
    old = commit(root, {"docs/README.md": "one\n"})
    newer = commit(root, {"docs/README.md": "two\n"})
    assert picks(root, newer, old) == every()
    assert sh("git", "checkout", "-q", "--orphan", "other", cwd=root).returncode == 0
    unrelated = commit(root, {"docs/README.md": "three\n"}, "unrelated root")
    assert picks(root, unrelated, newer) == every()

    # an unreadable base fails rather than guess (the workflow checks it and passes --all)
    root, base = fresh()
    r = select(root, "--base", "0" * 40, "--head", "HEAD")
    assert r.returncode != 0, r

    # --staging-pins (components.yml's staging legs): the apps pins/staging/ alone reaches
    def staging_only(root, base):
        r = select(root, "--base", base, "--head", "HEAD", "--staging-pins")
        assert r.returncode == 0, r
        return json.loads(r.stdout)

    root, base = fresh()
    commit(root, {"pins/staging/apps/b/logic/Cargo.lock": "b-stg-2\n"})
    assert staging_only(root, base) == ["b"]
    root, base = fresh()
    commit(root, {"pins/staging/pins.toml": staging_pins(over={"Cargo.toml:mero-apps.component-core-tag": "rc.42"})})
    assert staging_only(root, base) == list(APPS), staging_only(root, base)
    root, base = fresh()
    commit(root, {"pins/staging/Cargo.lock": "root-stg-2\n"})
    assert staging_only(root, base) == []
    # production-only changes reach no staging-pins app
    root, base = fresh()
    commit(root, {"apps/a/logic/Cargo.lock": "a-prod-2\n"})
    assert staging_only(root, base) == []


print("release-select-test: ok")
