/**
 * One organization-wide change at a time on the node's consent page, kept in
 * this tab until the person is back.
 *
 * `consent.ts` covers what every app asks for through the org-app functions
 * (creating, inviting, joining, removing, leaving). This is for the changes an
 * app starts itself, in its own words: {@link orgTrip} keeps what was asked,
 * sends the person to the page after the app's own dialog, and pairs the
 * node's decision with what was kept once they are back. An unbound session
 * (the cluster's own page, a dev node) makes the change itself.
 */
import {
  consentReturn,
  withoutConsentReturn,
  type CalimeroClient,
  type ConsentRequest,
  type ConsentStarted,
} from "@calimero-network/mero-js";

import { ConsentNotStarted, isFrontendBound, type ConsentClient, type MaybeMe } from "./consent";

/** An organization role the consent page can give (the owner aside). */
export type OrgRoleName = "admin" | "member" | "guest";

/** A change to an organization the consent page makes for the person. */
export type OrgChange =
  | { kind: "setMemberRole"; org: string; account: string; role: OrgRoleName }
  | { kind: "removeMember"; org: string; account: string }
  | { kind: "leaveOrg"; org: string }
  | { kind: "renameOrg"; org: string; name: string }
  /** The organization and everything in it. */
  | { kind: "deleteOrg"; org: string }
  /** One member's capability mask, or the defaults of members without their own (no `account`). */
  | { kind: "setCapabilities"; org: string; account?: string; capabilities: number }
  /** Whether people outside the organization can open links to `app`'s files. */
  | { kind: "setBytesEgress"; app: string; on: boolean };

/** The page's request for `change`: the subject is the change's own fields, nothing else an app kept with it. */
export function orgChangeRequest(change: OrgChange, returnTo: string): ConsentRequest {
  const subject = (() => {
    switch (change.kind) {
      case "setMemberRole":
        return { org: change.org, account: change.account, role: change.role };
      case "removeMember":
        return { org: change.org, account: change.account };
      case "leaveOrg":
      case "deleteOrg":
        return { org: change.org };
      case "renameOrg":
        return { org: change.org, name: change.name };
      case "setCapabilities":
        return {
          org: change.org,
          capabilities: change.capabilities,
          ...(change.account !== undefined ? { account: change.account } : {}),
        };
      case "setBytesEgress":
        return { app: change.app, on: change.on };
    }
  })();
  return { kind: change.kind, subject, returnTo } as ConsentRequest;
}

/** The node's decision on a change. */
export interface OrgChangeResult {
  requestId: string;
  kind: string;
  status: "pending" | "approved" | "declined";
  /** What the approval made, for the kinds that answer something. */
  outcome?: { orgId?: string; name?: string; apps?: string[] };
}

/** A consent page's return, with what this tab asked (`null`: kept nothing, or something else). */
export interface OrgTripReturn<I extends OrgChange> {
  intent: I | null;
  result: OrgChangeResult;
  approved: boolean;
}

export interface OrgTripOptions<I extends OrgChange> {
  /** Where the change waits while the person is away (this tab's `sessionStorage`): the app's own key. */
  key: string;
  /** Where the page sends the person back: an address on the app's own origin. */
  returnTo: () => string;
  /** The app's dialog before leaving, with the code the page will show. `false`: they stay. */
  confirm: (started: ConsentStarted, intent: I) => Promise<boolean>;
}

export interface OrgTrip<I extends OrgChange> {
  /** The change waiting for the page's return, if any. */
  kept(): I | null;
  /** Forget it: its return was handled, or it is stale. */
  forget(): void;
  /**
   * Sends the person to the page for `intent`. `false` on an unbound session:
   * make the change here. `true` once the page is opening: this one unloads.
   * Throws {@link ConsentNotStarted} when they chose to stay.
   */
  start(client: MaybeMe & ConsentClient, intent: I): Promise<boolean>;
  /** {@link OrgTrip.start}, but never settles while the page unloads. */
  ask(client: MaybeMe & ConsentClient, intent: I): Promise<false>;
  /**
   * On load: the node's decision on what this tab asked, never read from the
   * return URL. `null` when `href` is not the page's return. Throws what
   * `resumeConsent` throws for a return this tab did not start. What was kept
   * is forgotten once the page is back, approved or not.
   */
  resume(client: Pick<CalimeroClient, "resumeConsent">, href?: string): Promise<OrgTripReturn<I> | null>;
}

function session(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/** An app's trips to the consent page. One per app, at module scope. */
export function orgTrip<I extends OrgChange = OrgChange>({ key, returnTo, confirm }: OrgTripOptions<I>): OrgTrip<I> {
  const kept = (): I | null => {
    try {
      const v = JSON.parse(session()?.getItem(key) ?? "null") as Record<string, unknown> | null;
      const whole = v && typeof v.kind === "string" && (typeof v.org === "string" || typeof v.app === "string");
      return whole ? (v as unknown as I) : null;
    } catch {
      return null;
    }
  };
  const forget = () => {
    try {
      session()?.removeItem(key);
    } catch {
      /* nothing kept */
    }
  };
  const start: OrgTrip<I>["start"] = async (client, intent) => {
    if (!(await isFrontendBound(client))) return false;
    const open = client.openConsentPage;
    if (typeof open !== "function") throw new Error("this client cannot open the consent page");
    try {
      session()?.setItem(key, JSON.stringify(intent));
    } catch {
      /* no session storage: the change is still made, only not said on return */
    }
    let went = false;
    try {
      await open.call(client, orgChangeRequest(intent, returnTo()), {
        confirm: async (started) => (went = await confirm(started, intent)),
      });
    } catch (e) {
      forget();
      throw e;
    }
    if (!went) {
      forget();
      throw new ConsentNotStarted(intent.kind);
    }
    return true;
  };
  return {
    kept,
    forget,
    start,
    ask: async (client, intent) => ((await start(client, intent)) ? new Promise<false>(() => {}) : false),
    resume: async (client, href = window.location.href) => {
      // `resumeConsent` tidies the address bar only when it reads it itself.
      if (consentReturn(window.location.href)) {
        window.history.replaceState(window.history.state, "", withoutConsentReturn(window.location.href));
      }
      let result: OrgChangeResult | null;
      try {
        result = (await client.resumeConsent({ href })) as OrgChangeResult | null;
      } catch (e) {
        forget();
        throw e;
      }
      if (!result) return null;
      const asked = kept();
      forget();
      return {
        intent: asked?.kind === result.kind ? asked : null,
        result,
        approved: result.status === "approved",
      };
    },
  };
}
