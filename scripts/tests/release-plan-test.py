#!/usr/bin/env python3
"""release-plan.py: the release PR's version and the two registries decide."""

import importlib.util
import pathlib
import sys

SCRIPT = pathlib.Path(__file__).resolve().parents[1] / "release-plan.py"
spec = importlib.util.spec_from_file_location("release_plan", SCRIPT)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

decide, PlanError = mod.decide, mod.PlanError


def refused(version, production, staging, fragment):
    try:
        decide(version, production, staging)
    except PlanError as e:
        assert fragment in str(e), (fragment, str(e))
        return
    raise AssertionError(f"{version} was not refused")


# Released: production already has it, whatever staging says.
assert decide("0.0.95", {"0.0.95": False}, {}) == "released"
assert decide("0.0.95", {"0.0.95": False, "0.0.96": False}, {}) == "released"

# New number on neither registry: release (sign once, stage, e2e, promote).
assert decide("0.0.96", {"0.0.95": False}, {}) == "release"
assert decide("0.1.0", {"0.0.95": False}, {"0.0.10": False}) == "release"
assert decide("0.0.1", {}, {}) == "release"
# Numeric order, not string order.
assert decide("0.0.100", {"0.0.99": False}, {}) == "release"

# On staging, not yanked, not in production: promote the same file.
assert decide("0.0.96", {"0.0.95": False}, {"0.0.96": False}) == "promote"

# Never promoted and yanked (denied): a retry takes the next number.
refused("0.0.96", {"0.0.95": False}, {"0.0.96": True}, "next number")

# Not above production's newest: refused, never published below it.
refused("0.0.94", {"0.0.95": False}, {}, "not above production's newest 0.0.95")
refused("0.0.95", {"0.0.96": False}, {}, "not above")

# Only plain X.Y.Z.
for bad in ("1.0", "01.0.0", "1.0.0-rc.1", "v1.0.0", ""):
    refused(bad, {}, {}, "is not X.Y.Z")

print("release-plan: ok")
sys.exit(0)
