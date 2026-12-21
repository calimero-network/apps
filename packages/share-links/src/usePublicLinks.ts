import { useCallback, useEffect, useState } from "react";

/** The part of the node's bytes-egress answer these controls use. */
export interface PublicLinksAnswer {
  on?: boolean;
  canChange?: boolean;
}

export interface PublicLinksState {
  status: "loading" | "error" | "ok";
  /** Whether people outside the workspace can open links. */
  on: boolean;
  /** Whether the caller may switch it: the instance's owner or an org admin. */
  canChange: boolean;
}

/** The state, and `reload` to read it again once a change was made. */
export type PublicLinks = PublicLinksState & { reload: () => void };

const LOADING: PublicLinksState = { status: "loading", on: false, canChange: false };

/** Reads the "public links" switch of app instance `id` through the app's own `read`. */
export function usePublicLinks(id: string, read: (id: string) => Promise<PublicLinksAnswer>): PublicLinks {
  const [state, setState] = useState<PublicLinksState>(LOADING);
  const [round, setRound] = useState(0);
  const reload = useCallback(() => setRound((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    read(id).then(
      (a) => !cancelled && setState({ status: "ok", on: a.on === true, canChange: a.canChange === true }),
      () => !cancelled && setState({ status: "error", on: false, canChange: false }),
    );
    return () => {
      cancelled = true;
    };
    // `read` is the app's stable reader; the switch is per instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, round]);

  return { ...state, reload };
}
