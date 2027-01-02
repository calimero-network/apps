import { useMemo } from "react";
import { targetKey } from "@calimero-apps/connect";
import { createSessionContext, type SessionValue } from "@calimero-apps/passkey";

import { bindScope } from "./lib/workspaceStore";
import { APP_PACKAGE, defaultDeps, useSession } from "./session";

/** The package production instances are created from (`[package.metadata.calimero]`). */
export { APP_PACKAGE };
export type { SignedIn } from "@calimero-apps/passkey";

/** The remembered workspace is per cluster and per account: switched during render, before any screen reads it. */
function useWorkspaceScope({ api: { session } }: SessionValue) {
  const scope = session.status === "signed-in" ? `${targetKey(session.target)}:${session.accountId}` : null;
  useMemo(() => bindScope(scope), [scope]);
}

/** One connection (local nodes in dev, the Cloud cluster in production), shared with every screen. */
export const { SessionProvider, useSessionApi, useMaybeSignedIn, useSignedIn } = createSessionContext({
  appPackage: APP_PACKAGE,
  defaultDeps,
  useSession,
  useOnSession: useWorkspaceScope,
});
