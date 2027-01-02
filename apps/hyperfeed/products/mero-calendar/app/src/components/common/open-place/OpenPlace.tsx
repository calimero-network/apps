import { useEffect, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { openAtPending, takeOpenAt } from "@calimero-apps/connect";

import { useSessionApi, useSignedIn } from "../../../api/sessionContext";
import { findTeam } from "../../../api/teams";

/** What the calendar page is told of the event a row named, in the history entry's state. */
export type OpenEventState = { openEvent?: string } | null;

/**
 * Goes to the calendar a Hyperfeed row points at (`?open=&item=`), once signed
 * in. The routes wait for it: the front door would otherwise go on to the
 * calendar open last. One this person does not reach leaves the front door as
 * it is.
 */
export default function OpenPlace({ children }: { children: ReactNode }) {
  const { api } = useSessionApi();
  const [waiting, setWaiting] = useState(() => openAtPending() !== null);
  if (!waiting || api.session.status !== "signed-in") return <>{children}</>;
  return <Go onDone={() => setWaiting(false)} />;
}

function Go({ onDone }: { onDone: () => void }) {
  const { client, source, after } = useSignedIn();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [to, setTo] = useState<{ path: string; event: string } | null>(null);

  useEffect(() => {
    let live = true;
    const at = openAtPending();
    void (at ? findTeam(client, source, at.app).catch(() => null) : Promise.resolve(null)).then((team) => {
      if (!live) return;
      takeOpenAt();
      after();
      if (at && team) setTo({ path: `/teams/${team}/calendar/${at.app}`, event: at.item });
      else onDone();
    });
    return () => {
      live = false;
    };
    // Once: the place is taken off the page by the first answer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  // The routes come back only at the new address, so the old one redirects nowhere.
  useEffect(() => {
    if (!to) return;
    if (pathname === to.path) onDone();
    else navigate(to.path, { replace: true, state: { openEvent: to.event } satisfies OpenEventState });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [to, pathname]);

  return null;
}
