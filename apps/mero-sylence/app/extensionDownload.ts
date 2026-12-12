/**
 * The browser extension, zipped, served beside the page at
 * `sylence-extension.zip`: the landing page's download. Until Sylence is in
 * the Chrome Web Store, people install it with "Load unpacked"; the zip is the
 * built `../extension/dist`, whose manifest `key` keeps the extension's id, so
 * its sign-in callback works the same as a store install.
 *
 * In development the zip is made on each request from whatever `dist` holds
 * (`pnpm -F mero-sylence-extension build`); a build emits it as an asset and
 * fails without a built extension, so a release never ships a page whose
 * download is missing.
 *
 * The page a Cloud node serves (`VITE_CALIMERO_TARGET=cloud`, packed into the
 * `.mpk`) carries no zip: a node serves no `.zip` (`meroctl app pack` refuses
 * the bundle, `FRONTEND_UNSUPPORTED_TYPE`). Its download link is the
 * `sylence-extension` GitHub release's asset instead ({@link releaseZipUrl}),
 * which `.github/workflows/sylence-extension.yml` keeps current: the staging
 * build (`VITE_CALIMERO_ENV=staging`) links the extension built for staging.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { zipSync } from "fflate";
import type { Plugin } from "vite";

export const ZIP_NAME = "sylence-extension.zip";

/** The extension built for Calimero Cloud's staging (`VITE_CALIMERO_ENV=staging`). */
export const STAGING_ZIP_NAME = "sylence-extension-staging.zip";

const RELEASE = "https://github.com/calimero-network/apps/releases/download/sylence-extension";

/** Where a production Cloud node's page downloads the extension (`.github/workflows/sylence-extension.yml`). */
export const RELEASE_ZIP_URL = `${RELEASE}/${ZIP_NAME}`;

/** Where a staging Cloud node's page downloads it: the build that signs in on staging. */
export const STAGING_RELEASE_ZIP_URL = `${RELEASE}/${STAGING_ZIP_NAME}`;

/** Whether the build is for Calimero Cloud's staging (`VITE_CALIMERO_ENV`, as packages/connect reads it). */
export function forStaging(env: Record<string, string | undefined> = process.env): boolean {
  return env.VITE_CALIMERO_ENV?.trim() === "staging";
}

/** The release asset a Cloud node's page links, for the build's Calimero Cloud. */
export function releaseZipUrl(env: Record<string, string | undefined> = process.env): string {
  return forStaging(env) ? STAGING_RELEASE_ZIP_URL : RELEASE_ZIP_URL;
}

/** The download link the build's page carries: the release's asset on a Cloud node, else the zip beside it. */
export function extensionZipUrl(env: Record<string, string | undefined> = process.env): string {
  return servedByNode(env) ? releaseZipUrl(env) : `./${ZIP_NAME}`;
}

/** A build for a Cloud node's bundle, which cannot carry the zip. */
export function servedByNode(env: Record<string, string | undefined> = process.env): boolean {
  return env.VITE_CALIMERO_TARGET === "cloud";
}

function files(dir: string, root = dir, out: Record<string, Uint8Array> = {}): Record<string, Uint8Array> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, root, out);
    else out[`sylence/${relative(root, path).split("\\").join("/")}`] = readFileSync(path);
  }
  return out;
}

/** The zip of a built extension at `dist`, everything under one `sylence/` folder. */
export function zipExtension(dist: string): Uint8Array {
  if (!existsSync(join(dist, "manifest.json"))) {
    throw new Error(`no built extension at ${dist}: run pnpm -F mero-sylence-extension build`);
  }
  return zipSync(files(dist), { level: 9 });
}

/** The extension's version, from its package.json. */
export function extensionVersion(extensionDir: string): string {
  return (JSON.parse(readFileSync(join(extensionDir, "package.json"), "utf8")) as { version: string }).version;
}

export function extensionDownload(extensionDir = resolve(__dirname, "../extension")): Plugin {
  const dist = join(extensionDir, "dist");
  return {
    name: "sylence-extension-download",
    config: () => ({
      define: {
        __EXTENSION_VERSION__: JSON.stringify(extensionVersion(extensionDir)),
        __EXTENSION_ZIP__: JSON.stringify(extensionZipUrl()),
      },
    }),
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url || !req.url.split("?")[0]!.endsWith(`/${ZIP_NAME}`)) return next();
        try {
          const zip = zipExtension(dist);
          res.setHeader("Content-Type", "application/zip");
          res.setHeader("Content-Disposition", `attachment; filename="${ZIP_NAME}"`);
          res.end(Buffer.from(zip));
        } catch (e) {
          res.statusCode = 404;
          res.end(e instanceof Error ? e.message : String(e));
        }
      });
    },
    generateBundle() {
      if (servedByNode()) return;
      this.emitFile({ type: "asset", fileName: ZIP_NAME, source: zipExtension(dist) });
    },
  };
}
