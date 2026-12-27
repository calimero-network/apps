import {
  AppError,
  CalimeroClient,
  CalimeroError,
  ConfirmCancelled,
  ConfirmPromptBlocked,
  DirectoryError,
  LoginRequired,
  PasskeySiteRefused,
  SignUpRefused,
  TrapError,
  UnavailableError,
  browserSessionHolder,
  type CalimeroSession,
} from "@calimero-network/mero-js";

import { describeInviteRefusal, inviteRefusal } from "./invite";
import { SIGN_UP_CLOSED, SIGN_UP_INVITE_ONLY, signUpNotice, type SignUpAccess } from "./signUp";
import { policyFor, targetKey, type Target } from "./target";

export interface ClientOptions {
  /** Fetch for the directory, attestation and sealed requests (tests). */
  fetch?: typeof fetch;
}

/**
 * A `CalimeroClient` for `target`: the local nodes, failing over in order, or
 * the cloud cluster through the node directory, failing over across the nodes
 * it lists. Every node is attested under {@link policyFor} before anything is
 * sent to it.
 */
export async function createClient(target: Target, options: ClientOptions = {}): Promise<CalimeroClient> {
  const client = await connectClient(target, options);
  // The node's account page hands its session to this browser's own key, and
  // every later load refreshes the session with that key.
  if (target.kind === "cloud") client.useHolder(browserSessionHolder());
  return client;
}

async function connectClient(target: Target, options: ClientOptions): Promise<CalimeroClient> {
  const policy = policyFor(target);
  const fetcher = options.fetch ? { fetch: options.fetch } : {};
  if (target.kind === "local") {
    const [baseUrl, ...nodes] = target.nodes;
    if (!baseUrl) throw new Error("a local target needs at least one node");
    return new CalimeroClient({ baseUrl, nodes, policy, ...fetcher });
  }
  if (target.nodes && target.nodes.length > 0) {
    // Served by the cluster: its own list, same failover, no directory.
    const [baseUrl, ...nodes] = target.nodes;
    return new CalimeroClient({ baseUrl: baseUrl as string, nodes, policy, ...fetcher });
  }
  return CalimeroClient.connect({
    cluster: target.cluster,
    policy,
    ...(target.zone ? { zone: target.zone } : {}),
    ...(target.directory ? { directory: target.directory } : {}),
    ...fetcher,
  });
}

/** What {@link SessionStore.keep} follows of a client's transport. */
interface Refreshing {
  useSession(session: CalimeroSession): void;
  refresh(): Promise<CalimeroSession>;
}
/** A session another tab made is taken as it is only with this long left. */
const LEFT_SECS = 30;

/** The `Storage` methods the session store uses (`localStorage` in a browser). */
export type KeyValueStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function isSession(value: unknown): value is CalimeroSession {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.accountId === "string" &&
    typeof v.sessionToken === "string" &&
    typeof v.refreshToken === "string" &&
    typeof v.expiresAt === "number"
  );
}

/**
 * The signed-in session, kept per app and per target, so a dev session never
 * reaches a cloud cluster and two apps on one origin do not share one.
 *
 * The refresh token is single-use: the client swaps it on a `401`, and the
 * node ends the session of a token used twice, with every app it opened. So
 * {@link SessionStore.keep} a client's session: the stored copy follows each
 * swap, and the app's tabs take turns and share it.
 */
export class SessionStore {
  readonly key: string;
  private last: string | null = null;

  constructor(
    app: string,
    target: Target,
    private readonly storage: KeyValueStorage | undefined = globalThis.localStorage,
  ) {
    this.key = `calimero-session:${app}:${targetKey(target)}`;
  }

  load(): CalimeroSession | null {
    try {
      const raw = this.storage?.getItem(this.key) ?? null;
      if (raw === null) return null;
      const parsed: unknown = JSON.parse(raw);
      if (!isSession(parsed)) {
        this.clear();
        return null;
      }
      this.last = raw;
      return parsed;
    } catch {
      return null;
    }
  }

  save(session: CalimeroSession): void {
    const raw = JSON.stringify(session);
    if (raw === this.last) return;
    this.last = raw;
    try {
      this.storage?.setItem(this.key, raw);
    } catch {
      // Storage full or blocked (private mode): the session lives for this page only.
    }
  }

  clear(): void {
    this.last = null;
    try {
      this.storage?.removeItem(this.key);
    } catch {
      /* nothing stored */
    }
  }

  /** Stores the client's session if it has one and it changed. */
  sync(client: Pick<CalimeroClient, "session">): void {
    const session = client.session;
    if (session) this.save(session);
  }

  /**
   * Keeps the stored copy current from here on: every session `client` takes
   * is stored, and a refresh first takes the one another tab made.
   */
  keep(client: Pick<CalimeroClient, "session"> & { transport?: Refreshing }): void {
    const transport = client.transport;
    if (!transport || typeof transport.refresh !== "function") return;
    const use = transport.useSession.bind(transport);
    const refresh = transport.refresh.bind(transport);
    let swapping = false;
    transport.useSession = (session) => {
      use(session);
      // Signed out meanwhile, here or in another tab: the swapped session is not kept.
      if (swapping && this.stored() === null) return;
      this.save(session);
    };
    const swap = async (): Promise<CalimeroSession> => {
      const taken = this.adopt(client, use);
      if (taken) return taken;
      swapping = true;
      try {
        return await refresh();
      } finally {
        swapping = false;
      }
    };
    let pending: Promise<CalimeroSession> | undefined;
    transport.refresh = () => {
      if (pending) return pending;
      const mine = this.inTurn(swap);
      pending = mine;
      const done = () => void (pending = undefined);
      mine.then(done, done);
      return mine;
    };
  }

  private stored(): string | null {
    try {
      return this.storage?.getItem(this.key) ?? null;
    } catch {
      return null;
    }
  }

  /** Runs `swap` while no other tab of this app swaps the session's token. */
  inTurn<T>(swap: () => Promise<T>): Promise<T> {
    const locks = globalThis.navigator?.locks;
    return locks ? (locks.request(this.key, swap) as Promise<T>) : swap();
  }

  /** Gives `client` the session another tab swapped its token for; answers it while it still lasts. */
  adopt(
    client: Pick<CalimeroClient, "session"> & Partial<Pick<CalimeroClient, "useSession">>,
    use: (session: CalimeroSession) => void = (s) => client.useSession?.(s),
  ): CalimeroSession | null {
    const held = client.session;
    const kept = this.load();
    if (!held || !kept || kept.accountId !== held.accountId) return null;
    const lasts = kept.expiresAt - Date.now() / 1000 > LEFT_SECS;
    if (kept.refreshToken === held.refreshToken && !(lasts && kept.expiresAt > held.expiresAt)) return null;
    use(kept);
    return lasts ? kept : null;
  }

  /** Puts a stored session on `client`; `true` when there was one. */
  restore(client: Pick<CalimeroClient, "useSession">): boolean {
    const session = this.load();
    if (!session) return false;
    client.useSession(session);
    return true;
  }
}

/**
 * A passkey prompt the browser or a password manager blocked: another prompt,
 * or a password manager's popup, still open (mero-js's `ConfirmPromptBlocked`).
 * Not a cancel: the person did not choose it, and can clear it.
 */
export const PROMPT_BLOCKED_MESSAGE =
  "The passkey prompt was blocked: another passkey prompt or a password manager's popup is still open. " +
  "Finish or close it, then try again.";

/** A create refused because this cluster offers no deployment of the app the account may create from. */
export const DEPLOY_NOT_GRANTED_MESSAGE = "This app isn't available on this cluster yet. Ask the app's developer.";

/** A create the node refused because the account may not install apps and no deployment offers this one (`403 DEPLOY_NOT_GRANTED`). */
export function isDeployNotGranted(error: unknown): boolean {
  return error instanceof CalimeroError && error.code === "DEPLOY_NOT_GRANTED";
}

/** A one-line, user-facing account of a failed request. */
export function describeError(error: unknown): string {
  if (error instanceof AppError) {
    const fields = Object.keys(error.fields).length ? ` ${JSON.stringify(error.fields)}` : "";
    return `${error.appCode}${fields}`;
  }
  if (error instanceof TrapError) return `the app aborted the call (${error.kind || "trap"})`;
  if (error instanceof LoginRequired) return "Sign in first.";
  if (error instanceof ConfirmCancelled) return "The passkey prompt was cancelled.";
  if (error instanceof ConfirmPromptBlocked) return PROMPT_BLOCKED_MESSAGE;
  if (error instanceof UnavailableError) return "The cluster is unavailable; try again shortly.";
  if (error instanceof DirectoryError) return `No node of the cluster could be found: ${error.message}`;
  if (isDeployNotGranted(error)) return DEPLOY_NOT_GRANTED_MESSAGE;
  if (error instanceof CalimeroError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

/** The first sentence of every answer to a passkey the cluster has no account for. */
export const PASSKEY_UNKNOWN_LEAD = "This passkey's account doesn't exist on this server.";

/**
 * What a person is told when the cluster has no account for the passkey they
 * used and its sign-up policy is not known.
 */
export const PASSKEY_UNKNOWN_HERE_MESSAGE = `${PASSKEY_UNKNOWN_LEAD} You can create a new account below, or sign in with a passkey you made here.`;

/** The same, on a cluster that lets this page create an account (the panel's own create button is the way on). */
export const PASSKEY_UNKNOWN_SIGN_UP_MESSAGE = `${PASSKEY_UNKNOWN_LEAD} You can create a new account below.`;

/** A passkey made on another app's own page, before accounts were made on the node's. */
export const PASSKEY_SITE_MESSAGE =
  "This passkey was made inside another app and works only there. Create an account here, or sign in with another passkey.";

/** The node's own words in a refusal, without mero-js's `"{status} {code}: "` prefix. */
function nodeMessage(error: CalimeroError): string {
  const prefix = `${error.status} ${error.code}: `;
  return error.message.startsWith(prefix) ? error.message.slice(prefix.length) : error.message;
}

/**
 * A sign-in with a passkey the cluster has no account for (made on another
 * cluster, or before this one was recreated; every cluster shares one rp id,
 * so the browser offers it anyway): `401 UNAUTHENTICATED "unknown passkey"`,
 * or, from core's `PASSKEY_UNKNOWN_HERE` on, that code (mero-js's
 * `PasskeyUnknownHere`).
 */
export function isPasskeyUnknownHere(error: unknown): boolean {
  if (!(error instanceof CalimeroError)) return false;
  if (error.code === "PASSKEY_UNKNOWN_HERE" || error.name === "PasskeyUnknownHere") return true;
  return error instanceof LoginRequired && nodeMessage(error) === "unknown passkey";
}

/** `403 SIGN_UP_REFUSED`, by its reason, in the same words as the policy. */
function describeSignUpRefused(error: SignUpRefused): string {
  switch (error.reason) {
    case "invite-only":
      return SIGN_UP_INVITE_ONLY;
    case "closed":
      return SIGN_UP_CLOSED;
    default: {
      // The invite's own refusal, also in core's newer words ({@link inviteRefusal}).
      const refusal = inviteRefusal(error);
      if (refusal) return describeInviteRefusal(refusal);
      return `This cluster refused the sign-up: ${nodeMessage(error) || "no reason given"}`;
    }
  }
}

/**
 * {@link describeError} for a failed sign-in or sign-up (`signIn`/`signUp`).
 * The person is not signed in yet, so "Sign in first." says nothing: the node's
 * `401` there is about the passkey, and its reason is what helps.
 *
 * `access` is what the cluster's sign-up policy lets this page do
 * (`signUpAccess`): a passkey unknown here is then answered with the way in
 * (create an account here, or why that is not possible). Without it, or
 * `unknown`, the general wording. A refused sign-up (`SignUpRefused`) says
 * why in the same words.
 */
export function describeSignInError(error: unknown, access: SignUpAccess = "unknown"): string {
  if (isPasskeyUnknownHere(error)) {
    if (access === "allowed") return PASSKEY_UNKNOWN_SIGN_UP_MESSAGE;
    const notice = signUpNotice(access);
    return notice ? `${PASSKEY_UNKNOWN_LEAD} ${notice}` : PASSKEY_UNKNOWN_HERE_MESSAGE;
  }
  if (error instanceof SignUpRefused) return describeSignUpRefused(error);
  if (error instanceof PasskeySiteRefused) return PASSKEY_SITE_MESSAGE;
  if (error instanceof LoginRequired) {
    return `The cluster refused this passkey: ${nodeMessage(error) || "no reason given"}`;
  }
  return describeError(error);
}
