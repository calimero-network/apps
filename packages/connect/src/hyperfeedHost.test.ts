import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { HYPERFEED_NAMES } from "./hyperfeedHost";

const APPS = join(import.meta.dirname, "../../../apps");
const HOMES = [APPS, join(APPS, "hyperfeed/products")];

describe("Hyperfeed's addresses", () => {
  it("names packages this repository ships, each once", () => {
    const shipped = HOMES.flatMap((home) => readdirSync(home).map((app) => join(home, app, "logic/Cargo.toml")))
      .filter((file) => existsSync(file))
      .map((file) => /^package\s*=\s*"(.+)"/m.exec(readFileSync(file, "utf8"))?.[1]);
    for (const pkg of Object.keys(HYPERFEED_NAMES)) expect(shipped).toContain(pkg);
    const names = Object.values(HYPERFEED_NAMES);
    expect(new Set(names).size).toBe(names.length);
  });
});
