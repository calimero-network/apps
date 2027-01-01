import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HYPERFEED_NAMES, packageTitle } from "@calimero-apps/connect";
import { CATALOG } from "./catalog";

const ROOT = join(import.meta.dirname, "../..");
const OURS = CATALOG.flatMap((a) => (a.package ? [{ ...a, package: a.package }] : []));

/** The lists that cannot read the catalogue: another package's, and the contract's. An app missing from one fails here. */
describe("the catalogue", () => {
  it("has every app with an address of Hyperfeed's, under the same name", () => {
    const { "com.calimero.hyperfeed": _itself, ...names } = HYPERFEED_NAMES;
    expect(Object.fromEntries(OURS.map((a) => [a.package, a.key]))).toEqual(names);
  });

  it.each(OURS.map((a) => [a.name, a] as const))("calls %s what its organization does, and ships its icon", (name, a) => {
    expect(packageTitle(a.package)).toBe(`Hyperfeed ${name}`);
    expect(existsSync(join(ROOT, `app/public/app-icons/${a.key}.png`))).toBe(true);
  });

  it("knows every app the contract calls", () => {
    const uses = readFileSync(join(ROOT, "logic/Cargo.toml"), "utf8").matchAll(/^\w+ = \{ package = "([^"]+)".* mode = "attach"/gm);
    const called = [...uses].map((m) => m[1]);
    expect(called.length).toBeGreaterThan(0);
    expect(OURS.map((a) => a.package)).toEqual(expect.arrayContaining(called));
  });
});
