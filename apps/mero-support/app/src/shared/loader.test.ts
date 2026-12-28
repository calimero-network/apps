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
