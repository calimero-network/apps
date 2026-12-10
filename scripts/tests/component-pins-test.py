#!/usr/bin/env python3
"""check-component-pins.py catches every way a component crate drifts off the core tag."""

import pathlib
import subprocess
import sys
import tempfile

CHECK = pathlib.Path(__file__).resolve().parents[1] / "check-component-pins.py"

ROOT_TOML = """
[workspace]
members = ["apps/*/logic"]
exclude = [{exclude}]
[workspace.metadata.mero-apps]
component-core-tag = "1.0.0-rc.9"
component-min-runtime-version = "1.0.0-rc.9"
{ahead}
"""

APP = """
[package]
name = "kv-store"
version = "0.1.0"
[dependencies]
{sdk} = {{ git = "https://github.com/calimero-network/core", {pin} }}
[target.'cfg(not(target_arch = "wasm32"))'.dev-dependencies]
calimero-app-build = {{ git = "https://github.com/calimero-network/core", {pin} }}
serde_json = "1"
[package.metadata.calimero]
package = "com.calimero.kv-store"
min-runtime-version = "{runtime}"
{workspace}
"""

V1 = """
[package]
name = "chat"
[dependencies]
calimero-sdk = { workspace = true }
"""


def run(extra="", sdk="calimero-sdk", pin='tag = "1.0.0-rc.9"', runtime="1.0.0-rc.9", workspace="[workspace]", exclude='"apps/kv-store/logic"', ahead=""):
    with tempfile.TemporaryDirectory() as d:
        root = pathlib.Path(d)
        (root / "Cargo.toml").write_text(ROOT_TOML.format(exclude=exclude, ahead=ahead))
        for app, body in (("kv-store", APP.format(sdk=sdk, pin=pin, runtime=runtime, workspace=workspace) + extra), ("chat", V1)):
            (root / "apps" / app / "logic").mkdir(parents=True)
            (root / "apps" / app / "logic" / "Cargo.toml").write_text(body)
        r = subprocess.run([sys.executable, str(CHECK), str(root)], capture_output=True, text=True)
        return r.returncode, r.stdout


code, out = run()
assert code == 0, out
assert "kv-store" in out and "chat" not in out, out

code, out = run(pin='tag = "1.0.0-rc.8"')
assert code == 1 and "pins 1.0.0-rc.8" in out, out

code, out = run(pin='branch = "master"')
assert code == 1 and "pins master" in out, out

code, out = run(runtime="1.0.0-rc.8")
assert code == 1 and "min-runtime-version" in out, out

code, out = run(workspace="")
assert code == 1 and "own workspace root" in out, out

code, out = run(exclude="")
assert code == 1 and "does not exclude apps/kv-store/logic" in out, out

code, out = run(sdk="calimero-app-sdk")
assert code == 1 and "calimero-app-sdk is the old name" in out, out

# A path dependency on a packages/ crate is fine; one into a core checkout is not.
code, out = run(extra='[dependencies.calimero-share-token]\npath = "../../../packages/share-token"\n')
assert code == 0, out
code, out = run(extra='[dependencies.calimero-share-token]\npath = "../../../../core/crates/sdk"\n')
assert code == 1 and "is a path dependency" in out, out

# An app ahead of the rest pins its own release, and names it as its runtime.
AHEAD = '[workspace.metadata.mero-apps.component-core-ahead]\nkv-store = "1.0.0-rc.10"'
code, out = run(pin='tag = "1.0.0-rc.10"', runtime="1.0.0-rc.10", ahead=AHEAD)
assert code == 0 and "ahead: kv-store on 1.0.0-rc.10" in out, out

code, out = run(ahead=AHEAD)
assert code == 1 and 'expected tag = "1.0.0-rc.10"' in out, out

code, out = run(pin='tag = "1.0.0-rc.10"', ahead=AHEAD)
assert code == 1 and "min-runtime-version" in out, out

code, out = run(ahead='[workspace.metadata.mero-apps.component-core-ahead]\nnope = "1.0.0-rc.10"')
assert code == 1 and "names nope, which is not a component app" in out, out

print("ok")
