import { CalimeroError, LoginRequired, SignUpRefused, type SignUpPolicy } from "@calimero-network/mero-js";
import { describe, expect, it, vi } from "vitest";

import {
  PASSKEY_UNKNOWN_HERE_MESSAGE,
  SIGN_UP_CLOSED,
  SIGN_UP_INVITE_ONLY,
  describeSignInError,
  isPasskeyUnknownHere,
  readSignUpPolicy,
  signUpAccess,
  signUpInvite,
  signUpNotice,
} from "./index";

// What core's `GET /sign-up` answers for each policy, with the cluster's name
// and the four-character tag its passkeys' names carry.
const CLUSTER = { cluster: "eu-shared-1", passkeyTag: "k7q2" };
const OPEN: SignUpPolicy = { policy: "open", orgInvites: true, signUpInvites: true, inviteRequired: false, ...CLUSTER };
const INVITE: SignUpPolicy = { policy: "invite", orgInvites: true, signUpInvites: true, inviteRequired: true, ...CLUSTER };
const CLOSED: SignUpPolicy = {
  policy: "closed",
  orgInvites: false,
  signUpInvites: true,
  inviteRequired: true,
  ...CLUSTER,
};

const unknownPasskey = () => new LoginRequired("unknown passkey");

describe("readSignUpPolicy", () => {
  it("reads the cluster's policy", async () => {
    expect(await readSignUpPolicy({ deployments: { signUpPublic: vi.fn(async () => INVITE as never) } })).toEqual(
      INVITE,
    );
  });

  it("reads a deployments policy", async () => {
    const DEPLOYMENTS: SignUpPolicy = { ...INVITE, policy: "deployments", deploymentRequired: true };
    expect(await readSignUpPolicy({ deployments: { signUpPublic: vi.fn(async () => DEPLOYMENTS as never) } })).toEqual(
      DEPLOYMENTS,
    );
  });

  it("is null (unknown, never blocking) on a node without GET /sign-up or any failure", async () => {
    const notFound = new CalimeroError(404, "NOT_FOUND", "no route");
    expect(
      await readSignUpPolicy({ deployments: { signUpPublic: vi.fn(async () => Promise.reject(notFound)) } }),
    ).toBeNull();
    expect(await readSignUpPolicy({})).toBeNull();
    expect(
      await readSignUpPolicy({ deployments: { signUpPublic: vi.fn(async () => ({ policy: "weird" }) as never) } }),
    ).toBeNull();
  });
});

describe("signUpAccess", () => {
  it("lets anyone in on an open cluster", () => {
    expect(signUpAccess(OPEN, false)).toBe("allowed");
  });

  it("lets an invite-only cluster in with an invite token, else needs one", () => {
    expect(signUpAccess(INVITE, true)).toBe("allowed");
    expect(signUpAccess(INVITE, false)).toBe("needs-invite");
  });

  it("is closed on a closed cluster, even with an organization invite", () => {
    expect(signUpAccess(CLOSED, false)).toBe("closed");
    expect(signUpAccess(CLOSED, true)).toBe("closed");
  });

  it("is unknown when the policy could not be read", () => {
    expect(signUpAccess(null, false)).toBe("unknown");
    expect(signUpAccess(undefined, true)).toBe("unknown");
  });

  it("sends the invite with a sign-up only where the policy requires one", () => {
    expect(signUpInvite(INVITE, "tok")).toBe("tok");
    expect(signUpInvite(INVITE, null)).toBeNull();
    expect(signUpInvite(OPEN, "tok")).toBeNull();
    expect(signUpInvite(CLOSED, "tok")).toBeNull();
    expect(signUpInvite(null, "tok")).toBeNull();
  });

  it("says why sign-up is not offered, and nothing when it is", () => {
    expect(signUpNotice("needs-invite")).toBe(SIGN_UP_INVITE_ONLY);
    expect(signUpNotice("closed")).toBe(SIGN_UP_CLOSED);
    expect(signUpNotice("allowed")).toBeNull();
    expect(signUpNotice("unknown")).toBeNull();
  });
});

describe("describeSignInError for a passkey this cluster does not know, by policy", () => {
  it("open (or invite with a token): points at the create-account button", () => {
    const text = describeSignInError(unknownPasskey(), "allowed");
    expect(text).toBe(
      "This passkey's account doesn't exist on this server. You can create a new account below.",
    );
  });

  it("invite without a token: invited people only", () => {
    expect(describeSignInError(unknownPasskey(), "needs-invite")).toBe(
      "This passkey's account doesn't exist on this server. This cluster lets in invited people only: open the invite link you were sent, or ask the cluster's owner for one.",
    );
  });

  it("closed: not open to new accounts", () => {
    expect(describeSignInError(unknownPasskey(), "closed")).toBe(
      "This passkey's account doesn't exist on this server. This cluster isn't open to new accounts: ask its operator for a sign-up invite.",
    );
  });

  it("unknown policy: the general wording", () => {
    expect(describeSignInError(unknownPasskey(), "unknown")).toBe(PASSKEY_UNKNOWN_HERE_MESSAGE);
    expect(describeSignInError(unknownPasskey())).toBe(PASSKEY_UNKNOWN_HERE_MESSAGE);
  });

  it("knows the failure for what it is", () => {
    expect(isPasskeyUnknownHere(unknownPasskey())).toBe(true);
    expect(isPasskeyUnknownHere(new CalimeroError(401, "PASSKEY_UNKNOWN_HERE", "x"))).toBe(true);
    expect(isPasskeyUnknownHere(new LoginRequired("signature counter did not advance"))).toBe(false);
    expect(isPasskeyUnknownHere(new Error("unknown passkey"))).toBe(false);
  });
});

describe("describeSignInError for a refused sign-up (403 SIGN_UP_REFUSED)", () => {
  // The node's sentences, as mero-js reads `reason` from them.
  const refused = (message: string) => new SignUpRefused(message);

  it("says each reason plainly", () => {
    const cases: [string, string, string][] = [
      ["sign-up is by invite only", "invite-only", SIGN_UP_INVITE_ONLY],
      ["sign-up needs a sign-up invite", "closed", SIGN_UP_CLOSED],
      [
        "unknown invite",
        "unknown-invite",
        "That invite was used up, revoked or never existed: ask whoever sent it for a new one.",
      ],
      [
        "the invite has expired",
        "expired-invite",
        "That invite has expired or has no uses left: ask whoever sent it for a new one.",
      ],
      [
        "the invite's organization is gone",
        "org-gone",
        "The organization that invite was for no longer exists: ask for an invite to another one.",
      ],
    ];
    for (const [message, reason, text] of cases) {
      const e = refused(message);
      expect(e.reason).toBe(reason);
      expect(describeSignInError(e)).toBe(text);
    }
  });

  it("reads core rc.12's used-up invite, which mero-js 29.7.7 calls 'other', as the invite's refusal", () => {
    expect(describeSignInError(refused("sign-up refused: this invite was used up, revoked or never existed"))).toBe(
      "That invite was used up, revoked or never existed: ask whoever sent it for a new one.",
    );
  });

  it("gives the node's reason for anything else", () => {
    expect(describeSignInError(refused("rate limited"))).toBe("This cluster refused the sign-up: rate limited");
  });
});
