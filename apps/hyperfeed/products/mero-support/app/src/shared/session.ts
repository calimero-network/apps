// Where the console and the widget connect, through @calimero-apps/connect: the local
// `merod local` nodes under `vite`, Calimero Cloud in a production build, the serving cluster on
// a page it serves. Binds the node shield (the attested node, @calimero-apps/passkey) for the
// page's life, and keeps an agent's session per app and per target (SessionStore).

import { browserPasskey, type CalimeroClient } from "@calimero-network/mero-js";
import { SessionStore, connectTarget, createClient, type Target } from "@calimero-apps/connect";
import { describeTarget, type SessionDeps } from "@calimero-apps/passkey";
import { bindNodeShield } from "@calimero-apps/passkey/nodeShield";

/** The app's name in stored keys. */
export const APP = "mero-support";
export const PACKAGE = "com.calimero.mero-support";

export const defaultDeps: SessionDeps = {
  env: import.meta.env,
  makeClient: (target) => createClient(target),
  passkey: browserPasskey,
};

export interface Connection {
  client: CalimeroClient;
  target: Target;
  /** The agent's stored session; a visitor's page leaves it unused. */
  sessions: SessionStore;
  /** A stored session was put on the client. */
  restored: boolean;
}

/** Resolve the target, build the client, show the shield, and restore a stored session. */
export async function connect(deps: SessionDeps = defaultDeps): Promise<Connection> {
  const target = await connectTarget(deps.env, { servedNodes: deps.servedNodes, app: APP, package: PACKAGE });
  const client = await deps.makeClient(target);
  // The page keeps the shield for its life, signed in or out, so nothing unbinds it.
  bindNodeShield(client, describeTarget(target), target.kind === "local");
  const sessions = new SessionStore(APP, target, deps.storage);
  return { client, target, sessions, restored: sessions.restore(client) };
}

/**
 * The widget's client: the same target, but never an agent's stored session (a visitor signs
 * with its own key), and no floating shield over the small messenger.
 */
export async function connectVisitor(deps: SessionDeps = defaultDeps): Promise<CalimeroClient> {
  const target = await connectTarget(deps.env, { servedNodes: deps.servedNodes, app: APP, package: PACKAGE });
  return deps.makeClient(target);
}
