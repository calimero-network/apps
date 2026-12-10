import { describe, expect, it } from "vitest";

import { SoftPasskey } from "./soft-passkey.ts";
import { STAGING, checkInstalled, directoryNodes, parseIdentity } from "./staging.ts";

const b64urlDecode = (text: string) =>
  Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4)), (c) =>
    c.charCodeAt(0),
  );

/** The counter bytes of an assertion's authenticatorData (after the rp hash and flags). */
const counterOf = (authenticatorData: string) => {
  const d = b64urlDecode(authenticatorData);
  return ((d[33] ?? 0) << 24) | ((d[34] ?? 0) << 16) | ((d[35] ?? 0) << 8) | (d[36] ?? 0);
};

async function storedIdentity() {
  const made = new SoftPasskey(STAGING.rpId, STAGING.origin, { zeroCounter: true });
  await made.create({ challenge: "AAAA", user: { id: "AQID" } });
  return { made, identity: { accountId: "acc-1", credential: await made.toBrowser() } };
}

describe("stored identity", () => {
  it("round-trips: the imported passkey signs as the same credential, its counter at 0", async () => {
    const { made, identity } = await storedIdentity();
    expect(identity.credential.signCount).toBe(0);
    const parsed = parseIdentity(JSON.stringify(identity));
    const passkey = await SoftPasskey.fromBrowser(parsed.credential, STAGING.origin);
    expect(passkey.id).toBe(made.id);
    const first = await passkey.get(new Uint8Array([1]));
    const second = await passkey.get(new Uint8Array([2]));
    expect(counterOf(first.authenticatorData)).toBe(0);
    expect(counterOf(second.authenticatorData)).toBe(0);
    const clientData = JSON.parse(new TextDecoder().decode(b64urlDecode(second.clientDataJson)));
    expect(clientData).toMatchObject({ type: "webauthn.get", origin: STAGING.origin });
  });

  it("a passkey without zeroCounter still counts", async () => {
    const passkey = new SoftPasskey("localhost", "http://localhost:5173");
    await passkey.create({ challenge: "AAAA" });
    expect(counterOf((await passkey.get(new Uint8Array([1]))).authenticatorData)).toBe(1);
  });

  it("refuses a missing, malformed, counted or foreign identity", async () => {
    const { identity } = await storedIdentity();
    expect(() => parseIdentity(undefined)).toThrow(/STAGING_E2E_IDENTITY/);
    expect(() => parseIdentity("{")).toThrow(/not JSON/);
    expect(() => parseIdentity(JSON.stringify({ accountId: "a" }))).toThrow(/is not \{ accountId/);
    expect(() => parseIdentity(JSON.stringify({ ...identity, credential: { ...identity.credential, signCount: 3 } }))).toThrow(
      /is not \{ accountId/,
    );
    expect(() => parseIdentity(JSON.stringify({ ...identity, credential: { ...identity.credential, rpId: "localhost" } }))).toThrow(
      /for localhost/,
    );
    await expect(SoftPasskey.fromBrowser({ ...identity.credential, signCount: 1 }, STAGING.origin)).rejects.toThrow(/counter at 0/);
  });
});

describe("checkInstalled", () => {
  const want = { package: "com.calimero.kv", version: "1.2.3", wasmHash: "ab".repeat(32) };

  it("accepts the planned version running the staged wasm", () => {
    checkInstalled({ package: want.package, version: want.version, signerId: "did:key:x", services: { "": want.wasmHash } } as never, want);
  });

  it("refuses another version, or another wasm", () => {
    expect(() => checkInstalled({ package: want.package, version: "1.2.4", services: { "": want.wasmHash } }, want)).toThrow(/1\.2\.4/);
    expect(() => checkInstalled({ package: want.package, version: want.version, services: { "": "cd".repeat(32) } }, want)).toThrow(
      /another file/,
    );
    expect(() => checkInstalled({ package: want.package, version: want.version }, want)).toThrow(/another file/);
  });
});

describe("directoryNodes", () => {
  const answer = (body: unknown, ok = true) => (async () => ({ ok, status: ok ? 200 : 503, json: async () => body })) as never;

  it("lists https nodes heaviest first, without drained ones", async () => {
    const nodes = await directoryNodes(
      "https://manager.example/api/directory/",
      "c",
      answer({
        nodes: [
          { url: "https://n1", weight: 50 },
          { url: "https://n2", weight: 100 },
          { url: "https://n3", weight: 0 },
          { url: "http://plain", weight: 100 },
        ],
      }),
    );
    expect(nodes).toEqual(["https://n2", "https://n1"]);
  });

  it("refuses an empty or failed directory", async () => {
    await expect(directoryNodes("https://d", "c", answer({ nodes: [] }))).rejects.toThrow(/lists no node/);
    await expect(directoryNodes("https://d", "c", answer({}, false))).rejects.toThrow(/answered 503/);
  });
});
