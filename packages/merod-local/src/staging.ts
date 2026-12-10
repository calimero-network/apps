/**
 * The staging cluster (`eu-shared-staging-1`), where the release pipeline runs
 * an app's scenarios on the version the staging registry serves, before the
 * same file is promoted (release-process spec, packages line, Apps 2).
 *
 * Staging's nodes are real TDX nodes running the `debug` image, so a client
 * trusts their signed mero-tee release under the debug profiles only with
 * `allowDebugProfile` (meroctl's `--tee-profiles debug --allow-debug-profiles`).
 * The floor is `CALIMERO_MIN_RELEASE` (the workflow reads what the cluster runs
 * with scripts/cluster-min-release.py).
 *
 * The cluster's deployments are `granted`: only an account with a deployer
 * grant installs a package or creates an instance outside an offer. So each
 * scenario's `owner` is a stored identity (`CALIMERO_E2E_IDENTITY`, the
 * repository secret STAGING_E2E_IDENTITY): a software passkey of a staging
 * account that holds a deployer grant, which also approves the owner's
 * passkey steps (organizations, invites). Every other account of a scenario
 * signs up fresh (staging's sign-up policy is `open`).
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { CalimeroClient } from "@calimero-network/mero-js";

import type { Person, Target } from "./cluster.ts";
import { SoftPasskey, type BrowserCredential } from "./soft-passkey.ts";

export const STAGING = {
  cluster: "eu-shared-staging-1",
  directory: "https://manager.staging.cloud.calimero.network/api/directory",
  /** merod's `--rp-id` on every mdma cluster, staging's included. */
  rpId: "calimero.network",
  /** Staging's console, which its nodes' `--origins` name (infrastructure, gcp-cloud-staging overlay). */
  origin: "https://staging.cloud.calimero.network",
  /** Staging's image profiles. */
  profiles: ["debug", "debug-read-only"],
};

/** `{ accountId, credential }`: what `merod-local identity` prints, stored as STAGING_E2E_IDENTITY. */
export interface StoredIdentity {
  accountId: string;
  credential: BrowserCredential;
}

export function parseIdentity(text: string | undefined): StoredIdentity {
  if (!text?.trim()) {
    throw new Error(
      "CALIMERO_E2E_IDENTITY is not set: the staging scenarios' owner (the STAGING_E2E_IDENTITY secret, made with `pnpm merod-local identity --cluster staging`)",
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("CALIMERO_E2E_IDENTITY is not JSON");
  }
  const id = value as Partial<StoredIdentity>;
  const c = id.credential as Partial<BrowserCredential> | undefined;
  if (
    typeof id.accountId !== "string" ||
    !c ||
    typeof c.credentialId !== "string" ||
    typeof c.privateKey !== "string" ||
    typeof c.userHandle !== "string" ||
    typeof c.rpId !== "string" ||
    c.signCount !== 0
  ) {
    throw new Error("CALIMERO_E2E_IDENTITY is not { accountId, credential: { credentialId, privateKey, userHandle, rpId, signCount: 0 } }");
  }
  if (c.rpId !== STAGING.rpId) throw new Error(`CALIMERO_E2E_IDENTITY is for ${c.rpId}, not ${STAGING.rpId}`);
  return id as StoredIdentity;
}

/** The cluster's nodes from its directory, heaviest first. */
export async function directoryNodes(directory: string, cluster: string, fetchImpl: typeof fetch = fetch): Promise<string[]> {
  const url = `${directory.replace(/\/+$/, "")}/${encodeURIComponent(cluster)}`;
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  const body = (await res.json()) as { nodes?: Array<{ url?: unknown; weight?: unknown }> };
  const nodes = (body.nodes ?? [])
    .filter((n) => typeof n.url === "string" && /^https:\/\//.test(n.url) && Number(n.weight ?? 1) > 0)
    .sort((a, b) => Number(b.weight ?? 1) - Number(a.weight ?? 1))
    .map((n) => n.url as string);
  if (nodes.length === 0) throw new Error(`${url} lists no node`);
  return nodes;
}

export async function stagingTarget(env: NodeJS.ProcessEnv = process.env): Promise<Target> {
  const floor = env.CALIMERO_MIN_RELEASE;
  if (!floor) throw new Error("CALIMERO_MIN_RELEASE is not set: the oldest mero-tee release to trust on staging");
  const nodes = await directoryNodes(env.CALIMERO_E2E_DIRECTORY ?? STAGING.directory, STAGING.cluster);
  const policy = {
    release: {
      minReleaseVersion: floor,
      profiles: STAGING.profiles,
      allowDebugProfile: true,
      // Node has no CORS limit: read the signed release where core's Rust client does.
      releaseSource: "github" as const,
    },
  };
  return {
    name: STAGING.cluster,
    nodes,
    client: (node) => new CalimeroClient({ baseUrl: node, nodes: nodes.filter((n) => n !== node), policy }),
    rpId: STAGING.rpId,
    origin: env.CALIMERO_E2E_ORIGIN ?? STAGING.origin,
  };
}

/** The stored identity, signed in on `node`. */
export async function signInIdentity(target: Target, identity: StoredIdentity, node: string): Promise<Person> {
  const client = target.client(node);
  const passkey = await SoftPasskey.fromBrowser(identity.credential, target.origin);
  const session = await client.signIn(passkey);
  if (session.accountId !== identity.accountId) {
    throw new Error(`the stored identity signed in as ${session.accountId}, not ${identity.accountId}`);
  }
  return { name: "owner", client, passkey, accountId: session.accountId };
}

export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/**
 * What the cluster answers for an install must be the staged file: the planned
 * package and version, and a service whose bundle hash (sha256 of its wasm, as
 * core records it) is the wasm packed in the staged .mpk.
 */
export function checkInstalled(
  installed: { package?: unknown; version?: unknown; services?: unknown },
  want: { package: string; version: string; wasmHash: string },
): void {
  if (installed.package !== want.package || installed.version !== want.version) {
    throw new Error(`the cluster installed ${String(installed.package)} ${String(installed.version)}, not ${want.package} ${want.version}`);
  }
  const hashes = Object.values((installed.services ?? {}) as Record<string, unknown>);
  if (!hashes.includes(want.wasmHash)) {
    throw new Error(
      `the cluster's ${want.package} ${want.version} runs ${JSON.stringify(hashes)}, not the staged wasm ${want.wasmHash}: the staging registry serves another file`,
    );
  }
}
