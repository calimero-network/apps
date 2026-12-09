#!/usr/bin/env bash
# Refuse to publish from a RE-RUN of a Release run that main has moved past.
#
#   release-stale-gate.sh ATTEMPT SHA TIP
#
# ATTEMPT is github.run_attempt, SHA github.sha, TIP the sha of refs/heads/main
# on origin now (`git ls-remote origin refs/heads/main`; may be empty when
# ATTEMPT is 1, which never reads it).
#
# A first attempt always publishes: the release concurrency group runs first
# attempts in push order, so a newer commit's run publishes after it, and that
# run reselects from the last successful release. A re-run ("re-run failed jobs"
# or "re-run all jobs") of an older run is outside that order: it would build
# the older commit after a newer one was published and make the older code the
# registry's latest. So attempt 2+ publishes only while its commit is still
# main's tip. A newer merge's run reselects whatever this one would have
# published (scripts/release-select.py).
#
# Exit 0 to publish, 1 to refuse (the reason on stdout as ::error::).
set -euo pipefail

if [ $# -ne 3 ]; then
  echo "usage: $0 ATTEMPT SHA TIP" >&2
  exit 2
fi
attempt=$1 sha=$2 tip=$3

case "$attempt" in
  ''|*[!0-9]*) echo "::error::run attempt '$attempt' is not a number"; exit 1 ;;
esac

if [ "$attempt" -le 1 ]; then
  exit 0
fi
if [ -z "$tip" ]; then
  echo "::error::attempt $attempt of this release: could not read main's tip on origin, so it cannot show $sha is still the newest merge; refusing to publish"
  exit 1
fi
if [ "$tip" != "$sha" ]; then
  echo "::error::attempt $attempt of this release builds $sha, but main has a newer merge ($tip). Its Release run reselects every app changed since the last successful release, this one included; this re-run must not publish older code over it."
  exit 1
fi
exit 0
