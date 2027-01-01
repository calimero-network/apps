import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  browserPasskey,
  LoginRequired,
  type CalimeroClient,
  type PasskeyProvider,
  type SignUpPolicy,
} from "@calimero-network/mero-js";
import {
  SessionStore,
  createClient,
  NotServedError,
  connectTarget,
  describeError,
  forgetFeeds,
  inviteRefusal,
  readSignUpPolicy,
  signUpAccess,
  type ConnectEnv,
  type InviteRefusal,
  type InviteStore,
  type PendingInvite,
  type SignUpAccess,
  type KeyValueStorage,
  type Target,
} from "@calimero-apps/connect";
import { isPasskeyCancel, type SignUpFlow, type SignUpStage } from "./signUpFlow";
import { watchUpgrades } from "./upgrade";
import { bindNodeShield } from "./NodeShield";
import { passkeyAppName, passkeyCluster, passkeyName } from "./passkeyName";
import { signsUpOnNode } from "./accountPage";
import { leave, SIGN_OUT_FAILED } from "./leaving";
import {
  describeCeremonyFailure,
  knownAccountHere,
  noAccountHereAfter,
  passkeyHere,
  passkeyUnknownAfter,
  resumeSignUpHere,
  signInHere,
  signUpFlowHere,
  signUpHere,
  type CeremonyFailure,
  type JoinedAtSignUp,
} from "./ceremony";

import { describeInviteRefused, type InviteRefused } from "./inviteRefused";


/** How long a sign-up pressed before the policy lands waits for the read. */
export const POLICY_READ_TIMEOUT_MS = 3000;

/**
 * How long a restored session waits, still `connecting`, for the node to
 * confirm it (`GET /auth/me`) before the page shows it signed in anyway.
 */
export const RESTORE_CHECK_TIMEOUT_MS = 5000;

export { accountHintKey, knownPasskeysKey, type JoinedAtSignUp } from "./ceremony";
export { describeInviteRefused, type InviteRefused } from "./inviteRefused";

export type Session =
  | { status: "connecting" }
  | { status: "unconfigured"; message: string }
  /**
   * A copy of the app no cluster serves (its listing page, e.g. a static host
   * built without `VITE_CALIMERO_CLUSTER`): the app shows `<AppListing>`,
   * which opens the copy Calimero Cloud serves. `package` is the one the app
   * passed; `message` says why there is nothing to connect to.
   */
  | { status: "listing"; console: string; message: string; package?: string }
  | { status: "signed-out"; client: CalimeroClient; target: Target }
  | { status: "signed-in"; client: CalimeroClient; target: Target; accountId: string };

/** What the hook is built from: the real ones in the app, fakes in tests. */
export interface SessionDeps {
  env: ConnectEnv;
  makeClient: (target: Target) => Promise<CalimeroClient>;
  passkey: () => PasskeyProvider;
  storage?: KeyValueStorage;
  /** The cluster's node list when this page is served by it (production). */
  servedNodes?: () => Promise<string[] | null>;
}

/**
 * The real deps for a build's environment. Call it once at module level
 * (`passkeyDeps(import.meta.env)`): the hook reconnects when its deps change.
 */
export function passkeyDeps(env: ConnectEnv): SessionDeps {
  return { env, makeClient: (target) => createClient(target), passkey: browserPasskey };
}


/** What a sign-up takes beyond the account's name. */
export interface PasskeySignUpOptions {
  /** The person's label for the new passkey ("Work laptop"); client-side only. */
  passkeyLabel?: string;
}

export interface SessionApi {
  session: Session;
  /** The sessions kept for this app on this target. */
  store: SessionStore | null;
  error: string | null;
  busy: boolean;
  /** The environment the target was resolved from: where instances come from (`appSource`). */
  env: ConnectEnv;
  /** The passkey every ceremony and step-up uses. */
  passkey: () => PasskeyProvider;
  /** Sign in with a passkey the person already has on this cluster (made in the console or any app on it). */
  signIn(): Promise<void>;
  /**
   * Create an account with a new passkey. The name is optional and is the
   * account's. `passkeyLabel` names only the passkey in a password manager
   * and is never sent. On a cluster that requires an invite, the page's
   * invite token goes with it.
   */
  signUp(name?: string, options?: PasskeySignUpOptions): Promise<void>;
  /**
   * Whether this page may create an account on the cluster, from its sign-up
   * policy (read once the client connects) and the page's invite token:
   * `unknown` until read, or when the node cannot say. Optional, so a session
   * an app or a test builds itself still fits; missing reads as `unknown`.
   */
  signUpAccess?: SignUpAccess;
  /** The last sign-in failed because the cluster has no account for that passkey. */
  passkeyUnknown?: boolean;
  /**
   * The name a passkey made at sign-up with `label` is listed under in a
   * password manager (`Work laptop · Sylence (eu-shared-1 · 3f2a)`, `Sylence
   * (eu-shared-1 · 3f2a)` without one), `null` before the cluster is known.
   */
  passkeyName?(label: string): string | null;
  /**
   * The last sign-in found no account here: the cluster did not know the
   * passkey, or the browser prompt closed without one chosen (a browser with
   * no passkey for this cluster shows nothing to pick, and the person can
   * only close it). Creating an account is the way on.
   */
  noAccountHere?: boolean;
  /** Where a sign-up is ({@link SignUpStage}), `null` when none runs. */
  stage?: SignUpStage | null;
  /** Starts a sign-up's second prompt, once it is at `approve` (the browser refused to show it right away). */
  approve?(): void;
  /** Gives up a sign-up waiting at `approve`: no account is made. Quiet. */
  cancelSignUp?(): void;
  /** A sign-up opens the node's own page ({@link signsUpOnNode}): there is no passkey to label here, and no prompt. */
  signsUpOnNode?: boolean;
  /** Whether the page holds an invite token. */
  hasInvite?: boolean;
  /** This browser has signed in to an account on this cluster before (a hint kept in storage). */
  knownAccount?: boolean;
  /** The invite token a sign-up from this page spent to join, once it has. */
  joinedInvite?: string | null;
  /**
   * The page's invite was refused at a sign-up (unknown, used up, expired,
   * its org gone): the token is no longer sent, and a sign-up now creates the
   * account without it. `null` until that happens.
   */
  inviteRefused?: InviteRefused | null;
  signOut(): Promise<void>;
}

export { isPasskeyCancel };

/** What the app says about itself, beside its name. */
export interface PasskeySessionOptions {
  /**
   * The app's package id: where a production build that names no cluster, on
   * a page no cluster serves, asks the directory where the app runs
   * (`connectTarget`).
   */
  package?: string;
  /**
   * The invite token this page holds (captured from `?invite=`), if any. On a
   * cluster whose sign-up policy is `invite` it is what lets a new person
   * create an account, and it goes with the sign-up there.
   *
   * With `onJoinedAtSignUp`, the token goes with every sign-up the policy
   * lets it (an `open` cluster too): the new account joins the invite's
   * organization in that one step, as "Create your account and join" says.
   */
  invite?: () => string | null;
  /**
   * The app's pending-invite store (`createInviteStore` in
   * `@calimero-apps/connect`). With it, `invite` defaults to its token, and
   * the hook binds it to the cluster it connects to, drops it on sign-out and
   * when another account signs in, drops it when a sign-up refuses it, and
   * after a sign-up joined with it (handing `onJoinedAtSignUp` the whole
   * pending invite first).
   */
  invites?: InviteStore;
  /**
   * Called when a sign-up was refused because of its invite (unknown, used
   * up, expired, its org gone). The hook stops sending that token either
   * way; an app without `invites` drops its own copy here.
   */
  onInviteRefused?: (refused: InviteRefused) => void;
  /**
   * Called once a sign-up made with the page's invite has joined its
   * organization, before the session is signed in, with the whole pending
   * invite (`invites`' record; `null` without a store): the app opens what
   * the link pointed at. Nothing is left to redeem (redeeming again would
   * spend another use): the hook drops the store's invite after this call,
   * and an app without a store drops its own here. Without it, the token
   * goes with a sign-up only where the cluster requires one, and the app
   * redeems it after.
   */
  onJoinedAtSignUp?: (joined: JoinedAtSignUp, pending: PendingInvite | null) => void;
  /**
   * When a sign-up joins an organization through its invite, also show the
   * name given at sign-up in that organization (`signUpHere`'s `nameInOrg`).
   * For an app whose people lists read the org's names and that asks for the
   * name once, at sign-up (Calimero Home). Off by default.
   */
  nameJoinedOrg?: boolean;
  /**
   * Whether a sign-up goes through {@link signUpFlow}: its second prompt is
   * asked right away, and waits at `approve` for a click when that ask
   * failed or was refused. On by default; a caller with no button to
   * show turns it off.
   */
  approveWithClick?: boolean;
  /**
   * "A new version is available" ({@link watchUpgrades}): once a session is
   * signed in, its newest release is offered for one instance of `package`
   * this account may upgrade (its owner, or `MANAGE_PACKAGE` in its
   * organization), as a small dismissible card. Never shown to anyone else,
   * nor for publisher- or operator-held upgrades. On by default wherever
   * `package` is given; `false` turns it off.
   */
  upgradePrompt?: boolean;
  /** The app's name in that prompt; by default the page title's first part. */
  appName?: string;
  /**
   * The packages a sign-in here also approves opening in this browser without
   * another prompt ({@link signInOpening}), read at each sign-in: Hyperfeed's
   * own apps. The node opens only those of the same publisher.
   */
  opens?: () => readonly string[];
}

/**
 * Connects to the local nodes (dev) or the Cloud cluster (production: named by
 * the build, else the one serving the page, else the package's primary cluster
 * in the directory), restores a stored session for `app`, and signs in or up
 * with a passkey.
 */
export function usePasskeySession(app: string, deps: SessionDeps, options: PasskeySessionOptions = {}): SessionApi {
  const {
    package: pkg,
    invites,
    onInviteRefused,
    onJoinedAtSignUp,
    nameJoinedOrg = false,
    approveWithClick = true,
    upgradePrompt = true,
    appName,
    opens,
  } = options;
  const opened = useRef(opens);
  opened.current = opens;
  const invite = options.invite ?? invites?.token;
  const [session, setSession] = useState<Session>({ status: "connecting" });
  const [store, setStore] = useState<SessionStore | null>(null);
  // The failed ceremony's error, described at render time so the words follow
  // the sign-up policy even when it is read after the failure.
  const [failure, setFailure] = useState<CeremonyFailure | null>(null);
  const [busy, setBusy] = useState(false);
  /** The sign-up in flight, if any, and what the control shows of it ({@link signUpFlow}). */
  const flowRef = useRef<SignUpFlow | null>(null);
  /** Closes the node's page a sign-up opened. */
  const nodeSignUp = useRef<AbortController | null>(null);
  const [flowView, setFlowView] = useState<{ stage: SignUpStage | null; confirmFailure: { error: unknown } | null }>({
    stage: null,
    confirmFailure: null,
  });
  const [knownAccount, setKnownAccount] = useState(false);
  const [joinedInvite, setJoinedInvite] = useState<string | null>(null);
  const joined = useRef(onJoinedAtSignUp);
  joined.current = onJoinedAtSignUp;
  const hintStorage = deps.storage ?? (globalThis as { localStorage?: KeyValueStorage }).localStorage;
  /** The cluster's sign-up policy: `undefined` until read, `null` when it cannot be. */
  const [policy, setPolicy] = useState<SignUpPolicy | null | undefined>(undefined);
  /** The `/auth/logout` still in flight, which the next ceremony waits for. */
  const loggingOut = useRef<Promise<void> | null>(null);
  /** The policy read in flight, which a sign-up pressed before it lands waits for. */
  const policyRead = useRef<Promise<SignUpPolicy | null | undefined> | null>(null);

  /** A sign-up joined with the page's invite: the app opens what it pointed at, and nothing is left to redeem. */
  const inviteStore = useRef(invites);
  inviteStore.current = invites;
  const joinedWith = useCallback(
    (made: JoinedAtSignUp, pending: PendingInvite | null) => {
      if (!joined.current) return;
      setJoinedInvite(made.invite);
      joined.current(made, pending);
      if (inviteStore.current?.token() === made.invite) inviteStore.current.drop();
    },
    [],
  );

  useEffect(() => {
    let live = true;
    (async () => {
      let target: Target;
      try {
        target = await connectTarget(deps.env, { servedNodes: deps.servedNodes, app, package: pkg });
      } catch (e) {
        if (!live) return;
        setSession(
          e instanceof NotServedError
            ? { status: "listing", console: e.console, message: describeError(e), ...(pkg ? { package: pkg } : {}) }
            : { status: "unconfigured", message: describeError(e) },
        );
        return;
      }
      try {
        const client = await deps.makeClient(target);
        const sessions = new SessionStore(app, target, deps.storage);
        if (!live) return;
        setStore(sessions);
        let made: Awaited<ReturnType<typeof resumeSignUpHere>> = null;
        try {
          made = await resumeSignUpHere(client, target, hintStorage);
        } catch (e) {
          if (live) setFailure({ error: e, during: "sign-up" });
        }
        // Stored before anything else: a page mounted twice restores it.
        if (made) sessions.sync(client);
        sessions.keep(client);
        if (!live) return;
        setKnownAccount(knownAccountHere(target, hintStorage));
        if (made) {
          inviteStore.current?.bind(target);
          if (made.joined) joinedWith(made.joined, inviteStore.current?.pending() ?? null);
          setSession({ status: "signed-in", client, target, accountId: made.accountId });
          return;
        }
        if (!sessions.restore(client) || !client.session) {
          setSession({ status: "signed-out", client, target });
          return;
        }
        // A stored session the cluster no longer knows (recreated, revoked)
        // signs out here, not at the app's first call: one cheap read through
        // the client, which swaps the refresh token if it has to. Only a
        // refusal signs out; a node that is down or slow keeps the session.
        const accountId = client.session.accountId;
        const signedIn = () => setSession({ status: "signed-in", client, target, accountId });
        const timer = setTimeout(() => live && signedIn(), RESTORE_CHECK_TIMEOUT_MS);
        try {
          await client.auth.me();
          sessions.sync(client);
        } catch (e) {
          if (e instanceof LoginRequired) {
            clearTimeout(timer);
            sessions.clear();
            // The old client still holds the dead session: start clean.
            const fresh = await deps.makeClient(target);
            sessions.keep(fresh);
            if (live) setSession({ status: "signed-out", client: fresh, target });
            return;
          }
        } finally {
          clearTimeout(timer);
        }
        if (live) signedIn();
      } catch (e) {
        if (live) setSession({ status: "unconfigured", message: describeError(e) });
      }
    })();
    return () => {
      live = false;
    };
  }, [app, deps, pkg, hintStorage, joinedWith]);

  // Read once per client, while signed out, so the sign-up control is right
  // before anyone presses it.
  const signedOutClient = session.status === "signed-out" ? session.client : null;
  useEffect(() => {
    if (!signedOutClient) return;
    let live = true;
    setPolicy(undefined);
    const read = readSignUpPolicy(signedOutClient);
    // A read that never settles must not hold a sign-up: unread after the timeout.
    let expire!: () => void;
    const timeout = new Promise<undefined>((resolve) => (expire = () => resolve(undefined)));
    const timer = setTimeout(expire, POLICY_READ_TIMEOUT_MS);
    policyRead.current = Promise.race([read, timeout]);
    void read.then((p) => {
      clearTimeout(timer);
      if (live) setPolicy(p);
    });
    return () => {
      live = false;
    };
  }, [signedOutClient]);

  // Re-render on every change of the store (a capture, a drop, another tab).
  useSyncExternalStore(invites?.subscribe ?? noSubscribe, invites?.token ?? noToken);
  const [inviteRefused, setInviteRefused] = useState<InviteRefused | null>(null);
  const refusedRef = useRef(onInviteRefused);
  refusedRef.current = onInviteRefused;
  const pageToken = invite?.() ?? null;
  // A token the node refused is never sent again, whether or not the app dropped it.
  const inviteToken = pageToken !== null && pageToken === inviteRefused?.token ? null : pageToken;

  // The store is kept per cluster, and for the account signed in with it pending.
  const boundTarget = session.status === "signed-out" || session.status === "signed-in" ? session.target : null;
  const signedInAccount = session.status === "signed-in" ? session.accountId : null;
  useEffect(() => {
    if (boundTarget) invites?.bind(boundTarget);
  }, [invites, boundTarget]);
  useEffect(() => {
    if (signedInAccount) invites?.signedIn(signedInAccount);
  }, [invites, signedInAccount]);

  // A newer release to offer someone who may upgrade: checked once per
  // signed-in session, never polled, gone at sign-out.
  const signedInClient = session.status === "signed-in" ? session.client : null;
  useEffect(() => {
    if (!signedInClient || !signedInAccount || !pkg || !upgradePrompt) return;
    return watchUpgrades({
      client: signedInClient,
      package: pkg,
      accountId: signedInAccount,
      ...(appName ? { appName } : {}),
      ...(hintStorage ? { storage: hintStorage } : {}),
    });
  }, [signedInClient, signedInAccount, pkg, upgradePrompt, appName, hintStorage]);

  // The node shield for every app: the floating chip unless the app placed one.
  const shieldClient = session.status === "signed-in" || session.status === "signed-out" ? session.client : null;
  const shieldCluster = boundTarget ? describeTarget(boundTarget) : null;
  const shieldLocal = boundTarget?.kind === "local";
  useEffect(() => {
    if (shieldClient && shieldCluster) return bindNodeShield(shieldClient, shieldCluster, shieldLocal);
  }, [shieldClient, shieldCluster, shieldLocal]);

  const access = signUpAccess(policy, inviteToken !== null);

  const ceremony = useCallback(
    async (
      during: CeremonyFailure["during"],
      run: (client: CalimeroClient, target: Target) => Promise<{ accountId: string }>,
      flow?: SignUpFlow,
    ) => {
      if (session.status !== "signed-out") return;
      setBusy(true);
      setFailure(null);
      if (flow) flowRef.current = flow;
      try {
        // mero-js forgets the session when `/auth/logout` returns, so a sign-in
        // that finished first would be wiped by the sign-out before it.
        await loggingOut.current;
        const { accountId } = await run(session.client, session.target);
        store?.sync(session.client);
        setKnownAccount(true);
        setSession({ status: "signed-in", client: session.client, target: session.target, accountId });
      } catch (e) {
        // Once a sign-up's passkey exists it never ends here on its own: it
        // waits at Approve (signUpFlow). What does end here is a cancel, or a
        // failure before or after the prompts.
        setFailure({ error: e, during });
      } finally {
        if (flow && flowRef.current === flow) flowRef.current = null;
        if (flow) setFlowView({ stage: null, confirmFailure: null });
        setBusy(false);
      }
    },
    [session, store],
  );

  // Every ceremony offers this cluster's passkeys only ({@link signInHere}).
  const signIn = useCallback(
    () => ceremony("sign-in", (c, target) => signInHere(c, target, deps.passkey(), hintStorage, { opens: opened.current?.() ?? [] })),
    [ceremony, deps, hintStorage],
  );
  // With `onJoinedAtSignUp` the app hands the invite's join to the sign-up;
  // without it, only a cluster that requires an invite gets one.
  const join = onJoinedAtSignUp !== undefined;
  const signedOutTarget = session.status === "signed-out" ? session.target : null;
  const signUp = useCallback(
    (name?: string, signUpOptions?: PasskeySignUpOptions) => {
      // The second prompt right away, falling back to its own click when the
      // browser refuses it ({@link signUpFlow}); a caller with no button to
      // show turns that off.
      const flow: SignUpFlow | undefined =
        approveWithClick && signedOutTarget
          ? signUpFlowHere(deps.passkey(), signedOutTarget, hintStorage, () =>
              setFlowView({ stage: flow!.stage, confirmFailure: flow!.confirmFailure }),
            )
          : undefined;
      return ceremony(
        "sign-up",
        async (c, target) => {
          const passkey = flow ? flow.passkey : passkeyHere(deps.passkey(), target, hintStorage);
          const pending = invites?.pending() ?? null;
          nodeSignUp.current = signsUpOnNode(target) ? new AbortController() : null;
          let made: Awaited<ReturnType<typeof signUpHere>>;
          try {
            made = await signUpHere(c, target, passkey, {
              package: pkg ?? "",
              opens: opened.current?.() ?? [],
              ...(nodeSignUp.current ? { signal: nodeSignUp.current.signal } : {}),
              name,
              ...(signUpOptions?.passkeyLabel ? { passkeyLabel: signUpOptions.passkeyLabel } : {}),
              invite: inviteToken,
              policy: policy ?? (await policyRead.current),
              join,
              nameInOrg: nameJoinedOrg,
              ...(appName !== undefined ? { appName } : {}),
              storage: hintStorage,
            });
          } catch (e) {
            // Refused for its invite: drop it, say why, and let the next
            // sign-up go without it, never again with the dead token.
            const reason: InviteRefusal | null = inviteToken !== null ? inviteRefusal(e) : null;
            if (reason && inviteToken !== null) {
              const refused: InviteRefused = { reason, token: inviteToken, passkeyMade: flow ? flow.created : null };
              setInviteRefused(refused);
              if (invites?.token() === inviteToken) invites.drop();
              refusedRef.current?.(refused);
            }
            throw e;
          }
          if (made.joined) joinedWith(made.joined, pending);
          return made;
        },
        flow,
      );
    },
    [ceremony, deps, signedOutTarget, hintStorage, inviteToken, policy, join, approveWithClick, invites, appName, pkg, joinedWith],
  );

  const approve = useCallback(() => flowRef.current?.approve(), []);
  const cancelSignUp = useCallback(() => {
    flowRef.current?.cancel();
    nodeSignUp.current?.abort();
  }, []);
  // Leaving the page mid sign-up ends it, so nothing waits on a click.
  useEffect(() => cancelSignUp, [cancelSignUp]);

  // Signed out first, then `/auth/logout`. The other way round, the app kept
  // seeing "signed-in" while the node had already revoked the session, so the
  // screens a sign-out navigates to called `/apps` and `/auth/me` with it and
  // got 401s.
  const signOut = useCallback(async () => {
    if (session.status !== "signed-in") return;
    const { client, target } = session;
    // The next person on this browser is not asked to join.
    invites?.signedOut();
    forgetFeeds();
    setFailure(null);
    setSession({ status: "signed-out", client, target });
    const { done, ended } = leave(client, () => store?.clear());
    loggingOut.current = done;
    void done.then(() => {
      if (loggingOut.current === done) loggingOut.current = null;
    });
    // Said where the app's own sign-in shows; the door says it too.
    if (!(await ended)) setFailure({ error: new Error(SIGN_OUT_FAILED), during: "sign-out" });
  }, [session, store, invites]);

  // A dismissed prompt is a quiet cancel, except a sign-up's approval: the
  // passkey is made by then, the account is not, and the person has to know.
  // A refused approval keeps the sign-up waiting at Approve, with why.
  const failed = describeCeremonyFailure(failure, access, flowView.confirmFailure);
  const error =
    failed !== null && inviteRefused && failure?.during === "sign-up" && inviteRefusal(failure.error)
      ? describeInviteRefused(inviteRefused, access)
      : failed;
  const passkeyUnknown = passkeyUnknownAfter(failure);
  const noAccountHere = noAccountHereAfter(failure);
  const passkeyNameFor = useCallback(
    (label: string) =>
      signedOutTarget ? passkeyName(label, passkeyCluster(signedOutTarget, policy), passkeyAppName(appName)) : null,
    [signedOutTarget, policy, appName],
  );

  const onNode = signedOutTarget !== null && signsUpOnNode(signedOutTarget);

  return useMemo(
    () => ({
      session,
      store,
      error,
      busy,
      env: deps.env,
      passkey: deps.passkey,
      signIn,
      signUp,
      signOut,
      signUpAccess: access,
      passkeyUnknown,
      passkeyName: passkeyNameFor,
      noAccountHere,
      stage: flowView.stage,
      approve,
      cancelSignUp,
      signsUpOnNode: onNode,
      hasInvite: inviteToken !== null,
      knownAccount,
      joinedInvite,
      inviteRefused,
    }),
    [
      session,
      store,
      error,
      busy,
      deps,
      signIn,
      signUp,
      signOut,
      access,
      passkeyUnknown,
      passkeyNameFor,
      noAccountHere,
      flowView.stage,
      approve,
      cancelSignUp,
      onNode,
      inviteToken,
      knownAccount,
      joinedInvite,
      inviteRefused,
    ],
  );
}

const noSubscribe = () => () => {};
const noToken = () => null;

/** The app's pending invite, re-rendering on every change (a capture, a drop, another tab). */
export function usePendingInvite(invites: InviteStore): PendingInvite | null {
  return useSyncExternalStore(invites.subscribe, invites.pending);
}

/** The invitation {@link useAskedInvite} holds on screen, and how to close it. */
export interface AskedInvite {
  /** The invite to ask about (`JoinInvitation`); `null` for none, and always when signed out. */
  invite: PendingInvite | null;
  /** The question is answered (joined, "Not now", "Continue"): stop holding it. */
  close: () => void;
}

/**
 * The invitation a signed-in account is asked about, held on screen until it
 * closes: `JoinInvitation` drops the token before it says "already in" or
 * "used up", and the store alone would take the question away with it.
 *
 * What is held follows the store during render, never from an effect: an
 * effect that copies the pending invite runs after the commit that showed the
 * prompt, so a "Not now" pressed before it (between the paint and the effects)
 * is undone by the copy from before the drop, and the prompt stays for good.
 */
export function useAskedInvite(invites: InviteStore, signedIn: boolean): AskedInvite {
  const pending = usePendingInvite(invites);
  const [asked, setAsked] = useState<PendingInvite | null>(null);
  const invite = signedIn ? (pending ?? asked) : null;
  // React's "adjusting state while rendering": settles in one extra pass,
  // since `invite` is `asked` whenever the store holds nothing.
  if (invite !== asked) setAsked(invite);
  const close = useCallback(() => setAsked(null), []);
  return { invite, close };
}

/** "merod local (3 nodes)" / "Calimero Cloud eu-shared-1". */
export function describeTarget(target: Target): string {
  return target.kind === "local"
    ? `merod local (${target.nodes.length} node${target.nodes.length === 1 ? "" : "s"})`
    : `Calimero Cloud ${target.cluster}`;
}
