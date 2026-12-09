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
"""

APP = """
[package]
name = "kv-store"
[dependencies]
calimero-sdk = { git = "https://github.com/calimero-network/core", tag = "1.0.0-rc.43" }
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
        "Cargo.lock": "# lock 1\n",
        "pnpm-workspace.yaml": PNPM.format(mero_js='"19.14.1"', react='"19.0.0"'),
        "pnpm-lock.yaml": "lock: 1\n",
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

code, out = run({"Cargo.toml": ROOT_TOML.format(tag="1.0.0-rc.44"), "Cargo.lock": "# lock 2\n"})
assert code == 0, out

code, out = run({**APP_CHANGE, "Cargo.toml": ROOT_TOML.format(tag="1.0.0-rc.44")})
assert code == 1 and "component-core-tag" in out and "1.0.0-rc.44" in out, out

code, out = run({**APP_CHANGE, "pnpm-workspace.yaml": PNPM.format(mero_js='"19.15.0"', react='"19.0.0"')})
assert code == 1 and "@calimero-network/mero-js" in out, out

code, out = run({**APP_CHANGE, "pnpm-workspace.yaml": PNPM.format(mero_js='"19.14.1"', react='"19.1.0"')})
assert code == 0, out

# A reformat is not a pin change, even next to app changes.
code, out = run({**APP_CHANGE, "pnpm-workspace.yaml": PNPM.format(mero_js="'19.14.1'", react='"19.0.0"')})
assert code == 0, out

# The meroctl TAG default and an app crate's core tag are pins too.
code, out = run({**APP_CHANGE, "scripts/install-meroctl.sh": 'TAG="${MEROCTL_TAG:-1.0.0-rc.44}"\n'})
assert code == 1 and "install-meroctl.sh" in out, out
code, out = run({**APP_CHANGE, "apps/kv-store/logic/Cargo.toml": APP.replace("rc.43", "rc.44")})
assert code == 1 and "apps/kv-store/logic/Cargo.toml" in out, out
print("ok")
