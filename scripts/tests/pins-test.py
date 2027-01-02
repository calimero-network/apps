#!/usr/bin/env python3
"""pins.py reads every core/SDK pin, rewrites only their values, rejects unknown keys."""

import importlib.util
import pathlib
import sys
import tempfile
import tomllib

SCRIPTS = pathlib.Path(__file__).resolve().parents[1]
REPO = SCRIPTS.parent
_spec = importlib.util.spec_from_file_location("pins", SCRIPTS / "pins.py")
pins = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(pins)

ROOT = '''[workspace]
members = ["apps/*/logic"]
[workspace.dependencies]
calimero-sdk     = { git = "https://github.com/calimero-network/core.git", tag = "1.0.0-rc.43" }  # sdk
calimero-storage = { git = "https://github.com/calimero-network/core.git", tag = "1.0.0-rc.43" }
thiserror = "1.0.56"
other-crate = { version = "1.0.0-rc.43" }  # unrelated, same version text
# bump to 1.0.0-rc.43 by hand
[workspace.metadata.mero-apps]
min-runtime-version = "1.0.0-rc.43"
merod-image = "ghcr.io/calimero-network/merod:1.0.0-rc.43"
component-core-tag = "1.0.0-rc.43"   # keep
component-min-runtime-version = "1.0.0-rc.43"
[workspace.metadata.mero-apps.component-core-ahead]
kv-store = "1.0.0-rc.44"
'''
APP = '''[package]
name = "kv-store"
version = "1.0.0-rc.43"
[dependencies]
calimero-sdk = { git = "https://github.com/calimero-network/core", tag = "1.0.0-rc.43" }
serde_json = "1"
[target.'cfg(not(target_arch = "wasm32"))'.dev-dependencies]
calimero-sdk       = { git = "https://github.com/calimero-network/core", tag = "1.0.0-rc.43", features = ["testing"] }
calimero-app-build = { git = "https://github.com/calimero-network/core", tag = "1.0.0-rc.43" }
[package.metadata.calimero]
package = "com.calimero.kv-store"
min-runtime-version = "1.0.0-rc.43"
'''
SH = '#!/bin/sh\nset -euo pipefail\n\nTAG="${MEROCTL_TAG:-1.0.0-rc.43}"\nROOT="${MEROCTL_ROOT:-$HOME/.local}"\n'
ACTION = '''name: x
inputs:
  version:
    description: tag 1.0.0-rc.43
    required: false
    default: "1.0.0-rc.43"
  other:
    default: "keep"
'''
PNPM = '''packages:
  - "apps/*/app"
catalog:
  # note
  "@calimero-network/mero-js": 26.11.0 # fleet-bump: hold
  "@calimero-network/mero-react": ^10.3.0
  react: ^18.0.0
catalogs:
  component:
    "@calimero-network/mero-js": 1.0.0-rc.43
    "@calimero-network/mero-react": 1.0.0-rc.43
    react: ^17.0.0
  other:
    "@calimero-network/mero-js": 2.0.0
'''
FILES = {
    "Cargo.toml": ROOT,
    "apps/kv-store/logic/Cargo.toml": APP,
    "scripts/install-meroctl.sh": SH,
    ".github/actions/install-cargo-mero/action.yml": ACTION,
    "pnpm-workspace.yaml": PNPM,
}
EXPECT = {
    "Cargo.toml:workspace.dependencies.calimero-sdk": "1.0.0-rc.43",
    "Cargo.toml:workspace.dependencies.calimero-storage": "1.0.0-rc.43",
    "Cargo.toml:mero-apps.min-runtime-version": "1.0.0-rc.43",
    "Cargo.toml:mero-apps.merod-image": "ghcr.io/calimero-network/merod:1.0.0-rc.43",
    "Cargo.toml:mero-apps.component-core-tag": "1.0.0-rc.43",
    "Cargo.toml:mero-apps.component-min-runtime-version": "1.0.0-rc.43",
    "Cargo.toml:mero-apps.component-core-ahead.kv-store": "1.0.0-rc.44",
    "apps/kv-store/logic/Cargo.toml:dependencies.calimero-sdk": "1.0.0-rc.43",
    "apps/kv-store/logic/Cargo.toml:target.'cfg(not(target_arch = \"wasm32\"))'.dev-dependencies.calimero-sdk": "1.0.0-rc.43",
    "apps/kv-store/logic/Cargo.toml:target.'cfg(not(target_arch = \"wasm32\"))'.dev-dependencies.calimero-app-build": "1.0.0-rc.43",
    "apps/kv-store/logic/Cargo.toml:package.metadata.calimero.min-runtime-version": "1.0.0-rc.43",
    "scripts/install-meroctl.sh:TAG": "1.0.0-rc.43",
    ".github/actions/install-cargo-mero/action.yml:version.default": "1.0.0-rc.43",
    "pnpm-workspace.yaml:catalog.@calimero-network/mero-js": "26.11.0",
    "pnpm-workspace.yaml:catalog.@calimero-network/mero-react": "^10.3.0",
    "pnpm-workspace.yaml:catalogs.component.@calimero-network/mero-js": "1.0.0-rc.43",
    "pnpm-workspace.yaml:catalogs.component.@calimero-network/mero-react": "1.0.0-rc.43",
    "pnpm-workspace.yaml:catalogs.other.@calimero-network/mero-js": "2.0.0",
}


def fixture(d):
    root = pathlib.Path(d)
    for rel, body in FILES.items():
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_text(body)
    return root


with tempfile.TemporaryDirectory() as d:
    root = fixture(d)
    got = pins.read(root)
    assert got == EXPECT, {k: (got.get(k), EXPECT.get(k)) for k in set(got) | set(EXPECT) if got.get(k) != EXPECT.get(k)}

    # write then read round-trips, and touches nothing else
    new = {k: v.replace("1.0.0-rc.4", "1.0.0-rc.5") if "rc.4" in v else v for k, v in got.items()}
    new["pnpm-workspace.yaml:catalog.@calimero-network/mero-js"] = "27.0.0"
    pins.write(root, new)
    assert pins.read(root) == new
    for rel, body in FILES.items():
        after = (root / rel).read_text()
        # undoing every rewritten value must restore the original bytes exactly
        for k, v in new.items():
            if k.startswith(rel + ":") and got[k] != v:
                assert v in after, (rel, k)
        restored = after
        for k, v in new.items():
            if k.startswith(rel + ":") and got[k] != v:
                restored = restored.replace(v, got[k])
        assert restored == body, (rel, restored)
    # the same version text in a NON-pin position must survive: a comment, an unrelated
    # dependency and a [package] version (a whole-file replace would rewrite them)
    root_after = (root / "Cargo.toml").read_text()
    assert 'other-crate = { version = "1.0.0-rc.43" }  # unrelated, same version text' in root_after, root_after
    assert "# bump to 1.0.0-rc.43 by hand" in root_after, root_after
    app_after = (root / "apps/kv-store/logic/Cargo.toml").read_text()
    assert '[package]\nname = "kv-store"\nversion = "1.0.0-rc.43"\n' in app_after, app_after
    assert "description: tag 1.0.0-rc.43" in (root / ".github/actions/install-cargo-mero/action.yml").read_text()
    assert "# sdk" in (root / "Cargo.toml").read_text() and "# fleet-bump: hold" in (root / "pnpm-workspace.yaml").read_text()
    assert 'name = "keep"' not in ACTION and '"keep"' in (root / ".github/actions/install-cargo-mero/action.yml").read_text()

    # an unknown key raises and writes nothing
    before = {rel: (root / rel).read_text() for rel in FILES}
    try:
        pins.write(root, {"Cargo.toml:mero-apps.nope": "x"})
        raise SystemExit("unknown key did not raise")
    except KeyError:
        pass
    assert before == {rel: (root / rel).read_text() for rel in FILES}

# the real tree: every core dependency the component-pins parser sees is a pin here
real = pins.read(REPO)
count = 0
for manifest in sorted(p for g in pins.APP_MANIFESTS for p in REPO.glob(g)):
    for _label, table in pins._cp.dependency_tables(tomllib.loads(manifest.read_text())):
        count += sum(1 for s in table.values() if isinstance(s, dict) and pins._cp.CORE in s.get("git", ""))
app_pins = [k for k in real if k.startswith("apps/") and not k.endswith("min-runtime-version")]
assert len(app_pins) == count, (len(app_pins), count)
assert real["Cargo.toml:mero-apps.component-core-tag"] and real["scripts/install-meroctl.sh:TAG"]
# the staging set carries exactly the tree's pin keys: apply-pins staging must leave none at production's value
staging = tomllib.loads((REPO / "pins/staging/pins.toml").read_text())
assert set(staging) == set(real), {"missing": sorted(set(real) - set(staging)), "extra": sorted(set(staging) - set(real))}

# staging_bump: exact values (and the merod image tag) move; caret ranges and others stay
with tempfile.TemporaryDirectory() as d:
    (pathlib.Path(d) / "pins").mkdir()
    (pathlib.Path(d) / "pins/staging").mkdir()
    sp = pathlib.Path(d) / "pins/staging/pins.toml"
    sp.write_text('# c\n"Cargo.toml:mero-apps.component-core-tag" = "1.0.0-rc.43"\n'
                  '"Cargo.toml:mero-apps.merod-image" = "ghcr.io/x/merod:1.0.0-rc.43"\n'
                  '"pnpm-workspace.yaml:catalog.@calimero-network/mero-design" = "^1.0.0-rc.43"\n'
                  '"pnpm-workspace.yaml:catalog.@calimero-network/other" = "1.0.0-rc.42"\n')
    got = pins.staging_bump(d, "1.0.0-rc.43", "1.0.0-rc.44")
    assert got == ["Cargo.toml:mero-apps.component-core-tag", "Cargo.toml:mero-apps.merod-image"], got
    assert sp.read_text() == ('# c\n"Cargo.toml:mero-apps.component-core-tag" = "1.0.0-rc.44"\n'
                              '"Cargo.toml:mero-apps.merod-image" = "ghcr.io/x/merod:1.0.0-rc.44"\n'
                              '"pnpm-workspace.yaml:catalog.@calimero-network/mero-design" = "^1.0.0-rc.43"\n'
                              '"pnpm-workspace.yaml:catalog.@calimero-network/other" = "1.0.0-rc.42"\n'), sp.read_text()
    assert pins.staging_bump(d, "1.0.0-rc.43", "1.0.0-rc.44") == []
print("pins: ok")
