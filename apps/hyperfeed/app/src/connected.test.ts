import { describe, expect, it, vi } from "vitest";
import { connectedCalls, named, namePeople, sendsItself } from "./connected";
import type { ConnectionView } from "./generated/client";
import type { FeedItem } from "./hyperfeedTypes";

const general: ConnectionView = { app_id: "c1", app: "chat", name: "#general", added_at: 1 } as unknown as ConnectionView;
const refused = (error: string, message = "") => Object.assign(new Error("the app refused the call"), { appCode: "XcallFailed", fields: { error, message } });

function setup(answers: (string | Error)[], allowed = true) {
  const callApp = vi.fn(async (_: unknown) => {
    const a = answers.shift();
    if (a instanceof Error) throw a;
    return a ?? "null";
  });
  const allow = vi.fn(async () => allowed);
  const others = { call: vi.fn(async () => "direct") };
  const call = connectedCalls({ connections: async () => [general], callApp }, others, allow);
  return { call, callApp, allow, others };
}

it("leaves to a connected app only the rows that app sends", () => {
  expect(sendsItself("calendar", "CalendarEventCreated")).toBe(true);
  expect(sendsItself("crm", "NoteChanged")).toBe(true);
  // Only the page sees these: dropping them would lose them.
  expect(sendsItself("pass", "SecretChanged")).toBe(false);
  expect(sendsItself("vote", "MessageSent")).toBe(false);
});

describe("answering in a connected app", () => {
  it("goes through the feed, as the app names things", async () => {
    const { call, callApp, allow, others } = setup(['{"id":"m1"}']);
    expect(await call("c1", "send_message", { message: "hi", parent_message: null })).toEqual({ id: "m1" });
    expect(callApp).toHaveBeenCalledWith({ app: "c1", method: "sendMessage", args: '{"message":"hi","parentMessage":null}' });
    expect(allow).not.toHaveBeenCalled();
    expect(others.call).not.toHaveBeenCalled();
  });

  it("asks you the first time, then sends it", async () => {
    const { call, callApp, allow } = setup([refused("DELEGATION_REQUIRED"), '"sent"']);
    expect(await call("c1", "send_message", { message: "hi" })).toBe("sent");
    expect(allow).toHaveBeenCalledWith(general);
    expect(callApp).toHaveBeenCalledTimes(2);
  });

  it("sends nothing when you say no", async () => {
    const { call, callApp } = setup([refused("DELEGATION_REQUIRED")], false);
    await expect(call("c1", "send_message", {})).rejects.toThrow("Not sent");
    expect(callApp).toHaveBeenCalledTimes(1);
  });

  it("gives the app's own refusal, and never asks for permission over it", async () => {
    const { call, allow } = setup([refused("APP_ERROR", "You are banned")]);
    await expect(call("c1", "send_message", {})).rejects.toThrow("You are banned");
    expect(allow).not.toHaveBeenCalled();
    const nested = Object.assign(new Error("the app refused the call"), {
      appCode: "XcallFailed",
      fields: { code: "BadArgs", fields: { message: "timestamp: expected a decimal string" } },
    });
    await expect(setup([nested]).call("c1", "send_message", {})).rejects.toThrow("timestamp: expected");
  });

  it("calls an app that is not connected directly", async () => {
    const { call, callApp } = setup([]);
    expect(await call("other", "vote", {})).toBe("direct");
    expect(callApp).not.toHaveBeenCalled();
  });
});

describe("who a row is from", () => {
  const item = (from: string, fields: object | string) =>
    ({ from, fields: typeof fields === "string" ? fields : JSON.stringify(fields) }) as FeedItem;

  it("is named from the organization only where the app gave an account", async () => {
    const nameOf = async (a: string) => (a === "acc-ana" ? "Ana" : "");
    const out = await named(
      [item("", { from_id: "acc-ana" }), item("", { from_id: "acc-x" }), item("Bo", { from_id: "acc-ana" }), item("", "not json")],
      nameOf,
    );
    expect(out.map((i) => i.from)).toEqual(["Ana", "Someone", "Bo", ""]);
    expect(JSON.parse(out[0]!.fields)).toEqual({ from_id: "acc-ana", from: "Ana" });
  });
});

describe("the people Hyperfeed's model writes about", () => {
  it("are named on the page, by the end of their account", async () => {
    const nameOf = async (id: string) => ("account-0123456789ab".endsWith(id) ? "Ann" : "");
    expect(await namePeople("Thanks {{0123456789ab}}, {{ffffffffffff}} is in. {{x}}", nameOf)).toBe("Thanks Ann, someone is in. {{x}}");
  });
});
