/**
 * The workspace's share link at core: one of core's public links of the app
 * instance, the one place this app makes and revokes one.
 *
 * Whoever may change the instance's access (the organization's owners and
 * admins) makes it with their passkey (`client.apps.publicLinkCreate`), and
 * core answers its key and its token once. The contract then records both
 * (`setShareLink`), so members can put the token in the addresses they share.
 * Core keeps only the token's public key, admits the token's holders as
 * anonymous visitors to the instance's `#[app::public]` methods, and refuses
 * more than `ratePerMinute` calls a minute from one visitor (`429`). An
 * organization that does not allow public links answers `409
 * PUBLIC_LINKS_OFF`; a cluster below 1.0.0-rc.33 `409 FEATURE_NOT_ACTIVE`.
 */
import { passkeyConfirm, type CalimeroClient, type PasskeyProvider } from "@calimero-network/mero-js";
import { SHARE_LINK_LABEL, SHARE_LINK_RATE } from "./share";

export interface CoreShareLinks {
  /** Makes the share link (a passkey step) and answers its key and token. */
  create(app: string): Promise<{ link: string; token: string }>;
  /** Revokes a link at core (a passkey step); one already gone is fine. */
  revoke(app: string, link: string): Promise<void>;
}

/** Core's public links through the signed-in client; `after` runs after each request. */
export function coreShareLinks(
  client: Pick<CalimeroClient, "apps">,
  passkey: () => PasskeyProvider,
  after: () => void = () => {},
): CoreShareLinks {
  return {
    async create(app) {
      try {
        const made = await client.apps.publicLinkCreate(
          { app, label: SHARE_LINK_LABEL, ratePerMinute: SHARE_LINK_RATE },
          { confirm: passkeyConfirm(passkey()) },
        );
        if (!made?.link || !made?.token) throw new Error("the node made no public link");
        return { link: made.link, token: made.token };
      } finally {
        after();
      }
    },
    async revoke(app, link) {
      try {
        await client.apps.publicLinkRevoke({ app, link }, { confirm: passkeyConfirm(passkey()) }).catch((e: { status?: number }) => {
          if (e?.status !== 404) throw e;
        });
      } finally {
        after();
      }
    },
  };
}
