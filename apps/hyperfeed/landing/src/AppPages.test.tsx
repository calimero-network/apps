import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { HYPERFEED_NAMES, hyperfeedOrigin } from "@calimero-apps/connect";
import { afterEach, describe, expect, it } from "vitest";
import { withHead } from "../pageHeads";
import { APPS, HEADS } from "./apps.data";
import { Site } from "./Site";

const at = (path: string) => {
  window.history.replaceState(null, "", path);
  render(<Site />);
};

describe("the apps' pages", () => {
  afterEach(cleanup);

  it("has one for every app of Hyperfeed's, at the app's own name", () => {
    const { "com.calimero.hyperfeed": _itself, ...apps } = HYPERFEED_NAMES;
    expect(Object.fromEntries(APPS.map((a) => [a.package, a.slug]))).toEqual(apps);
  });

  it.each(APPS.map((a) => [a.slug, a] as const))("/apps/%s opens the app at its own address", (slug, app) => {
    at(`/apps/${slug}`);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(app.headline);
    for (const link of screen.getAllByRole("link", { name: `Open ${app.name}` })) expect(link.getAttribute("href")).toBe(`${hyperfeedOrigin(app.package)}/`);
    expect(screen.queryByLabelText(app.picture) ?? screen.queryByAltText(app.picture)).toBeTruthy();
    expect(document.title).toContain(app.name);
  });

  it("lists every app, and shows the list for one it does not have", () => {
    at("/apps/nothing");
    expect(window.location.pathname).toBe("/apps");
    for (const { slug, name, summary } of APPS)
      expect(screen.getByRole("link", { name: (link) => link.startsWith(name) && link.endsWith(summary) }).getAttribute("href")).toBe(`/apps/${slug}`);
  });

  it("gives each page the head a shared link shows", () => {
    const html = readFileSync(join(import.meta.dirname, "../index.html"), "utf8");
    const docs = withHead(html, HEADS.find((h) => h.path === "/apps/docs")!);
    expect(docs).toContain("<title>Hyperfeed Docs: Write it together, find it later</title>");
    expect(docs).toContain('content="https://hyperfeed.me/apps/docs"');
    expect(docs).toContain('content="https://hyperfeed.me/og/docs.jpg"');
    expect(docs.match(/og:title/g)).toHaveLength(1);
  });
});
