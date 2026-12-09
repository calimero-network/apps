# Release settings (admin checklist)

Repo settings the release line depends on. The workflow and CODEOWNERS changes
are in the tree; everything here is a setting a person with admin rights applies.
Every item has a read-only verify call and, marked "admin applies", how to set it.
State below was read on 2026-12-09 with `gh` (GET only).

## 1. Environment `apps-signing`

Until it exists with a branch policy, `environment: apps-signing` on the `build`
job of `publish-component.yml` creates it on first use with NO protection.

Verify:

    gh api repos/calimero-network/apps/environments/apps-signing --jq '{n:.name,bypass:.can_admins_bypass,reviewers:[.protection_rules[]|select(.type=="required_reviewers")]|length,custom:.deployment_branch_policy.custom_branch_policies,protected:.deployment_branch_policy.protected_branches}'
    gh api repos/calimero-network/apps/environments/apps-signing/deployment-branch-policies --jq '[.branch_policies[].name]'

Expected: `{"n":"apps-signing","bypass":false,"reviewers":0,"custom":true,"protected":false}` and `["main"]`.
Today: HTTP 404 (environment does not exist). Existing environments: `Production`
(can_admins_bypass true, no rules, no branch policy) and Vercel `Preview - *`.

Admin applies (Settings > Environments > New environment `apps-signing`; no required reviewers; untick "Allow administrators to bypass"; Deployment branches: Selected branches, add `main`), or:

    gh api -X PUT repos/calimero-network/apps/environments/apps-signing -F can_admins_bypass=false -F 'deployment_branch_policy[protected_branches]=false' -F 'deployment_branch_policy[custom_branch_policies]=true'
    gh api -X POST repos/calimero-network/apps/environments/apps-signing/deployment-branch-policies -f name=main -f type=branch

## 2. Secrets

Where they live today (names only):

| Secret | Repo `apps` | Org `calimero-network` |
|---|---|---|
| MERO_SIGN_KEY | no | yes, visibility ALL |
| CALIMERO_REGISTRY_API_KEY | no | yes, visibility ALL |
| STAGING_REGISTRY_API_KEY | yes | yes, visibility SELECTED |

Verify:

    gh secret list -R calimero-network/apps
    gh secret list -o calimero-network
    gh api repos/calimero-network/apps/environments/apps-signing/secrets --jq '[.secrets[].name]|sort'

Expected: MERO_SIGN_KEY in the environment's list and in neither of the first two
lists. Today: first list shows only STAGING_REGISTRY_API_KEY; second shows all
three (MERO_SIGN_KEY and CALIMERO_REGISTRY_API_KEY visible to ALL org repos);
third is 404.

Decision on the registry keys: only MERO_SIGN_KEY moves into `apps-signing`. The
registry keys are read by the `publish` job, not `build`. Putting `publish` in
`apps-signing` would let that job read MERO_SIGN_KEY too (an environment's secrets
are all visible to every job that names it). The goal is that no job but `build`
can read the signing key, so the registry keys stay at repo level (create them
as repo secrets, then delete the org copies so other repos cannot read them),
guarded by the `main` ruleset below. Residual risk: a branch workflow with write
access can still read repo-level secrets; a follow-up second environment
(`apps-publish`, branch `main`) closes that.

Admin applies (move the value in the UI: environment secrets for MERO_SIGN_KEY, repo secrets for the two registry keys; then delete the org-level MERO_SIGN_KEY, CALIMERO_REGISTRY_API_KEY and STAGING_REGISTRY_API_KEY). Values cannot be copied through the API. After the move, remove the three `secrets:` pass-through lines for MERO_SIGN_KEY in `release.yml` callers only once the first run confirms the environment secret reaches the called job.

## 3. `main` ruleset

Verify:

    gh api repos/calimero-network/apps/rulesets --jq 'length'
    gh api repos/calimero-network/apps/rules/branches/main --jq '[.[]|select(.type=="pull_request")|.parameters|{n:.required_approving_review_count,co:.require_code_owner_review,lp:.require_last_push_approval}]'
    gh api repos/calimero-network/apps/rules/branches/main --jq '[.[]|select(.type=="required_status_checks")|.parameters.required_status_checks[].context]|sort'
    gh api repos/calimero-network/apps/rulesets --jq '[.[]|.bypass_actors]'

Expected: length 1; `[{"n":1,"co":true,"lp":true}]`; `["CI OK","Components OK"]`; bypass actors `[[]]`.
Today: `0`, `[]`, `[]`, `[]` (no rulesets; classic protection on `main` also absent: `gh api repos/calimero-network/apps/branches/main/protection` is 404).

Admin applies (Settings > Rules > New branch ruleset, target `main`, enforcement Active, no bypass list; Require a pull request with 1 approval, code owner review and approval of the most recent push; Require status checks "CI OK" and "Components OK"). Do this only after CODEOWNERS owners are real (the file carries a PLACEHOLDER: only the infra team exists today).

## 4. Repo variables

Set on 2026-12-09. Verify:

    gh variable list -R calimero-network/apps

Expected rows: `CALIMERO_STAGING_CLUSTER eu-shared-staging-1`, `CALIMERO_STAGING_MIN_RELEASE 2.3.168`.
Today: both present with those values (also CALIMERO_MIN_RELEASE 2.3.137, RELEASE_COMPONENTS_ON_PUSH true).
Admin applies (if missing): `gh variable set CALIMERO_STAGING_CLUSTER -R calimero-network/apps -b eu-shared-staging-1` and `gh variable set CALIMERO_STAGING_MIN_RELEASE -R calimero-network/apps -b 2.3.168`.

## 5. CODEOWNERS

Needs a pushed branch: `gh api 'repos/calimero-network/apps/codeowners/errors?ref=<branch>' --jq '.errors|length'` expected `0`. Not run yet.
