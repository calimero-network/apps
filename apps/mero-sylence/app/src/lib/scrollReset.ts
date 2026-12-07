import { useLayoutEffect, useRef } from "react";
import type { Route } from "../route";

/**
 * Which screen is showing, as far as scrolling goes: signed in or out, the
 * page, and the meeting. A change is a new screen, which starts at the top;
 * a meeting's line (`seq`) is the meeting page's own to scroll to.
 */
export function screenKey(signedIn: boolean, route: Route): string {
  const id = route.page === "meeting" || route.page === "folder" ? route.id : route.page === "delete" ? route.appId : route.page === "doc" ? route.doc : "";
  return `${signedIn ? "in" : "out"}:${route.page}:${id}`;
}

/**
 * Starts every new screen at the top. Without it the window keeps the scroll
 * of the screen before: signing in from halfway down the landing page opened
 * the dashboard halfway down. The browser's own restoring is turned off for
 * the same reason (it reapplies an old position after a hash change).
 */
export function useScrollReset(key: string): void {
  const last = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (typeof history !== "undefined" && "scrollRestoration" in history) history.scrollRestoration = "manual";
  }, []);
  useLayoutEffect(() => {
    if (last.current !== null && last.current !== key) window.scrollTo({ top: 0, left: 0, behavior: "instant" as ScrollBehavior });
    last.current = key;
  }, [key]);
}
