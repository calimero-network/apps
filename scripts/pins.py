#!/usr/bin/env python3
"""Every core and SDK pin in the tree, read and rewritten as one set.

`main` carries production's pins; `pins/staging/pins.toml` holds the candidate
set, keyed exactly as `read` names them. Promotion is `write(root, values)`.

A key is `<file>:<name>`:
  Cargo.toml:workspace.dependencies.<dep>        core git tag, root workspace
  Cargo.toml:mero-apps.<key>                     min-runtime-version, merod-image,
                                                 component-core-tag,
                                                 component-min-runtime-version
  Cargo.toml:mero-apps.component-core-ahead.<app>
  apps/<app>/logic/Cargo.toml:<table>.<dep>      core git tag, per dependency table
  apps/<app>/logic/Cargo.toml:package.metadata.calimero.min-runtime-version
  scripts/install-meroctl.sh:TAG
  .github/actions/install-cargo-mero/action.yml:version.default
  pnpm-workspace.yaml:catalog.<@calimero-network/pkg>
  pnpm-workspace.yaml:catalogs.<name>.<@calimero-network/pkg>

`write` rewrites only the value text of those lines, so comments, alignment and
every other byte stay as they were. Lockfiles are copied whole, never edited:
see LOCKFILES. The parsing of core dependencies shares check-component-pins.py's
notion of "core" (its CORE constant).

Known uncovered: the mobile SDK pins (gradle, Package.swift, project.yml). Mobile
apps publish to the stores, not the registry, so neither promotion nor
apply-pins moves them.
"""

from __future__ import annotations

import importlib.util
import re
import subprocess
import sys
import tomllib
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from app_dirs import patterns  # noqa: E402

_spec = importlib.util.spec_from_file_location("check_component_pins", Path(__file__).with_name("check-component-pins.py"))
_cp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_cp)

ROOT_KEYS = ("min-runtime-version", "merod-image", "component-core-tag", "component-min-runtime-version")
ACTION = ".github/actions/install-cargo-mero/action.yml"
MEROCTL = "scripts/install-meroctl.sh"
WORKSPACE = "pnpm-workspace.yaml"
APP_MANIFESTS = patterns("logic/Cargo.toml")
# Copied whole into pins/staging/ (and swapped in with the pins), never edited.
LOCKFILES = ["pnpm-lock.yaml", "Cargo.lock", *patterns("logic/Cargo.lock")]

HEADER = re.compile(r"^\s*\[+\s*(.+?)\s*\]+\s*(#.*)?$")
CARGO_CORE = re.compile(r'^(\s*)([A-Za-z0-9_-]+)(\s*=\s*\{[^}]*?\btag\s*=\s*")([^"]*)(")')
CARGO_STR = re.compile(r'^(\s*)([A-Za-z0-9_-]+)(\s*=\s*")([^"]*)(")')
TAG_LINE = re.compile(r'^(TAG="\$\{MEROCTL_TAG:-)([^}]*)(\}")')
CATALOG_ENTRY = re.compile(r'^(\s+"?@calimero-network/[^":\s]+"?:\s*)("?)([^\s"#]+)("?)')
Span = tuple[str, int, int, int]  # key, line, start, end


def _files(root: Path) -> list[str]:
    out = ["Cargo.toml"]
    out += sorted(str(p.relative_to(root)) for g in APP_MANIFESTS for p in root.glob(g))
    return out


def _scan_cargo(path: str, lines: list[str]) -> list[Span]:
    out: list[Span] = []
    table = ""
    root = path == "Cargo.toml"
    for i, line in enumerate(lines):
        h = HEADER.match(line)
        if h:
            table = h.group(1)
            continue
        if root and table == "workspace.dependencies":
            m = CARGO_CORE.match(line)
            if m and _cp.CORE in line:
                out.append((f"{path}:workspace.dependencies.{m.group(2)}", i, m.start(4), m.end(4)))
        elif root and table == "workspace.metadata.mero-apps":
            m = CARGO_STR.match(line)
            if m and m.group(2) in ROOT_KEYS:
                out.append((f"{path}:mero-apps.{m.group(2)}", i, m.start(4), m.end(4)))
        elif root and table == "workspace.metadata.mero-apps.component-core-ahead":
            m = CARGO_STR.match(line)
            if m:
                out.append((f"{path}:mero-apps.component-core-ahead.{m.group(2)}", i, m.start(4), m.end(4)))
        elif not root and table == "package.metadata.calimero":
            m = CARGO_STR.match(line)
            if m and m.group(2) == "min-runtime-version":
                out.append((f"{path}:{table}.min-runtime-version", i, m.start(4), m.end(4)))
        elif not root and "dependencies" in table:
            m = CARGO_CORE.match(line)
            if m and _cp.CORE in line:
                out.append((f"{path}:{table}.{m.group(2)}", i, m.start(4), m.end(4)))
    return out


def _scan_meroctl(lines: list[str]) -> list[Span]:
    for i, line in enumerate(lines):
        m = TAG_LINE.match(line)
        if m:
            return [(f"{MEROCTL}:TAG", i, m.start(2), m.end(2))]
    return []


def _scan_action(lines: list[str]) -> list[Span]:
    in_version = False
    for i, line in enumerate(lines):
        if re.match(r"^  version:\s*$", line):
            in_version = True
        elif in_version and re.match(r"^  \S", line):
            break
        elif in_version:
            m = re.match(r'^(\s+default:\s*")([^"]*)(")', line)
            if m:
                return [(f"{ACTION}:version.default", i, m.start(2), m.end(2))]
    return []


def _scan_workspace(lines: list[str]) -> list[Span]:
    out: list[Span] = []
    section = name = ""
    for i, line in enumerate(lines):
        top = re.match(r"^(\w+):\s*(#.*)?$", line)
        if top:
            section, name = top.group(1), ""
            continue
        if section == "catalogs":
            sub = re.match(r"^  ([^\s#:][^:]*):\s*(#.*)?$", line)
            if sub:
                name = sub.group(1)
                continue
        m = CATALOG_ENTRY.match(line)
        if m and section in ("catalog", "catalogs"):
            pkg = re.search(r"@calimero-network/[^\":\s]+", line).group(0)
            prefix = "catalog" if section == "catalog" else f"catalogs.{name}"
            out.append((f"{WORKSPACE}:{prefix}.{pkg}", i, m.start(3), m.end(3)))
    return out


def _scan(root: Path) -> dict[str, list[tuple[Span, list[str]]]]:
    """For each file with pins: its lines and its pin spans."""
    found: dict[str, tuple[list[str], list[Span]]] = {}
    for path in _files(root):
        lines = (root / path).read_text().split("\n")
        found[path] = (lines, _scan_cargo(path, lines))
    for path, scan in ((MEROCTL, _scan_meroctl), (ACTION, _scan_action), (WORKSPACE, _scan_workspace)):
        if (root / path).exists():
            lines = (root / path).read_text().split("\n")
            found[path] = (lines, scan(lines))
    return found


def read(root: Path) -> dict[str, str]:
    root = Path(root)
    out: dict[str, str] = {}
    for _path, (lines, spans) in _scan(root).items():
        for key, i, s, e in spans:
            out[key] = lines[i][s:e]
    return out


def write(root: Path, values: dict[str, str]) -> None:
    root = Path(root)
    found = _scan(root)
    known = {key for _lines, spans in found.values() for key, *_ in spans}
    unknown = sorted(set(values) - known)
    if unknown:
        raise KeyError(f"unknown pin key(s): {', '.join(unknown)}")
    for path, (lines, spans) in found.items():
        edits = [(i, s, e, values[key]) for key, i, s, e in spans if key in values]
        if not edits:
            continue
        for i, s, e, new in sorted(edits, key=lambda t: (t[0], -t[1])):
            lines[i] = lines[i][:s] + new + lines[i][e:]
        (root / path).write_text("\n".join(lines))


STAGING_PINS = "pins/staging/pins.toml"
_STAGING_LINE = re.compile(r'^("(?:[^"\\]|\\.)*"\s*=\s*")([^"]*)(".*)$')


def staging_bump(root: Path, old: str, new: str) -> list[str]:
    """Set `new` on every pins/staging/pins.toml value that is exactly `old`.

    A value that merely contains it (a caret range such as ^1.0.0-rc.43) is left alone;
    the one exception is the merod image, whose value is `<image>:<tag>`, so a
    `...:old` there becomes `...:new`. Only value text changes. Returns the keys changed."""
    path = Path(root) / STAGING_PINS
    lines = path.read_text().split("\n")
    changed: list[str] = []
    for i, line in enumerate(lines):
        m = _STAGING_LINE.match(line)
        if not m:
            continue
        key = tomllib.loads(m.group(1) + 'x"')
        (name,) = key
        value = m.group(2)
        if value == old:
            fresh = new
        elif name.endswith("mero-apps.merod-image") and value.endswith(":" + old):
            fresh = value[: -len(old)] + new
        else:
            continue
        lines[i] = m.group(1) + fresh + m.group(3)
        changed.append(name)
    path.write_text("\n".join(lines))
    return changed


# ── the files that decide a build's pins (apply-pins.py, pin-state.py) ──────────


def pin_files(root: Path) -> list[str]:
    """Every file holding a pin, relative to root."""
    return sorted(_scan(Path(root)))


def lockfiles(base: Path) -> list[str]:
    """Every lockfile under base (a tree, or pins/staging/), relative to it."""
    base = Path(base)
    out: list[str] = []
    for pat in LOCKFILES:
        out += sorted(str(p.relative_to(base)) for p in base.glob(pat))
    return out


def guarded_pathspecs(root: Path) -> list[str]:
    """Git pathspecs for every pin file, lockfile and app manifest, including
    ones deleted from the tree (globs match what git tracks)."""
    return pin_files(root) + [":(glob)" + p for p in LOCKFILES + APP_MANIFESTS]


def guarded_paths(root: Path) -> list[str]:
    """Every pin file, lockfile and app manifest: those in the tree plus those
    git tracks, so a deleted one is still listed. Raises when git fails, so the
    guarded set never silently shrinks."""
    root = Path(root)
    found = set(pin_files(root)) | set(lockfiles(root))
    found |= {str(p.relative_to(root)) for g in APP_MANIFESTS for p in root.glob(g)}
    globs = [":(glob)" + p for p in LOCKFILES + APP_MANIFESTS]
    r = subprocess.run(["git", "-C", str(root), "ls-files", "--", *globs], capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"git ls-files failed in {root}: {r.stderr.strip()}")
    found |= {line for line in r.stdout.splitlines() if line}
    return sorted(found)
