#!/usr/bin/env python3
"""scripts/app_dirs.py finds an app in either home and reads its name back from a path."""

import pathlib
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from app_dirs import APP_RE, HOMES, app_dir, find  # noqa: E402

with tempfile.TemporaryDirectory() as t:
    root = pathlib.Path(t)
    for d in ("apps/zoo", "apps/hyperfeed", "apps/hyperfeed/products/crm"):
        (root / d / "logic").mkdir(parents=True)
        (root / d / "logic/Cargo.toml").touch()
    (root / "apps/crm/logic/target").mkdir(parents=True)  # left behind by a checkout from before the move
    assert app_dir("crm", root) == "apps/hyperfeed/products/crm"
    assert app_dir("zoo", root) == "apps/zoo"
    assert [p.parent.parent.name for p in find(root, "logic/Cargo.toml")] == ["crm", "hyperfeed", "zoo"]

for path, want in {
    "apps/zoo/app/a.ts": ("apps/zoo", "zoo", "app/a.ts"),
    "apps/hyperfeed/app/a.ts": ("apps/hyperfeed", "hyperfeed", "app/a.ts"),
    "apps/hyperfeed/products/crm/logic/Cargo.lock": ("apps/hyperfeed/products/crm", "crm", "logic/Cargo.lock"),
}.items():
    assert APP_RE.match(path).group("dir", "app", "rest") == want, path

# A name must mean one folder, or a release would publish the wrong one.
manifests = [p for inside in ("logic/Cargo.toml", "app/package.json") for p in find(ROOT, inside)]
folders = {p.parent.parent for p in manifests}
every = sorted(p.name for p in folders)
assert len(every) == len(set(every)), f"an app name is used twice under {HOMES}: {every}"
print("ok: apps are found by name in every home")
