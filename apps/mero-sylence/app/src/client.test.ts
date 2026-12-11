import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CalimeroClient } from "@calimero-network/mero-js";
import { describe, expect, it, vi } from "vitest";

import { MeroSylenceClient, type AppTransport } from "./generated/client";
import { withRoutes } from "@calimero-apps/connect/testing";
import { explainCode, failureOfError } from "../../extension/src/lib/cloudAi";
import { explainError } from "./lib/analyzeWith";
import { sylenceClient } from "./sylenceApi";

/**
 * `src/generated/client.ts` is `meroctl app codegen`'s output for the
 * committed ABI (`logic/res/abi.json`, which CI rebuilds and diffs); CI also
 * regenerates the client and fails when it is stale. These tests are the same
 * promise without a Rust toolchain: the class the UI calls covers exactly the
 * contract, routes each method the way the node runs it, and keeps the stored
 * session current.
 */
const abi = JSON.parse(readFileSync(resolve(__dirname, "../../logic/res/abi.json"), "utf8")) as {
  methods: Record<string, { kind: string; params: Array<[string, string]>; allowAction?: boolean }>;
};
// What a client calls: not `init`, not an action (the node runs it), and not a method only the
// app's own actions reach (`allowAction`).
const methods = Object.entries(abi.methods).filter(([, m]) => m.kind !== "init" && m.kind !== "action" && !m.allowAction);

// A signed-in mero-js client is what useWorkspace.ts (through sylenceTransport) hands the class: if mero-js's
// `apps.call` / `apps.view` / `events` drift from the generated `AppTransport`,
// this stops compiling (`tsc -b` covers the tests).
const _fits = (client: CalimeroClient): AppTransport => client;
void _fits;

/** The class's own methods, `events` aside. */
const ownMethods = Object.getOwnPropertyNames(MeroSylenceClient.prototype)
  .filter((name) => name !== "constructor" && name !== "events")
  .sort();

/** Calls `name` with every parameter the ABI declares, set to `"x"`. */
function invoke(c: MeroSylenceClient, name: string, params: Array<[string, string]>): Promise<unknown> {
  const method = (c as unknown as Record<string, ((...args: unknown[]) => Promise<unknown>) | undefined>)[name];
  if (!method) throw new Error(`MeroSylenceClient has no method ${name}`);
  const out = params.length ? method.call(c, Object.fromEntries(params.map(([p]) => [p, "x"]))) : method.call(c);
  // A stream view answers a generator: read it to the end.
  if (out && typeof (out as unknown as AsyncIterable<unknown>)[Symbol.asyncIterator] === "function") {
    return (async () => {
      for await (const _chunk of out as unknown as AsyncIterable<unknown>);
    })();
  }
  return out;
}

describe("the generated client covers the contract", () => {
  it("has exactly the contract's methods", () => {
    expect(ownMethods).toEqual(methods.map(([name]) => name).sort());
    expect(Object.values(abi.methods).filter((m) => m.kind === "init")).toHaveLength(1);
  });

  it("sends calls through the log and views as views, with the ABI's parameter names", async () => {
    const sent = new Map<string, { route: string; args: string[] }>();
    const record = (route: string) => async (_app: string, method: string, args: unknown = {}) => {
      sent.set(method, { route, args: Object.keys(args as object).sort() });
      return { index: 1, result: null, events: [] };
    };
    // A byte-body call (`audioPart`) is a call whose bytes are its body; a stream view (`audio`) a view.
    const callWithBody = vi.fn(async (app: string, method: string, args: unknown) => record("call")(app, method, args));
    const viewStream = vi.fn(async function* (app: string, method: string, args: unknown) {
      await record("view")(app, method, args);
      yield new Uint8Array(0);
      return { size: 0, sha256: "" };
    });
    const c = new MeroSylenceClient(
      Object.assign(withRoutes({ call: vi.fn(record("call")), view: vi.fn(record("view")) }), { callWithBody, viewStream }) as never,
      "app-1",
    );
    await Promise.all(methods.map(([name, m]) => invoke(c, name, m.params)));
    for (const [name, m] of methods) {
      expect(sent.get(name), name).toEqual({ route: m.kind, args: m.params.map(([p]) => p).sort() });
    }
  });

  it("runs `after` after every request, refused ones included", async () => {
    const call = vi.fn().mockResolvedValue({ index: 1, result: "r1", events: [] });
    const view = vi.fn().mockResolvedValueOnce({ index: 1, result: "r2" }).mockRejectedValue(new Error("boom"));
    const after = vi.fn();
    const c = new MeroSylenceClient(withRoutes({ call, view }), "app-1", { after });

    expect(await c.startMeeting({ title: "t", platform: "meet", url: "", model: "m", language: "" })).toBe("r1");
    expect(call).toHaveBeenCalledWith("app-1", "startMeeting", { title: "t", platform: "meet", url: "", model: "m", language: "" });
    expect(await c.myAccount()).toBe("r2");
    expect(view).toHaveBeenCalledWith("app-1", "myAccount", {});
    await expect(c.listMeetings()).rejects.toThrow("boom");
    expect(after).toHaveBeenCalledTimes(3);
  });

  it("keeps a refusal's code and fields, so a thrown Cloud AI failure is explained by its code", async () => {
    const refusal = Object.assign(new Error("CloudAi"), {
      appCode: "CloudAi",
      fields: { code: "not_linked", fatal: true, message: "the node's own text" },
    });
    const c = sylenceClient(withRoutes({ call: vi.fn().mockRejectedValue(refusal) }), "app-1");
    const thrown = await c.analyzeWithAi({ meetingId: "m", model: "x" }).catch((e: unknown) => e);
    expect(failureOfError(thrown)).toEqual({ code: "not_linked", fatal: true });
    expect(explainError(thrown)).toBe(explainCode("not_linked"));
  });

  it("puts a contract refusal's own words as a sentence", async () => {
    const refusal = Object.assign(new Error("Refused"), { appCode: "Refused", fields: { message: "no call in this collection has been read yet" } });
    const c = sylenceClient(withRoutes({ call: vi.fn().mockRejectedValue(refusal) }), "app-1");
    const thrown = await c.rankWithAi({ folderId: "f", model: "x", key: "k" }).catch((e: unknown) => e);
    expect(explainError(thrown)).toBe("No call in this collection has been read yet.");
  });

  it("reads the workspace's events from the app's stream", async () => {
    const data = { meetingId: "x", from: 0, to: 2 };
    const events = vi.fn(async function* () {
      yield { id: "1", kind: "TranscriptChanged", data };
    });
    const c = new MeroSylenceClient(withRoutes({ events }), "app-1");
    const seen = [];
    for await (const event of c.events()) seen.push(event);
    expect(seen).toEqual([{ id: "1", kind: "TranscriptChanged", data }]);
    expect(events).toHaveBeenCalledWith("app-1", 0, undefined);
  });
});
