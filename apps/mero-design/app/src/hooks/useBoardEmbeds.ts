import { useCallback, useEffect, useRef, useState } from "react";
import type { EmbedOffer } from "@calimero-apps/connect";
import type { Embed } from "../generated/client";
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
}

/**
 * The documents that show board `app`. The page of whoever edits it sends them
 * a new picture, `RESEND_MS` after the last edit; a viewer's page sends nothing.
 */
export function useBoardEmbeds(app: string, canEdit: boolean, picture: () => string): BoardEmbeds {
  const [embeds, setEmbeds] = useState<Embed[]>([]);
  const latest = useRef({ embeds, picture });
  latest.current = { embeds, picture };

  const reload = useCallback(() => {
    if (!app || !canEdit) return;
    design(app).listEmbeds().then(setEmbeds, () => {});
  }, [app, canEdit]);
  useEffect(() => {
    setEmbeds([]);
    reload();
  }, [reload]);

  const send = useCallback(
    ({ docs, id, document }: Omit<Embed, "by">, png: string) =>
      design(app).sendEmbed({ docs, embed: id, document, picture: png }),
    [app],
  );

  useEffect(() => {
    if (!app || !canEdit) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const resend = () => {
      const { embeds: shown, picture: draw } = latest.current;
      if (shown.length === 0) return;
      try {
        const png = draw();
        // A document that did not get this one gets the next edit's.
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
  return { embeds, reload, add, stop };
}
