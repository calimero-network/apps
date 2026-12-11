import { useCallback, useEffect, useState } from "react";
import { nodeBasename } from "@calimero-apps/node-served";
import { parseShareParts, type ShareTarget } from "./lib/share";
import { BILLING_ENABLED } from "./lib/billing";

/** The router base: `/{version}/` when a node serves the app, else `/`. */
export const BASE = nodeBasename(new URL(window.location.href), "/");

export type Route =
  | { page: "meetings" }
  | { page: "actions" }
  /** `#/collections`: the workspace's collections. */
  | { page: "folders" }
  | { page: "install" }
  | { page: "people" }
  | { page: "profile" }
  /** `#/billing`: the workspace's Cloud AI calls and plan (behind `VITE_SYLENCE_BILLING`). */
  | { page: "billing" }
  | { page: "home" }
  | { page: "doc"; doc: Doc }
  /** An address that names no page: the 404 page. */
  | { page: "notfound" }
  | { page: "meeting"; id: string; seq?: number }
  /** `#/f/<id>[/brief|/results]`: a collection, on one of its tabs. */
  | { page: "folder"; id: string; tab?: FolderTab }
  /** `#/s/<appId>/<token>/<shareId>`: a shared excerpt, read signed out (see lib/share.ts); `null` when the address is not a whole one. */
  | { page: "shared"; target: ShareTarget | null }
  /** `#/w/<appId>/delete`: the delete dialog for that workspace (the extension's "Delete"). */
  | { page: "delete"; appId: string };

export type FolderTab = "calls" | "brief" | "results";

/** The pages in the landing's frame: help, pricing and the legal pages. */
export const DOCS = ["faq", "pricing", "terms", "privacy", "refunds"] as const;
export type Doc = (typeof DOCS)[number];
const isDoc = (s: string | undefined): s is Doc => (DOCS as readonly string[]).includes(s ?? "");

const APP_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The workspace a link names: `#/w/<appId>` or `#/w/<appId>/m/<id>`, as the
 * extension links to a meeting it recorded. `null` when the link names none.
 */
export function linkedWorkspace(hash: string): string | null {
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  return parts[0] === "w" && parts[1] && APP_ID.test(parts[1]) ? parts[1] : null;
}

/** `#/m/<id>[/<line>]`, `#/actions`, `#/collections`, `#/f/<id>[/<tab>]`, anything else the meetings list; a `#/w/<appId>` prefix is skipped. */
export function parseRoute(hash: string): Route {
  // `#/…` is a route; `#how` and the like are the landing's in-page anchors.
  if (hash && !hash.startsWith("#/")) return { page: "meetings" };
  let parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  // A shared excerpt; a damaged address gets the excerpt page's own "incomplete" state.
  if (parts[0] === "s") return { page: "shared", target: parseShareParts(parts.slice(1)) };
  if (parts[0] === "w" && parts[1] && APP_ID.test(parts[1]) && parts[2] === "delete" && parts.length === 3) {
    return { page: "delete", appId: parts[1] };
  }
  if (parts[0] === "w") parts = parts.slice(2);
  if (parts[0] === "actions") return { page: "actions" };
  if (parts[0] === "collections") return { page: "folders" };
  if (parts[0] === "install") return { page: "install" };
  if (parts[0] === "people") return { page: "people" };
  if (parts[0] === "profile") return { page: "profile" };
  // `#/plan` and `#/credits` were the Profile page's Plan before the Billing page.
  if (parts[0] === "billing" || parts[0] === "plan" || parts[0] === "credits") return BILLING_ENABLED ? { page: "billing" } : { page: "profile" };
  if (parts[0] === "home") return { page: "home" };
  if (isDoc(parts[0])) return { page: "doc", doc: parts[0] };
  if (parts[0] === "cloud-ai") return { page: "doc", doc: "pricing" };
  if (parts[0] === "f" && parts[1] && /^[0-9a-f]{1,64}$/.test(parts[1])) {
    const tab = parts[2] === "brief" || parts[2] === "results" ? parts[2] : undefined;
    return tab ? { page: "folder", id: parts[1], tab } : { page: "folder", id: parts[1] };
  }
  if (parts[0] === "m" && parts[1] && /^[0-9a-f]{1,64}$/.test(parts[1])) {
    const seq = parts[2] && /^\d{1,10}$/.test(parts[2]) ? Number(parts[2]) : undefined;
    return seq === undefined ? { page: "meeting", id: parts[1] } : { page: "meeting", id: parts[1], seq };
  }
  // A route that names no page; the bare `#/` and an anchor are the meetings list.
  if (parts.length > 0) return { page: "notfound" };
  return { page: "meetings" };
}

export function routeHash(route: Route): string {
  if (route.page === "actions") return "#/actions";
  if (route.page === "folders") return "#/collections";
  if (route.page === "install") return "#/install";
  if (route.page === "people") return "#/people";
  if (route.page === "profile") return "#/profile";
  if (route.page === "billing") return "#/billing";
  if (route.page === "home") return "#/home";
  if (route.page === "doc") return `#/${route.doc}`;
  if (route.page === "notfound") return "#/not-found";
  if (route.page === "shared") return route.target ? `#/s/${route.target.app}/${route.target.token}/${route.target.shareId}` : "#/s";
  if (route.page === "delete") return `#/w/${route.appId}/delete`;
  if (route.page === "folder") return route.tab && route.tab !== "calls" ? `#/f/${route.id}/${route.tab}` : `#/f/${route.id}`;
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
