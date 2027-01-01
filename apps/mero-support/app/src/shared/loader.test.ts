// The loader a website includes (public/widget/widget.js): where it points the widget's frame.
// On the package's host, the desk's own route, which the node frames for the websites the desk
// lists (cluster version 1.0.13); anywhere else, frame.html beside it, told the website (the
// fallback). Its public shape (`data-desk`, `data-link`, `MeroSupport`) stays.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";

const LOADER = readFileSync(resolve(import.meta.dirname, "../../public/widget/widget.js"), "utf8");
const LABEL = "5llkxnflchbv4mc2kf4ey72dxx5gmepkahs4eer2lzyztq2erziq";

/** Runs the loader as `<script src={src} data-desk data-link>` on this page; answers its frame's URL. */
function load(src: string): URL {
  const script = document.createElement("script");
  script.setAttribute("src", src);
  script.setAttribute("data-desk", "desk-1");
  script.setAttribute("data-link", "tok");
  document.body.append(script);
  Object.defineProperty(document, "currentScript", { value: script, configurable: true });
  new Function(LOADER)();
  const frame = document.getElementById("mero-support")!.shadowRoot!.querySelector("iframe")!;
  return new URL(frame.src);
}

afterEach(() => {
  delete (window as { MeroSupport?: unknown }).MeroSupport;
  document.body.innerHTML = "";
});

it("frames the desk's route of the package's host when loaded from it, and names no website", () => {
  const f = load(`https://${LABEL}.apps.example.com/app/desk-1/widget/widget.js`);
  expect(`${f.origin}${f.pathname}`).toBe(`https://${LABEL}.apps.example.com/app/desk-1/widget/frame.html`);
  expect(f.searchParams.get("link")).toBe("tok");
  expect(f.searchParams.has("host")).toBe(false);
  expect(typeof (window as { MeroSupport?: { open?: unknown } }).MeroSupport?.open).toBe("function");
});

it("on a custom domain too, from the desk's route", () => {
  const f = load("https://support.example.com/app/desk-1/widget/widget.js");
  expect(`${f.origin}${f.pathname}`).toBe("https://support.example.com/app/desk-1/widget/frame.html");
});

it("frames the desk's route from an embed code that loaded a release's loader on the package's host", () => {
  const f = load(`https://${LABEL}.apps.example.com/0.4.0/widget/widget.js`);
  expect(f.pathname).toBe("/app/desk-1/widget/frame.html");
});

it("keeps today's frame beside the loader on the widget's own host (the fallback)", () => {
  const f = load("https://support.example.com/widget/widget.js");
  expect(`${f.origin}${f.pathname}`).toBe("https://support.example.com/widget/frame.html");
  expect(f.searchParams.get("desk")).toBe("desk-1");
  expect(f.searchParams.get("host")).toBe(location.origin);
});

// The loader's side of signing in and out (widget/frame.js has the frame's): what it posts to
// the frame, and what it says again once the frame has started afresh.
it("says what it knows again when the frame starts afresh, and forgets who it was on sign-out", () => {
  load("https://support.example.com/widget/widget.js");
  const frame = document.getElementById("mero-support")!.shadowRoot!.querySelector("iframe")!;
  const posted: unknown[] = [];
  // jsdom loads no frame: a stand-in for its window.
  const inside = Object.assign(new MessageChannel().port1, { postMessage: (m: unknown) => void posted.push(m) });
  Object.defineProperty(frame, "contentWindow", { value: inside });
  const from = (data: unknown) =>
    window.dispatchEvent(new MessageEvent("message", { data, origin: "https://support.example.com", source: inside }));
  const site = (window as unknown as { MeroSupport: { open(): void; identify(who: unknown): void; logout(): void } }).MeroSupport;
  const after = (act: () => void) => {
    posted.length = 0;
    act();
    return [...posted];
  };
  const jane = { userId: "user-7", hash: "a" };
  const joe = { userId: "user-8", hash: "b" };

  // Signed in and out before the frame is there: only the sign-out is left to say.
  site.identify(jane);
  site.logout();
  expect(after(() => from({ type: "ready" }))).toEqual([{ type: "logout" }]);
  from({ type: "restart", why: "logout" });
  expect(after(() => from({ type: "ready" }))).toEqual([{ type: "closed" }]);

  // Another user's identify: said again to the new visitor, once.
  site.open();
  expect(after(() => site.identify(joe))).toEqual([{ type: "identify", who: joe }]);
  from({ type: "restart", why: "other-user" });
  expect(after(() => from({ type: "ready" }))).toEqual([{ type: "open" }, { type: "identify", who: joe }]);
  from({ type: "restart", why: "other-user" });
  expect(after(() => from({ type: "ready" }))).toEqual([{ type: "open" }]);

  // Signed out in another tab: this page's user is not said again.
  site.identify(jane);
  from({ type: "restart", why: "other-tab" });
  expect(after(() => from({ type: "ready" }))).toEqual([{ type: "open" }]);
  // Signed out and in as someone else before the frame is back.
  site.logout();
  site.identify(joe);
  from({ type: "restart", why: "logout" });
  expect(after(() => from({ type: "ready" }))).toEqual([{ type: "open" }, { type: "identify", who: joe }]);
});
