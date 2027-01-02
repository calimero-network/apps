# Hyperfeed Pass contract

One vault, as a `calimero:app` component on core's component SDK
(`calimero-sdk` at `component-core-tag`, `wasm32-wasip2`). The design notes
(what is stored, who may do what, how v1's collections and write rules map) are
the module docs at the top of [`src/lib.rs`](src/lib.rs); what a client sees
differently from v1 is in [../README.md](../README.md#what-changed-in-the-port-and-why).

Everything sensitive arrives already encrypted by the browser: secret names,
fields and tags are ciphertext envelopes, device keys are public keys, key wraps
are ECIES envelopes. The contract stores them and checks who may write what.

## Methods

64-bit times are decimal strings on the wire. Errors are `422 APP_ERROR` with
`code` `Forbidden` (the caller's vault role does not allow it), `NotFound`,
`Invalid` or `Conflict`, and `fields: { message }`.

| method | kind | who | what |
|---|---|---|---|
| `init()` | init | the creator | the empty vault; the creator is its first Admin |
| `vaultInfo()` | view | anyone the org lets in | `{ name, currentKey, defaultRole, myAccount, myRole, rotationDue }`; `rotationDue` while a revoked device or removed member had the key and it has not changed since |
| `vaultName()` | view | | the name, `""` until `renameVault` |
| `renameVault(name)` | call | Editor, Admin | emits `VaultRenamed` |
| `listMembers()` | view | | `[{ account, role, devices, hadKey }]` by account; `hadKey` once a browser of it was given a key; role `admin` / `editor` / `viewer` / `pending` / `removed` |
| `setRole(account, role)` | call | Admin | `admin` / `editor` / `viewer`; `NotFound` outside the org; `Conflict` for the last Admin stepping down; re-admits a removed account; emits `MembersChanged` |
| `removeMember(account)` | call | Admin | drops the role, revokes every device the account registered; emits `MembersChanged` |
| `setDefaultRole(role)` | call | Admin | `editor` / `viewer` |
| `registerDevice(fingerprint, publicKey, label, kind)` | call | anyone the org lets in who was not removed; an API key only as `agent` | under the caller's account; `kind` `browser` / `recovery` / `agent`; `Invalid` unless the fingerprint is the SHA-256 of an uncompressed P-256 point; `Forbidden` for a revoked device, `Conflict` past 32 devices; emits `KeysChanged` |
| `listDevices()` | view | | `[{ fingerprint, publicKey, label, kind, account, addedAt, revoked }]` |
| `revokeDevice(fingerprint, account)` | call | its account, or Admin | marks it revoked, and sets `rotationDue` if it was given a key; a request of one's own that was never given one is deleted; `Conflict` for the only device holding the current key; emits `KeysChanged` |
| `retireDevice(fingerprint)` | call | its account | revokes a device key replaced by another in the same browser, without `rotationDue`; the same `Conflict`; emits `KeysChanged` |
| `forgetDevice(fingerprint, account)` | call | Admin | deletes a revoked device, which may then register again; emits `KeysChanged` |
| `addKeyWraps(wraps)` | call | Viewer, Editor, Admin, signed in | `[{ keyId, recipient, account, envelope, approval }]`; answers how many were stored: unknown or revoked devices, devices of an account without a role and repeats are skipped, and for a non-admin also wraps to an agent and wraps of any key but the current one to another account; `Conflict` for a non-admin while `rotationDue` |
| `keyWrapsFor(recipient)` | view | the device's account | the wraps addressed to it |
| `keyApprovals()` | view | | `[{ recipient, account, approval }]` stored with wraps of the current key; a client checks each one against the vault key |
| `rotateKey(keyId, from)` | call | Admin | switches from the current key `from` (`""` for none), `Conflict` if that changed meanwhile or a device given the new key was revoked; needs a stored wrap of `keyId`; clears `rotationDue`; emits `KeysChanged` |
| `addSecret(id, kind, name, tags, fields)` | call | Editor, Admin | client-chosen `secret_<32 hex>`; answers the id; emits `SecretChanged` |
| `updateSecret(id, name?, tags?, fields, rekey)` | call | Editor, Admin | only what is passed; `""` clears a field; history unless `rekey`, which is Admin only |
| `secretHistory(id)` | view | | superseded values, newest first |
| `trashSecret(id)` / `restoreSecret(id)` | call | Editor, Admin | |
| `purgeSecret(id)` | call | Admin | a trashed secret, its fields and history |
| `getSecret(id)` | view | | the secret or `null` |
| `listSecrets()` | view | | every secret, trashed included |
| `getAuditLogs()` | view | | the newest 1,000 lines, newest first |

Events carry ids only: `SecretChanged { secretId }`, `MembersChanged`,
`KeysChanged`, `VaultRenamed`, to everyone the app reaches.

## Test and build

```bash
cargo test                                   # tests/harness.rs + every scenarios/*.json
cargo clippy --all-targets -- -D warnings
cargo clippy --target wasm32-wasip2 -- -D warnings
../../../../../scripts/component-build.sh .
pnpm merod-local e2e mero-pass               # the scenarios on merod local (CI's e2e job)
```

`scenarios/shared-vault.json` is v1's two-node workflow (Docker, two merod 0.x nodes) as accounts on
one vault; `scenarios/access.json` is what v1 enforced in storage (forged
role grants, forged wraps, an agent admitted by an editor) as method checks,
plus the org's access gate.
