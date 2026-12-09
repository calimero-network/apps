## Unreleased

* Move to Calimero 1.0. The server talks to a cluster through mero-js's
  `CalimeroClient` (local `merod` nodes, a Cloud cluster by name, or an
  attested node by URL), authenticated by an API key acting for your account,
  instead of one node's `/jsonrpc` and `/admin-api`. A workspace is an
  organization and a folder an instance of mero-board in it; `add_folder`
  creates that instance. The contract is called by its ABI (camelCase) names.
* Configuration: `CALIMERO_API_KEY`, `BOARD_WORKSPACE`, `BOARD_APP`,
  `BOARD_PACKAGE`, `BOARD_BUNDLE` and `CALIMERO_TARGET` / `CALIMERO_NODES` /
  `CALIMERO_CLUSTER` / `CALIMERO_MIN_RELEASE` / `CALIMERO_ZONE` /
  `CALIMERO_DIRECTORY` replace `CALIMERO_NODE_URL`, `CALIMERO_AUTH_TOKEN`,
  `BOARD_NAMESPACE`, `BOARD_CONTEXT` and `BOARD_SERVICE`. `BOARD_FOLDER` is
  unchanged.
* The tools and their arguments are unchanged. Their answers are the
  contract's: camelCase fields, 64-bit integers as decimal strings.
  `list_folders` answers `app_id` where it answered `context_id`, and
  `add_folder` answers `{ appId, name }`.
* The semantic-release configuration from the package's own repository is
  dropped; the package has no publishing workflow yet.
