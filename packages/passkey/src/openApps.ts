/**
 * One approval for Hyperfeed and its apps
 * ([Sessions that open other apps](https://calimero-network.github.io/core/protocol/identities/#sessions-that-open-other-apps)).
 *
 * Signing in to Hyperfeed asks the passkey to approve the apps that session
 * may open. An app opened signed out makes a request of its own on the node
 * ({@link askToBeOpened}) and goes to Hyperfeed with it; Hyperfeed answers it
 * ({@link openAsked}) and sends the tab back with a session only that app can
 * read. Whatever a node or an account cannot do ends in the app's own prompt.
 */
import type { FeedOffer, SessionStore } from "@calimero-apps/connect";
import { CalimeroError, fromB64url, type CalimeroClient, type PasskeyProvider } from "@calimero-network/mero-js";

import { FEED_PARAM, keepAccountPageAsk, type AccountPageClient } from "./accountPage";

/** A node that knows no `opens` yet, or a cluster not all of whose nodes do: sign in without. */
function cannotOpen(error: unknown): boolean {
  return error instanceof CalimeroError && (error.status === 400 || error.status === 409);
}

/** How long an app waits for the node before it goes to Hyperfeed without a request. */
const ASK_TIMEOUT_MS = 4000;

type Begun = {
  challengeId: string;
  options: { challenge: string; rpId?: string };
};

/**
 * Sign in as `client.signIn` does, the passkey approving with it the packages
 * the session may open. `null` where the node takes no such sign-in: nothing
 * was asked of the person, so the caller signs in the usual way.
 */
export async function signInOpening(
  client: CalimeroClient,
  passkey: PasskeyProvider,
  opens: readonly string[],
  signal?: AbortSignal,
): Promise<{ accountId: string } | null> {
  // Only a session bound to this browser's key opens apps.
  const holder = client.transport.holder;
  if (!opens.length || !holder) return null;
  let begun: Begun;
  try {
    const body = {
      origin: window.location.origin,
      holderKey: await holder.publicKey(),
      opens,
    };
    begun = (await client.auth.loginBegin(body as Parameters<typeof client.auth.loginBegin>[0])) as unknown as Begun;
  } catch (e) {
    if (cannotOpen(e)) return null;
    throw e;
  }
  const { challenge, rpId = "" } = begun.options;
  const assertion = await passkey.get(fromB64url(challenge), rpId, undefined, ...(signal ? [{ signal }] : []));
  const session = await client.auth.loginFinish({
    challengeId: begun.challengeId,
    assertion,
  });
  client.useSession(session);
  return { accountId: session.accountId };
}

/** A request on the node's account page, which nothing opens here; `null` where the node refuses it, or hangs. */
export async function askNode(
  client: AccountPageClient | null,
  request: Parameters<NonNullable<AccountPageClient["openAccountPage"]>>[0],
): Promise<{ requestId: string } | null> {
  try {
    const asking = client?.openAccountPage?.(request, { navigate: () => {} });
    // A node that hangs must not keep the person on an empty page.
    const made = await Promise.race([asking, new Promise<undefined>((late) => setTimeout(late, ASK_TIMEOUT_MS))]);
    return made ?? null;
  } catch {
    return null;
  }
}

/**
 * From an app opened signed out: a request for Hyperfeed to open it, answered
 * at `returnTo` with a session sealed to this tab. `null` where this node has
 * no such request; the app then asks for the passkey itself.
 */
export async function askToBeOpened(client: AccountPageClient, pkg: string, returnTo: URL): Promise<string | null> {
  const { hash } = returnTo;
  const page = new URL(returnTo);
  page.hash = "";
  const made = await askNode(client, { package: pkg, returnTo: page.href, mode: "signIn" });
  if (!made) return null;
  try {
    keepAccountPageAsk({
      requestId: made.requestId,
      hash,
      invite: null,
      join: false,
      name: "",
      nameInOrg: false,
    });
    return made.requestId;
  } catch {
    return null;
  }
}

/**
 * From Hyperfeed, signed in: open the app that made `request`. Answers where
 * to go, on `origin` alone, or `null` when this session may not open it (it
 * was opened without that approval, or it was turned off). `feed` goes with it,
 * for the app to connect to.
 */
export async function openAsked(client: CalimeroClient, request: string, origin: string, feed: FeedOffer | null = null): Promise<string | null> {
  const holder = client.transport.holder;
  if (!client.session || !holder) return null;
  try {
    // A token past its hour is swapped here, not refused with the request.
    const { refreshToken } = await client.transport.refresh();
    const { redirect } = await client.transport.json<{ redirect: string }>("POST", `account/requests/${encodeURIComponent(request)}/open`, {
      body: { refreshToken, holderProof: await holder.prove(refreshToken) },
    });
    const to = new URL(redirect);
    if (to.origin !== origin) return null;
    return feed ? `${redirect}${to.hash ? "&" : "#"}${FEED_PARAM}=${encodeURIComponent(JSON.stringify(feed))}` : redirect;
  } catch {
    return null;
  }
}

/** This session opens no app from now on: the next sign-in may approve them again. */
export async function stopOpening(client: CalimeroClient, sessions: SessionStore | null = null): Promise<void> {
  const holder = client.transport.holder;
  if (!client.session || !holder) return;
  const swap = async () => {
    // Another tab may have swapped the token this one holds: a token used twice ends the session.
    if (sessions) sessions.adopt(client);
    const { refreshToken } = client.session!;
    const body = {
      refreshToken,
      holderProof: await holder.prove(refreshToken),
      opens: [] as string[],
    };
    client.useSession(await client.auth.refresh(body as Parameters<typeof client.auth.refresh>[0]));
  };
  await (sessions ? sessions.inTurn(swap) : swap());
}
