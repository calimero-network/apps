# release/

## deny-list.json

The versions that reached the staging registry and were never promoted. Each one is yanked and
denied: neither registry will publish it, both show it yanked, and nodes refuse to install it. A
retry of the release takes the next number.

To deny a version, open a pull request that adds an entry and raises `sequence` by one:

```json
{
  "sequence": 2,
  "entries": [
    { "package": "com.calimero.chat", "version": "3.1.95", "reason": "e2e failed on staging" }
  ]
}
```

The list is append-only: an entry is never removed, and CI fails a change that removes one or does
not raise `sequence` by exactly one (`node scripts/deny-list.mjs follows`).

On the merge, `.github/workflows/deny-list.yml` signs the list once with the key that signs the
apps (environment `apps-signing`) and uploads the same signed file to both registries
(environment `apps-publish`, `PUT /api/deny-list`). The signed form and the registry's rules are in
app-registry's `RELEASING.md` and `api/lib/deny-list.js`. The registry also refuses a list that
names a package another key owns, so this list can only deny apps signed by the apps key.
