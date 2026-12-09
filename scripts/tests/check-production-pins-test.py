#!/usr/bin/env python3
"""check-production-pins.py: a PR into production moves pins only as a pure pin bump."""

import pathlib
import subprocess
import sys
import tempfile

CHECK = pathlib.Path(__file__).resolve().parents[1] / "check-production-pins.py"

ROOT_TOML = """
[workspace]
members = ["apps/*/logic"]
[workspace.dependencies]
calimero-sdk = {{ git = "https://github.com/calimero-network/core.git", tag = "1.0.0-rc.43" }}
[workspace.metadata.mero-apps]
min-runtime-version = "1.0.0-rc.43"
component-core-tag = "{tag}"
component-min-runtime-version = "1.0.0-rc.43"
"""

PNPM = """
packages:
  - "apps/*/app"
catalog:
  "@calimero-network/mero-js": {mero_js}
  react: {react}
catalogs:
  component:
    "@calimero-network/mero-js": {comp}
"""

APP = """
[package]
name = "kv-store"
[dependencies]
calimero-sdk = { git = "https://github.com/calimero-network/core", tag = "1.0.0-rc.43" }
"""


LOCK = """lockfileVersion: '9.0'
packages:
  '@calimero-network/mero-design@{design}':
    resolution: {{integrity: sha512-x}}
  lodash@{other}:
    resolution: {{integrity: sha512-y}}
"""

CARGOLOCK = """[[package]]
name = "calimero-sdk"
version = "0.0.0"
source = "git+https://github.com/calimero-network/core.git?tag=1.0.0-rc.43#{rev}"

[[package]]
name = "serde"
version = "1.0.1"
source = "registry+https://github.com/rust-lang/crates.io-index"
"""
ACTION = """inputs:
  version:
    default: "{v}"
"""


def git(cwd, *args):
    subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *args], cwd=cwd, check=True, capture_output=True)


def write(root, rel, text):
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text)


def base_files():
    return {
        "Cargo.toml": ROOT_TOML.format(tag="1.0.0-rc.43"),
        "pnpm-workspace.yaml": PNPM.format(mero_js='"19.14.1"', react='"19.0.0"', comp="1.0.0-rc.43"),
        "pnpm-lock.yaml": LOCK.format(design="1.0.0-rc.43", other="1.0"),
        "Cargo.lock": CARGOLOCK.format(rev="aaaa"),
        ".github/actions/install-cargo-mero/action.yml": ACTION.format(v="1.0.0-rc.43"),
        "scripts/install-meroctl.sh": 'TAG="${MEROCTL_TAG:-1.0.0-rc.43}"\n',
        "apps/kv-store/logic/Cargo.toml": APP,
        "apps/kv-store/app/src/main.ts": "export const a = 1;\n",
    }


def run(changes):
    """Commit the base files, then `changes` (path -> text); run the check on the pair."""
    with tempfile.TemporaryDirectory() as d:
        root = pathlib.Path(d)
        git(root, "init", "-q")
        for rel, text in base_files().items():
            write(root, rel, text)
        git(root, "add", "-A")
        git(root, "commit", "-qm", "base")
        base = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
        for rel, text in changes.items():
            write(root, rel, text)
        git(root, "add", "-A")
        git(root, "commit", "-qm", "head")
        head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
        r = subprocess.run([sys.executable, str(CHECK), "--base", base, "--head", head], cwd=root, capture_output=True, text=True)
        return r.returncode, r.stdout + r.stderr


APP_CHANGE = {"apps/kv-store/app/src/main.ts": "export const a = 2;\n"}

code, out = run(APP_CHANGE)
assert code == 0, out

code, out = run({"Cargo.toml": ROOT_TOML.format(tag="1.0.0-rc.44"), "Cargo.lock": CARGOLOCK.format(rev="bbbb")})
assert code == 0, out

code, out = run({**APP_CHANGE, "Cargo.toml": ROOT_TOML.format(tag="1.0.0-rc.44")})
assert code == 1 and "component-core-tag" in out and "1.0.0-rc.44" in out, out

code, out = run({**APP_CHANGE, "pnpm-workspace.yaml": PNPM.format(mero_js='"19.15.0"', react='"19.0.0"', comp="1.0.0-rc.43")})
assert code == 1 and "@calimero-network/mero-js" in out, out

code, out = run({**APP_CHANGE, "pnpm-workspace.yaml": PNPM.format(mero_js='"19.14.1"', react='"19.1.0"', comp="1.0.0-rc.43")})
assert code == 0, out

# A reformat is not a pin change, even next to app changes.
code, out = run({**APP_CHANGE, "pnpm-workspace.yaml": PNPM.format(mero_js="'19.14.1'", react='"19.0.0"', comp="1.0.0-rc.43")})
assert code == 0, out

# The meroctl TAG default and an app crate's core tag are pins too.
code, out = run({**APP_CHANGE, "scripts/install-meroctl.sh": 'TAG="${MEROCTL_TAG:-1.0.0-rc.44}"\n'})
assert code == 1 and "install-meroctl.sh" in out, out
code, out = run({**APP_CHANGE, "apps/kv-store/logic/Cargo.toml": APP.replace("rc.43", "rc.44")})
assert code == 1 and "apps/kv-store/logic/Cargo.toml" in out, out

# Named catalogs count: an app change plus a catalogs.component mero-js bump fails.
code, out = run({**APP_CHANGE, "pnpm-workspace.yaml": PNPM.format(mero_js='"19.14.1"', react='"19.0.0"', comp="1.0.0-rc.44")})
assert code == 1 and "catalogs.component" in out, out

# The cargo-mero action default is a pin.
code, out = run({**APP_CHANGE, ".github/actions/install-cargo-mero/action.yml": ACTION.format(v="1.0.0-rc.44")})
assert code == 1 and "install-cargo-mero" in out, out

# Resolved versions are pins: a lockfile alone moves mero-design / the core revision.
code, out = run({**APP_CHANGE, "pnpm-lock.yaml": LOCK.format(design="1.0.0-rc.44", other="1.0")})
assert code == 1 and "mero-design" in out, out
code, out = run({"pnpm-lock.yaml": LOCK.format(design="1.0.0-rc.44", other="1.0")})
assert code == 0, out
code, out = run({**APP_CHANGE, "Cargo.lock": CARGOLOCK.format(rev="bbbb")})
assert code == 1 and "calimero-sdk" in out, out
# A lockfile change touching no @calimero-network or core entry is not a pin move.
code, out = run({**APP_CHANGE, "pnpm-lock.yaml": LOCK.format(design="1.0.0-rc.43", other="2.0")})
assert code == 0, out
code, out = run({**APP_CHANGE, "Cargo.lock": CARGOLOCK.format(rev="aaaa").replace("1.0.1", "1.0.2")})
assert code == 0, out

# A new app crate: on production's tag it moves nothing; on another tag it does.
NEW = "apps/new-app/logic/Cargo.toml"
code, out = run({**APP_CHANGE, NEW: APP.replace("kv-store", "new-app")})
assert code == 0, out
code, out = run({**APP_CHANGE, NEW: APP.replace("kv-store", "new-app").replace("rc.43", "rc.44")})
assert code == 1 and "new-app" in out, out
print("ok")
