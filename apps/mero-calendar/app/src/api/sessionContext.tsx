import { useEffect, useMemo } from "react";
import { targetKey } from "@calimero-apps/connect";
import { createSessionContext, type SessionValue, type SignedIn as SharedSignedIn } from "@calimero-apps/passkey";

import { PACKAGE } from "./calendar";
import { setAccountId } from "./identity";
import { defaultDeps, useSession, type SessionDeps } from "./session";
import { invites, noteJoinedAtSignUp } from "./teams";

// A sign-up from a page holding the invite joined its org in that step:
// nothing is left to redeem; `InvitationPrompt` opens what the link named.
const SIGN_UP = { invites, onJoinedAtSignUp: noteJoinedAtSignUp };

function useAccountId({ api: { session } }: SessionValue) {
  const account = session.status === "signed-in" ? session.accountId : "";
  useEffect(() => setAccountId(account), [account]);
}

/** One connection (local nodes in dev, the Cloud cluster in production), shared with every screen. */
const context = createSessionContext({
  appPackage: PACKAGE,
  defaultDeps,
  useSession: (deps: SessionDeps) => useSession(deps, SIGN_UP),
  useOnSession: useAccountId,
});

export const { SessionProvider, useSessionApi } = context;

/** What a signed-in screen needs. */
export interface SignedIn extends SharedSignedIn {
  /** Keys what this browser remembers per cluster (last visit, names). */
  targetKey: string;
}

/** The signed-in session; only under the route guard, which renders nothing until there is one. */
export function useSignedIn(): SignedIn {
  const signedIn = context.useSignedIn();
  return useMemo(() => ({ ...signedIn, targetKey: targetKey(signedIn.target) }), [signedIn]);
}
