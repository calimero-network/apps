import { useCallback, useEffect, useState } from "react";
import { nodeBasename } from "@calimero-apps/node-served";

/** The router base: `/{version}/` when a node serves the app, else `/`. */
export const BASE = nodeBasename(new URL(window.location.href), "/");

export type Route =
  | { page: "meetings" }
  | { page: "actions" }
  | { page: "install" }
  | { page: "people" }
  | { page: "profile" }
  | { page: "home" }
  | { page: "doc"; doc: "faq" | "terms" | "privacy" }
  | { page: "meeting"; id: string; seq?: number }
  /** `#/s/<payload>`: a shared excerpt, read signed out; the lines are in the payload (see lib/share.ts). */
  | { page: "shared"; payload: string }
  /** `#/w/<appId>/delete`: the delete dialog for that workspace (the extension's "Delete"). */
  | { page: "delete"; appId: string };

const APP_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The workspace a link names: `#/w/<appId>` or `#/w/<appId>/m/<id>`, as the
 * extension links to a meeting it recorded. `null` when the link names none.
 */
export function linkedWorkspace(hash: string): string | null {
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  return parts[0] === "w" && parts[1] && APP_ID.test(parts[1]) ? parts[1] : null;
}

/** `#/m/<id>[/<line>]`, `#/actions`, anything else the meetings list; a `#/w/<appId>` prefix is skipped. */
export function parseRoute(hash: string): Route {
  let parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  // A shared excerpt keeps whatever follows `s/`: a damaged payload gets the excerpt page's own error.
  if (parts[0] === "s") return { page: "shared", payload: parts.slice(1).join("/") };
  if (parts[0] === "w" && parts[1] && APP_ID.test(parts[1]) && parts[2] === "delete" && parts.length === 3) {
    return { page: "delete", appId: parts[1] };
  }
  if (parts[0] === "w") parts = parts.slice(2);
  if (parts[0] === "actions") return { page: "actions" };
  if (parts[0] === "install") return { page: "install" };
  if (parts[0] === "people") return { page: "people" };
  if (parts[0] === "profile") return { page: "profile" };
  if (parts[0] === "home") return { page: "home" };
  if (parts[0] === "faq" || parts[0] === "terms" || parts[0] === "privacy") return { page: "doc", doc: parts[0] };
  if (parts[0] === "m" && parts[1] && /^[0-9a-f]{1,64}$/.test(parts[1])) {
    const seq = parts[2] && /^\d{1,10}$/.test(parts[2]) ? Number(parts[2]) : undefined;
    return seq === undefined ? { page: "meeting", id: parts[1] } : { page: "meeting", id: parts[1], seq };
  }
  return { page: "meetings" };
}

export function routeHash(route: Route): string {
  if (route.page === "actions") return "#/actions";
  if (route.page === "install") return "#/install";
  if (route.page === "people") return "#/people";
  if (route.page === "profile") return "#/profile";
  if (route.page === "home") return "#/home";
  if (route.page === "doc") return `#/${route.doc}`;
  if (route.page === "shared") return `#/s/${route.payload}`;
  if (route.page === "delete") return `#/w/${route.appId}/delete`;
  if (route.page === "meeting") return route.seq === undefined ? `#/m/${route.id}` : `#/m/${route.id}/${route.seq}`;
  return "#/";
}

/** Where the app is, in the URL hash: a reload or a shared link lands on the same meeting. */
export function useRoute(): [Route, (r: Route) => void] {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  useEffect(() => {
    const onHash = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const go = useCallback((r: Route) => {
    const hash = routeHash(r);
    if (window.location.hash !== hash) window.location.hash = hash;
    setRoute(r);
  }, []);
  return [route, go];
}
