#!/usr/bin/env python3
"""The pushed git ref decides where a release goes.

  refs/heads/main        -> staging
  refs/heads/production  -> production
  anything else          -> refused

Exact match only: a prefix or glob would let a branch such as production/x or
main2 publish to a registry. Usage: release-target.py <git ref>
"""

import sys

TARGETS = {
    "refs/heads/main": "staging",
    "refs/heads/production": "production",
}


def target_for(ref: str) -> str:
    try:
        return TARGETS[ref]
    except KeyError:
        raise ValueError(
            f"'{ref}' is not a release ref: only refs/heads/main (staging) and refs/heads/production (production) release"
        ) from None


def main(argv):
    if len(argv) != 2:
        print("usage: release-target.py <git ref>", file=sys.stderr)
        return 2
    try:
        print(target_for(argv[1]))
    except ValueError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
