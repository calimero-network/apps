import { CLOUD_ENVIRONMENTS } from "@calimero-network/mero-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildManifest } from "../manifest";

const PRODUCTION_HOSTS = ["apps.calimero.network", "manager.cloud.calimero.network"];
const STAGING_HOSTS = ["staging"];

/** The build's addresses with `VITE_CALIMERO_ENV` set to `env` (unset: `undefined`). */
async function build(env: string | undefined) {
  vi.resetModules();
  if (env !== undefined) vi.stubEnv("VITE_CALIMERO_ENV", env);
  const cloud = await import("./cloud");
  const host = await import("./appHost");
  const settings = await import("../ui/popup/SettingsView");
  const session = await import("./session");
  return {
    cloud,
    addresses: [cloud.APPS_DOMAIN, cloud.DIRECTORY, cloud.REGISTRY, host.APPS_DOMAIN, host.DIRECTORY, await host.appOrigin(), settings.REGISTRY_URL],
    target: session.targetFor("https://node-1.example.calimero.network"),
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("the Calimero Cloud a build signs in to (VITE_CALIMERO_ENV)", () => {
  for (const env of [undefined, "production"]) {
    it(`is production when it is ${env ?? "unset"}: production's addresses only`, async () => {
      const { cloud, addresses, target } = await build(env);
      expect(cloud.STAGING).toBe(false);
      expect(cloud.APPS_DOMAIN).toBe(CLOUD_ENVIRONMENTS.production.appsDomain);
      expect(cloud.DIRECTORY).toBe(`${CLOUD_ENVIRONMENTS.production.directory}/package`);
      expect(cloud.REGISTRY).toBe("https://apps.calimero.network");
      for (const a of addresses) for (const h of STAGING_HOSTS) expect(a).not.toContain(h);
      expect(addresses.at(-1)).toBe("https://apps.calimero.network/apps/com.calimero.sylence");
      expect(target).not.toHaveProperty("environment");
    });
  }

  it("is staging when it says so: staging's addresses only, and staging's node images", async () => {
    const { cloud, addresses, target } = await build("staging");
    expect(cloud.STAGING).toBe(true);
    expect(cloud.APPS_DOMAIN).toBe(CLOUD_ENVIRONMENTS.staging.appsDomain);
    expect(cloud.DIRECTORY).toBe(`${CLOUD_ENVIRONMENTS.staging.directory}/package`);
    expect(cloud.REGISTRY).toBe("https://apps.staging.cloud.calimero.network");
    for (const a of addresses) for (const h of PRODUCTION_HOSTS) expect(a).not.toContain(h);
    expect(addresses.at(-2)).toMatch(/^https:\/\/[a-z2-7]+\.apps\.relay\.staging\.cloud\.calimero\.network$/);
    expect(addresses.at(-1)).toBe("https://apps.staging.cloud.calimero.network/apps/com.calimero.sylence");
    expect(target).toMatchObject({ kind: "cloud", environment: "staging" });
  });

  it("names the staging build apart, with the same key and version", () => {
    const key = "k";
    const prod = buildManifest({ key, version: "0.1.4", store: true });
    const staging = buildManifest({ key, version: "0.1.4", store: true, staging: true });
    expect(prod.name).toBe("Sylence — meeting transcripts");
    expect(staging.name).toBe("Sylence (staging)");
    expect(staging).toEqual({ ...prod, name: "Sylence (staging)" });
  });
});
