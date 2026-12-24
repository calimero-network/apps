import { useEffect, useState, type ReactNode } from "react";
import { openAtPending, takeOpenAt } from "@calimero-apps/connect";

import { listWorkspaces } from "./lib/orgs";
import { setActive } from "./lib/workspaceStore";
import { routeHash } from "./route";
import { useSignedIn } from "./sessionContext";

/**
 * Around the signed-in app: opens the workspace and response a Hyperfeed row
 * points at (`?open=&item=<form>:<response>`) before the app reads which
 * workspace is open. One this person does not reach changes nothing.
 */
export function OpenPlace({ children }: { children: ReactNode }) {
  const { client, source, after } = useSignedIn();
  const [waiting, setWaiting] = useState(() => openAtPending() !== null);

  useEffect(() => {
    const at = openAtPending();
    if (!at) return;
    let live = true;
    void listWorkspaces(client, source)
      .catch(() => [])
      .then((all) => {
        if (!live) return;
        takeOpenAt();
        after();
        const found = all.find((w) => w.appId === at.app);
        if (found) {
          setActive({ appId: found.appId, org: found.org });
          const [id = "", response] = at.item.split(":");
          const hash = routeHash(id ? { page: "form", id, tab: "responses", response } : { page: "forms" });
          window.history.replaceState(window.history.state, "", hash);
        }
        setWaiting(false);
      });
    return () => {
      live = false;
    };
    // Once: the place is taken off the page by the first answer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  return waiting ? null : <>{children}</>;
}
