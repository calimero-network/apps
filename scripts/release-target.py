#!/usr/bin/env python3
"""The pushed git ref decides where a release goes.

  refs/heads/main        -> staging, production (one build per target, in that order)
  anything else          -> refused (there is no production branch)

Exact match only: a prefix or glob would let a branch such as main2 publish to
a registry. Usage: release-target.py <git ref>   (prints one target per line)
"""

import sys

TARGETS = {
    "refs/heads/main": ["staging", "production"],
}


def targets_for(ref: str) -> list[str]:
    try:
        return list(TARGETS[ref])
    except KeyError:
        raise ValueError(
            f"'{ref}' is not a release ref: only refs/heads/main releases (to staging and production)"
        ) from None


def main(argv):
    if len(argv) != 2:
        print("usage: release-target.py <git ref>", file=sys.stderr)
        return 2
    try:
        print("\n".join(targets_for(argv[1])))
    except ValueError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
