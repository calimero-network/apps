import { useCallback, useEffect, useRef, useState } from "react";
import type { EmbedOffer } from "@calimero-apps/connect";
import type { Embed, EmbedLink } from "../generated/client";
import { design, onBoardDrawn } from "../api/rpc";

/** How long after this page's last edit the documents get a new picture. */
export const RESEND_MS = 2000;

export interface BoardEmbeds {
  embeds: Embed[];
  /** Read the list again: `EmbedsChanged` arrived. */
  reload: () => void;
  /** Shows the board in the document that asked for it. */
  add: (offer: EmbedOffer) => Promise<void>;
  stop: (id: string) => Promise<void>;
  /** Copied links that show the board in documents. */
  links: EmbedLink[];
  /** The ticket of this account's link, which shows the board as it is now. */
  makeLink: () => Promise<string>;
  revokeLink: (id: string) => Promise<void>;
}

/**
 * The documents that show board `app`. The page of whoever edits it sends them
 * a new picture, and one to the links to it, `RESEND_MS` after the last edit; a viewer's page sends nothing.
 */
export function useBoardEmbeds(app: string, canEdit: boolean, picture: () => string): BoardEmbeds {
  const [embeds, setEmbeds] = useState<Embed[]>([]);
  const [links, setLinks] = useState<EmbedLink[]>([]);
  const latest = useRef({ embeds, links, picture });
  latest.current = { embeds, links, picture };

  const reload = useCallback(() => {
    if (!app || !canEdit) return;
    design(app).listEmbeds().then(setEmbeds, () => {});
    design(app).listEmbedLinks().then(setLinks, () => {});
  }, [app, canEdit]);
  useEffect(() => {
    setEmbeds([]);
    setLinks([]);
    reload();
  }, [reload]);

  const send = useCallback(
    ({ docs, id, document }: Pick<Embed, "docs" | "id" | "document">, png: string) =>
      design(app).sendEmbed({ docs, embed: id, document, picture: png }),
    [app],
  );

  useEffect(() => {
    if (!app || !canEdit) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const resend = () => {
      const { embeds: shown, links: copied, picture: draw } = latest.current;
      if (shown.length + copied.length === 0) return;
      try {
        const png = draw();
        // A document that did not get this one gets the next edit's.
        if (copied.length > 0) design(app).updateLinkPicture({ picture: png }).catch(() => {});
        for (const embed of shown) void send(embed, png).catch(() => {});
      } catch {
        // Too detailed to draw now: the document keeps the last picture.
      }
    };
    const stop = onBoardDrawn((drawn) => {
      if (drawn !== app) return;
      clearTimeout(timer);
      timer = setTimeout(resend, RESEND_MS);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [app, canEdit, send]);

  const add = useCallback(
    async (offer: EmbedOffer) => {
      await send({ docs: offer.docs, id: offer.embed, document: offer.document }, latest.current.picture());
      reload();
    },
    [send, reload],
  );
  const stop = useCallback(
    async (id: string) => {
      await design(app).stopEmbed({ embed: id });
      setEmbeds((prev) => prev.filter((e) => e.id !== id));
    },
    [app],
  );
  const makeLink = useCallback(async () => {
    const ticket = await design(app).makeEmbedLink({ picture: latest.current.picture() });
    reload();
    return ticket;
  }, [app, reload]);
  const revokeLink = useCallback(
    async (id: string) => {
      await design(app).revokeEmbedLink({ id });
      reload();
    },
    [app, reload],
  );
  return { embeds, reload, add, stop, links, makeLink, revokeLink };
}
