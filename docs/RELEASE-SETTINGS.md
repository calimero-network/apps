# Release settings (admin checklist)

Repo settings the release line depends on. The workflow and CODEOWNERS changes
are in the tree; everything here is a setting a person with admin rights applies.
Do the steps IN ORDER: a step starts only once the previous one verifies. Every
step has a read-only verify call (expected output, and what it returned on
2026-12-09) and how to apply it, marked "admin applies". Nothing here is applied
by the workflow.

Design: `build` (in `publish-component.yml`) runs in environment `apps-signing`
and is the only job that reads MERO_SIGN_KEY. `stage` (staging key) and
`promote` (production key) run in environment `apps-publish` and are the only
jobs that read the registry keys; `deny-list.yml` uses the same two
environments to sign and upload the deny-list. Two
environments, so the publish job can never read the signing key. Both are limited
to `main`. Until step 1 exists, the first run creates them UNPROTECTED (a missing
environment is created on first use), which is why step 1 comes first.

## Step 1. Create environments `apps-signing` and `apps-publish`

Each: deployment branch policy `main` only, no reviewers, can_admins_bypass false.

Verify (run for both names):

    for e in apps-signing apps-publish; do gh api repos/calimero-network/apps/environments/$e --jq '{n:.name,bypass:.can_admins_bypass,reviewers:([(.protection_rules // [])[]|select(.type=="required_reviewers")]|length),custom:.deployment_branch_policy.custom_branch_policies,protected:.deployment_branch_policy.protected_branches}'; gh api repos/calimero-network/apps/environments/$e/deployment-branch-policies --jq '[(.branch_policies // [])[].name]'; done

Expected, per environment: `{"n":"<name>","bypass":false,"reviewers":0,"custom":true,"protected":false}` then `["main"]`.
Today: HTTP 404 for both. Existing environments are `Production` (can_admins_bypass true, no rules, no branch policy) and Vercel `Preview - *`.

Admin applies (Settings > Environments > New environment; no required reviewers; untick "Allow administrators to bypass"; Deployment branches: Selected branches, add `main`), or for each name:

    gh api -X PUT repos/calimero-network/apps/environments/<name> -F can_admins_bypass=false -F 'deployment_branch_policy[protected_branches]=false' -F 'deployment_branch_policy[custom_branch_policies]=true'
    gh api -X POST repos/calimero-network/apps/environments/<name>/deployment-branch-policies -f name=main -f type=branch

## Step 2. Add the environment secrets

MERO_SIGN_KEY into `apps-signing`; CALIMERO_REGISTRY_API_KEY and STAGING_REGISTRY_API_KEY into `apps-publish`. Values cannot be copied through the API: admin applies in the UI (Settings > Environments > the environment > Add secret).

Verify:

    gh api repos/calimero-network/apps/environments/apps-signing/secrets --jq '[.secrets[].name]|sort'
    gh api repos/calimero-network/apps/environments/apps-publish/secrets --jq '[.secrets[].name]|sort'

Expected: `["MERO_SIGN_KEY"]` and `["CALIMERO_REGISTRY_API_KEY","STAGING_REGISTRY_API_KEY"]`.
Today: 404 for both (environments do not exist).

Where the secrets live today (names only, `gh secret list -R calimero-network/apps` and `gh secret list -o calimero-network`):

| Secret | Repo `apps` | Org `calimero-network` |
|---|---|---|
| MERO_SIGN_KEY | no | yes, visibility ALL |
| CALIMERO_REGISTRY_API_KEY | no | yes, visibility ALL |
| STAGING_REGISTRY_API_KEY | yes | yes, visibility SELECTED (apps, mdma) |

**STAGING_E2E_IDENTITY** (repository secret; not in either environment, since `e2e-staging` holds no signing or registry key). The stored identity the staging-cluster e2e runs as. Make it once, as a person with a `calimero.network` staging Cloud account:

1. `CALIMERO_MIN_RELEASE=$(scripts/cluster-min-release.py --cluster eu-shared-staging-1 --directory https://manager.staging.cloud.calimero.network/api/directory) pnpm merod-local identity --cluster staging --name apps-release-e2e` signs up a staging account whose software passkey keeps its counter at 0, and prints `{ accountId, credential }`.
2. Have the staging operator grant that `accountId` a deployer grant on `eu-shared-staging-1` (`POST /ops/deployers`; the cluster's deployments are `granted`).
3. Store the printed JSON as the secret: `gh secret set STAGING_E2E_IDENTITY -R calimero-network/apps` (paste it on stdin).

It is staging-only: it can install and run apps on the staging cluster, nothing on production. Without it, `e2e-staging` fails and nothing is promoted.

Keep the caller's `MERO_SIGN_KEY: ${{ secrets.MERO_SIGN_KEY }}` pass-through in `release.yml` permanently. GitHub requires the caller to pass the secret; after the move it resolves empty in the caller and the environment secret takes precedence inside the job that names the environment ("Reuse workflows", "Using inputs and secrets in a reusable workflow"). The same holds for the two registry keys.

## Step 3. Verify with a real release

Admin applies: dispatch `release.yml` for kv-store only (`scripts/component-apps.sh all` lists `kv-store`, so it is a component app; the input is named `app`):

    gh workflow run release.yml -R calimero-network/apps --ref main -f app=kv-store

A dispatch without `app` plans every app: it releases or promotes each app whose recorded `release-version` is not in production yet, and does nothing for the rest. A publish cannot be undone.

Verify both targets published and the jobs ran in the environments:

    gh run list -R calimero-network/apps --workflow release.yml --branch main --limit 1 --json databaseId,conclusion
    gh run view <databaseId> -R calimero-network/apps --json jobs --jq '[.jobs[]|select(.name|test("Build & sign|Publish|Promote"))|{name,conclusion}]'
    gh api repos/calimero-network/apps/deployments --jq '[.[0:6][]|{environment,ref}]'

Expected: conclusion `success`; for an app the plan releases, "Build & sign", "Publish to staging", "Fetch the staged file", "E2E on the staged file", "E2E on the staging cluster" and "Promote to production" all `success`; deployments list `apps-signing` and `apps-publish` with ref `main`. The signer and ApplicationId in the run summary must be unchanged from the previous release.
Today: not run (the environments do not exist).

## Step 4. Narrow the org secrets; delete the repo duplicate

Do NOT delete the org secrets: other repos read them. Readers found with `gh search code --owner calimero-network '<NAME>' --json repository,path` (workflow files only; the other hits are docs or code):

| Repo | Workflow | Secrets read |
|---|---|---|
| mdma | `.github/workflows/products-release.yml` (push to master) | MERO_SIGN_KEY, CALIMERO_REGISTRY_API_KEY, STAGING_REGISTRY_API_KEY |
| sylence | `.github/workflows/release.yml`, `.github/workflows/publish-component.yml` | MERO_SIGN_KEY, CALIMERO_REGISTRY_API_KEY |
| apps | `release.yml`, `publish-component.yml`, `publish-bundle.yml` | all three, but apps gets its own copies in step 2; `publish-bundle.yml` still reads MERO_SIGN_KEY and the registry keys from the repo/org level, so it breaks once apps loses org access unless it is also moved or retired. Decide before narrowing. |

The code search may miss private repos or unindexed files; re-run it and ask the repo owners before narrowing.

Admin applies: set each org secret to `selected`: MERO_SIGN_KEY and CALIMERO_REGISTRY_API_KEY to `mdma` and `sylence`; STAGING_REGISTRY_API_KEY to `mdma` (apps drops off). UI path: Org settings > Secrets and variables > Actions > the secret > Repository access > Selected repositories. API for the repo list (applies only once visibility is already `selected`, so set that in the UI first; a visibility-only PUT on the secret itself may demand `encrypted_value`/`key_id`, so do not rely on it):

    gh api -X PUT orgs/calimero-network/actions/secrets/<name>/repositories -F 'selected_repository_ids[]=<mdma id>' -F 'selected_repository_ids[]=<sylence id>'

Then delete the apps repo-level STAGING_REGISTRY_API_KEY duplicate (its value now lives in `apps-publish`): `gh secret delete STAGING_REGISTRY_API_KEY -R calimero-network/apps`.

Verify:

    gh api orgs/calimero-network/actions/secrets --jq '[.secrets[]|select(.name|test("MERO_SIGN_KEY|REGISTRY_API_KEY"))|{name,visibility}]'
    for s in MERO_SIGN_KEY CALIMERO_REGISTRY_API_KEY STAGING_REGISTRY_API_KEY; do gh api orgs/calimero-network/actions/secrets/$s/repositories --jq '[.repositories[].name]|sort'; done
    gh secret list -R calimero-network/apps

Expected: all three `selected`; repositories `["mdma","sylence"]`, `["mdma","sylence"]`, `["mdma"]`; the apps list has no registry or signing key.
Today: MERO_SIGN_KEY and CALIMERO_REGISTRY_API_KEY `all` (the repositories call returns nothing useful), STAGING_REGISTRY_API_KEY `selected` = `["apps","mdma"]`; apps repo list shows STAGING_REGISTRY_API_KEY.

## Step 5. `main` ruleset

Applied 2026-12-09: ruleset 29108547 "main: CI OK required", target the default branch, enforcement
active. It requires the status checks "CI OK" and "Components OK" (GitHub Actions, integration 15368).
Repository admins may bypass it on a pull request only. It does not require an approving review or
code owner review: with two maintainers a required review blocks more than it protects. CODEOWNERS
still requests a review from the release owners on release paths.

Verify:

    gh api repos/calimero-network/apps/rules/branches/main --jq '[.[]|select(.type=="required_status_checks")|.parameters.required_status_checks[].context]|sort'
    gh api repos/calimero-network/apps/rulesets/29108547 --jq '{enforcement,bypass:.bypass_actors}'

Expected: `["CI OK","Components OK"]`; `{"enforcement":"active","bypass":[{"actor_id":5,"actor_type":"RepositoryRole","bypass_mode":"pull_request"}]}`.

To require code owner review later, add a `pull_request` rule with `require_code_owner_review: true`
to the same ruleset.

## Repo variables (already set)

Set on 2026-12-09. `RELEASE_COMPONENTS_ON_PUSH` is `true` (the release line landed on 2026-12-09). Verify: `gh variable list -R calimero-network/apps`. Expected rows `CALIMERO_STAGING_CLUSTER eu-shared-staging-1` and `CALIMERO_STAGING_MIN_RELEASE 2.3.168`. Today: both present (also CALIMERO_MIN_RELEASE 2.3.137, RELEASE_COMPONENTS_ON_PUSH true). If missing, admin applies: `gh variable set CALIMERO_STAGING_CLUSTER -R calimero-network/apps -b eu-shared-staging-1` and `gh variable set CALIMERO_STAGING_MIN_RELEASE -R calimero-network/apps -b 2.3.168`.

## CODEOWNERS

Release paths only (workflows, pin sets, release and registry scripts, production pin files), owned by
@xilosada, @chefsale, @frdomovic and @rtb-12. Verify: `gh api 'repos/calimero-network/apps/codeowners/errors?ref=main' --jq '.errors|length'`, expected `0`.
