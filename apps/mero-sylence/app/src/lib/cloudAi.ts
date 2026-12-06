/**
 * Turning on Cloud AI for a workspace: its organization approves the hosts
 * Private Inference (the app the workspace creates for Cloud AI, `uses`
 * `inference`) may send requests to. Until it does, every Cloud AI request is
 * refused ("not approved").
 *
 * The owner or an admin approves it on the node's consent page (`kind:
 * "outbound"`, the organization's scope, Private Inference's package with no
 * prefixes: every host its release declares). The page is a full-page
 * redirect: what was asked is kept in `sessionStorage`, and on return
 * {@link finishCloudAiConsent} reads the node's decision, never the URL's.
 *
 * A node that lets an app's frontend ask only about its own package refuses
 * the request (`403`); {@link CloudAiNeedsUpdate} says so.
 */
import type { CalimeroClient, ConsentRequest, ConsentStarted } from "@calimero-network/mero-js";
import { confirmConsentHandoff } from "@calimero-apps/passkey";

import { PRODUCT } from "../session";

/** The package Cloud AI runs through, as the release's `uses` names it. */
export const INFERENCE_PACKAGE = "com.calimero.private-inference";

/** Where the intent waits while the person is on the consent page (this tab only). */
export const CLOUD_AI_CONSENT_KEY = "sylence:cloud-ai-consent";

type KV = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** What this tab sent the person to approve. */
export interface CloudAiIntent {
  org: string;
  /** The page's `#/…` route, put back on return. */
  route?: string;
}

function session(): KV | undefined {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
}

function keep(intent: CloudAiIntent, storage: KV | undefined): void {
  try {
    storage?.setItem(CLOUD_AI_CONSENT_KEY, JSON.stringify(intent));
  } catch {
    /* no session storage: nothing to finish on return */
  }
}

function forget(storage: KV | undefined): void {
  try {
    storage?.removeItem(CLOUD_AI_CONSENT_KEY);
  } catch {
    /* nothing kept */
  }
}

/** The Cloud AI approval this tab is waiting for, if any. */
export function cloudAiIntent(storage: Pick<Storage, "getItem"> | undefined = session()): CloudAiIntent | null {
  try {
    const raw = storage?.getItem(CLOUD_AI_CONSENT_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<CloudAiIntent> | null;
    if (!v || typeof v.org !== "string" || !v.org) return null;
    return { org: v.org, ...(typeof v.route === "string" && v.route.startsWith("#/") ? { route: v.route } : {}) };
  } catch {
    return null;
  }
}

/** The node refused to let Sylence ask for Cloud AI's approval: the cluster needs a newer Calimero. */
export class CloudAiNeedsUpdate extends Error {
  constructor() {
    super("Turning on Cloud AI from Sylence needs this cluster's next Calimero update.");
    this.name = "CloudAiNeedsUpdate";
  }
}

function refusedOtherPackage(e: unknown): boolean {
  const err = (e ?? {}) as { status?: unknown; message?: unknown };
  const message = typeof err.message === "string" ? err.message : "";
  return err.status === 403 && /its own package/i.test(message);
}

/** The request the consent page answers: the organization approves every host Private Inference declares. */
export function cloudAiRequest(org: string, returnTo: string): ConsentRequest {
  return { kind: "outbound", scope: { org }, subject: { package: INFERENCE_PACKAGE }, returnTo } as ConsentRequest;
}

export interface TurnOnOptions {
  /** Shows the node's code before leaving; `false` to stay. Default: the shared handoff dialog. */
  confirm?: (started: ConsentStarted) => boolean | Promise<boolean>;
  storage?: KV;
  /** Where the consent page sends the person back (default: this page without its `#` route, which core refuses). */
  returnTo?: string;
}

/**
 * Sends the owner (or an admin) of `org` to the node's consent page to turn on
 * Cloud AI for its workspaces. `consent`: the page is unloading; `stayed`: they
 * chose not to go. Throws {@link CloudAiNeedsUpdate} where the node does not
 * take the request yet.
 */
export async function turnOnCloudAi(
  client: Pick<CalimeroClient, "openConsentPage">,
  org: string,
  options: TurnOnOptions = {},
): Promise<"consent" | "stayed"> {
  const storage = options.storage ?? session();
  const hash = globalThis.location?.hash ?? "";
  keep({ org, ...(hash.startsWith("#/") ? { route: hash } : {}) }, storage);
  const returnTo = options.returnTo ?? `${window.location.origin}${window.location.pathname}`;
  const confirm =
    options.confirm ??
    ((started: ConsentStarted) => confirmConsentHandoff({ code: started.code ?? "", appName: PRODUCT, action: "Turn on Cloud AI for this workspace" }));
  let went = false;
  try {
    await client.openConsentPage(cloudAiRequest(org, returnTo), { confirm: async (s) => (went = await confirm(s)) });
  } catch (e) {
    forget(storage);
    if (refusedOtherPackage(e)) throw new CloudAiNeedsUpdate();
    throw e;
  }
  if (!went) {
    forget(storage);
    return "stayed";
  }
  return "consent";
}

/**
 * Back from the consent page in this tab (it came back without a route): puts
 * the route it left from back. Run before the app reads its route.
 */
export function resumeCloudAiConsentRoute(
  storage: Pick<Storage, "getItem"> | undefined = session(),
  location: Pick<Location, "hash"> = window.location,
): void {
  const route = cloudAiIntent(storage)?.route;
  if (route && !location.hash.startsWith("#/")) location.hash = route;
}

/** What came of turning on Cloud AI. */
export interface CloudAiReturn {
  approved: boolean;
  message: string;
}

const finishing = new WeakMap<object, Promise<CloudAiReturn | null>>();

/**
 * On load, after the consent page: the node's decision on the Cloud AI
 * approval this tab sent, `null` when it sent none. Asked once per client.
 */
export function finishCloudAiConsent(
  client: Pick<CalimeroClient, "resumeConsent">,
  storage: KV | undefined = session(),
): Promise<CloudAiReturn | null> {
  const known = finishing.get(client);
  if (known) return known;
  const run = (async (): Promise<CloudAiReturn | null> => {
    if (!cloudAiIntent(storage)) return null;
    let result: { kind?: string; status?: string } | null;
    try {
      result = (await client.resumeConsent()) as typeof result;
    } catch {
      forget(storage);
      return { approved: false, message: "This approval did not come from a request made here. Cloud AI was not turned on." };
    }
    forget(storage);
    if (!result || result.kind !== "outbound") return null;
    if (result.status !== "approved") return { approved: false, message: "Not approved. Cloud AI stays off for this workspace." };
    return { approved: true, message: "Cloud AI is on for this workspace. Analyze again to use it." };
  })();
  finishing.set(client, run);
  return run;
}
