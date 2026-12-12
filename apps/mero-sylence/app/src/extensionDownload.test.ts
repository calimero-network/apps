// @vitest-environment node
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { extensionVersion, zipExtension } from "../extensionDownload";

describe("the extension download", () => {
  it("zips the built extension under one sylence/ folder", () => {
    const dir = mkdtempSync(join(tmpdir(), "mm-ext-"));
    mkdirSync(join(dir, "dist", "icons"), { recursive: true });
    writeFileSync(join(dir, "dist", "manifest.json"), '{"name":"Sylence"}');
    writeFileSync(join(dir, "dist", "icons", "icon-16.png"), "png");
    writeFileSync(join(dir, "package.json"), '{"version":"0.3.1"}');
    const files = unzipSync(zipExtension(join(dir, "dist")));
    expect(Object.keys(files).sort()).toEqual(["sylence/icons/icon-16.png", "sylence/manifest.json"]);
    expect(new TextDecoder().decode(files["sylence/manifest.json"])).toBe('{"name":"Sylence"}');
    expect(extensionVersion(dir)).toBe("0.3.1");
  });

  it("refuses a folder with no built extension", () => {
    expect(() => zipExtension(mkdtempSync(join(tmpdir(), "mm-empty-")))).toThrow(/no built extension/);
  });
});

describe("the Cloud node's page", () => {
  it("is built without the zip (a node serves none) and links the GitHub release's copy", async () => {
    const { servedByNode, RELEASE_ZIP_URL, ZIP_NAME } = await import("../extensionDownload");
    expect(servedByNode({ VITE_CALIMERO_TARGET: "cloud" })).toBe(true);
    expect(servedByNode({})).toBe(false);
    expect(RELEASE_ZIP_URL).toBe(`https://github.com/calimero-network/apps/releases/download/sylence-extension/${ZIP_NAME}`);
  });

  it("links the production zip on production and the staging zip on staging (VITE_CALIMERO_ENV)", async () => {
    const { extensionZipUrl } = await import("../extensionDownload");
    const release = "https://github.com/calimero-network/apps/releases/download/sylence-extension";
    expect(extensionZipUrl({ VITE_CALIMERO_TARGET: "cloud" })).toBe(`${release}/sylence-extension.zip`);
    expect(extensionZipUrl({ VITE_CALIMERO_TARGET: "cloud", VITE_CALIMERO_ENV: "production" })).toBe(`${release}/sylence-extension.zip`);
    expect(extensionZipUrl({ VITE_CALIMERO_TARGET: "cloud", VITE_CALIMERO_ENV: "staging" })).toBe(`${release}/sylence-extension-staging.zip`);
    // Not on a node: the zip built beside the page, whichever Cloud.
    expect(extensionZipUrl({ VITE_CALIMERO_ENV: "staging" })).toBe("./sylence-extension.zip");
    expect(extensionZipUrl({})).toBe("./sylence-extension.zip");
  });
});
