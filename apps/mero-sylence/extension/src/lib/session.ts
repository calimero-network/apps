/**
 * The signed-in client. The session came from the served page (handoff.ts);
 * the node rotates its refresh token on every refresh (single use), so the
 * session is written back after every request, as packages/connect's
 * `SessionStore.sync` does on the page.
 */
import { createClient, policyFor as connectPolicy, type Target } from "@calimero-apps/connect";
import { AppError, CalimeroClient, CalimeroError, LoginRequired, NotFound, type NodePolicy } from "@calimero-network/mero-js";
import { UNKNOWN_FAILURE, explainCode, failureOfError } from "./cloudAi";
import type { AuthState } from "./messages";
import { isTransient } from "./retry";
import { MeroSylenceClient } from "../generated/client";
import { STAGING } from "./cloud";

/** The lowest mero-tee release a Cloud node may run (VITE_CALIMERO_MIN_RELEASE at build). */
export const MIN_RELEASE: string = (import.meta.env.VITE_CALIMERO_MIN_RELEASE as string | undefined) || "0.0.0";

/**
 * Where the session's nodes are: a development cluster (`merod local`, mock
 * TEEs) or Cloud nodes reached by URL (signed releases; on staging, whose
 * clusters run debug images too, any of staging's image profiles).
 */
export function targetFor(nodeUrl: string, nodes: string[] = []): Target {
  const host = new URL(nodeUrl).hostname;
  const all = [nodeUrl, ...nodes];
  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]") return { kind: "local", nodes: all };
  return {
    kind: "cloud",
    cluster: host,
    direct: true,
    nodes: all,
    minReleaseVersion: MIN_RELEASE,
    ...(STAGING ? { environment: "staging" as const } : {}),
  };
}

/** The trust policy for a node, decided by @calimero-apps/connect. */
export function policyFor(nodeUrl: string): NodePolicy {
  return connectPolicy(targetFor(nodeUrl));
}

export async function makeClient(
  auth: Pick<AuthState, "nodeUrl" | "nodes" | "session">,
  fetcher?: typeof fetch,
): Promise<CalimeroClient> {
  const client = await createClient(targetFor(auth.nodeUrl, auth.nodes), fetcher ? { fetch: fetcher } : {});
  client.useSession(auth.session);
  return client;
}

/**
 * Runs `work` with a client over `auth`, then saves the session the client
 * ends with (`save`), whether the work succeeded or not.
 */
export async function withClient<T>(
  auth: AuthState,
  save: (auth: AuthState) => Promise<void>,
  work: (client: CalimeroClient, app: MeroSylenceClient<CalimeroClient>) => Promise<T>,
  fetcher?: typeof fetch,
): Promise<T> {
  const client = await makeClient(auth, fetcher);
  const app = new MeroSylenceClient(client, auth.workspace?.appId ?? "");
  try {
    return await work(client, app);
  } finally {
    const now = client.session;
    if (now && JSON.stringify(now) !== JSON.stringify(auth.session)) {
      await save({ ...auth, session: now });
    }
  }
}

/** Whether the node said the session is over (sign in again). */
export function isSignedOut(e: unknown): boolean {
  return e instanceof LoginRequired;
}

/** The way to the node failed (a 503, a gateway's 502/504, no node answered), in plain words. */
export const UNREACHABLE = "Can't reach Sylence right now. Check your connection, then try again.";
/** The node's 404 for the workspace, in plain words. */
export const NOT_AVAILABLE = "This workspace isn't available. It may have been deleted, or you may no longer have access.";

/** A short sentence for an error, for the popup: the node's own text is for the logs ({@link detail}). */
export function describe(e: unknown): string {
  if (isTransient(e)) return UNREACHABLE;
  if (e instanceof LoginRequired) return "Your session ended. Sign in again.";
  if (e instanceof NotFound) return NOT_AVAILABLE;
  if (e instanceof AppError) {
    const failure = failureOfError(e);
    if (failure !== UNKNOWN_FAILURE) return explainCode(failure.code);
    const message = (e.fields as { message?: unknown }).message;
    return typeof message === "string" ? message : e.appCode;
  }
  if (e instanceof Error) {
    if (/412|CONFIRM_REQUIRED/.test(e.message)) return "This needs your passkey: do it on the Sylence page.";
    return e.message;
  }
  return String(e);
}

/** An error as the node or the browser worded it, for the logs. */
export function detail(e: unknown): string {
  if (e instanceof AppError) return `${e.appCode}: ${e.message}`;
  if (e instanceof CalimeroError) return e.message.includes(e.code) ? e.message : `${e.status} ${e.code}: ${e.message}`;
  if (e instanceof Error) return e.message;
  return String(e);
}
