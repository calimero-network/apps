# Sylence

Meeting transcripts and action items, recorded by a browser extension and kept
in your own Calimero workspace.

This folder is the public part of Sylence: the contract that runs on your node,
and where its builds are published. Sylence is developed, tested and released
from its own repository; every release updates this folder. **Do not edit it by
hand**: a change made here is overwritten by the next release. Nothing in this
repository builds, tests or publishes it.

## Contents

| Path | What it is |
|---|---|
| `contract/` | The contract's Rust source (`calimero:app` component): workspaces, folders, sharing, transcripts, and the Cloud AI requests it sends through Private Inference |
| `contract/res/abi.json` | Its ABI |
| `release.json` | The current release: version, the commit it was built from, and the SHA-256 of each file below |

## Downloads

The [`sylence-extension` release](https://github.com/calimero-network/apps/releases/tag/sylence-extension)
holds the current builds:

| File | What it is |
|---|---|
| `sylence-extension.zip` | The browser extension for Chrome and Brave (Load unpacked), signing in to Calimero Cloud |
| `sylence-extension-staging.zip` | The same extension, named "Sylence (staging)", signing in to the staging Cloud |
| `sylence.mpk` | The signed app bundle published to the App Registry as `com.calimero.sylence` |

The download links stay the same across releases:

- `https://github.com/calimero-network/apps/releases/download/sylence-extension/sylence-extension.zip`
- `https://github.com/calimero-network/apps/releases/download/sylence-extension/sylence-extension-staging.zip`
- `https://github.com/calimero-network/apps/releases/download/sylence-extension/sylence.mpk`

## Building the contract

`contract/` is a standalone crate with its own `Cargo.lock`, pinned to the
Calimero core release named in `Cargo.toml`. Build it with `meroctl` from that
same core release:

```sh
meroctl app build apps/sylence/contract --out sylence.wasm
```

`meroctl app inspect sylence.mpk` prints the published bundle's manifest and
WASM hash.

## License

MIT OR Apache-2.0. © Calimero Trading Limited.
