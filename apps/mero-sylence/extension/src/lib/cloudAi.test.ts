import { describe, expect, it } from "vitest";
import abi from "../../../logic/calimero/abi/inference.json";
import { CLOUD_AI_DEADLINE_MS, GENERIC, UNKNOWN_FAILURE, explainCode, failureOfError, failureOfReason, pieceTaken } from "./cloudAi";

const appError = (appCode: string, fields: Record<string, unknown>) => Object.assign(new Error(appCode), { appCode, fields });

describe("the Cloud AI deadline", () => {
  it("follows Private Inference's send action, with time for the answer to be read", () => {
    const wallMs = abi.methods.send.action.wallSecs * 1_000;
    expect(wallMs).toBeGreaterThan(0);
    expect(CLOUD_AI_DEADLINE_MS).toBeGreaterThan(wallMs);
    expect(CLOUD_AI_DEADLINE_MS - wallMs).toBeLessThanOrEqual(60_000);
  });
});

describe("reading a failure", () => {
  it("takes the code and fatal from a CloudAi error a call threw", () => {
    expect(failureOfError(appError("CloudAi", { code: "no_access", fatal: true, message: "x" }))).toEqual({ code: "no_access", fatal: true });
    expect(failureOfError(appError("Refused", { message: "NoAccess: x" }))).toBe(UNKNOWN_FAILURE);
    expect(failureOfError(new Error("offline"))).toBe(UNKNOWN_FAILURE);
  });

  it("takes them from an ActionFailed reason in the node's { code, fields } shape, never from its words", () => {
    const reason = JSON.stringify({ code: "CloudAi", fields: { code: "egress_off", fatal: true, message: "m" } });
    expect(failureOfReason(reason)).toEqual({ code: "egress_off", fatal: true });
    expect(failureOfReason("NotApproved: https://host/")).toBe(UNKNOWN_FAILURE);
    expect(failureOfReason('{"kind":"Timeout","detail":"x"}')).toBe(UNKNOWN_FAILURE);
  });

  it("reads a piece already out or done as a state with its action", () => {
    expect(pieceTaken(appError("PieceTaken", { status: "sent", actionId: "a.1", message: "m" }))).toEqual({ status: "sent", actionId: "a.1" });
    expect(pieceTaken(appError("Refused", { message: "this piece is being transcribed" }))).toBeNull();
  });
});

describe("what a failure says", () => {
  it("has one sentence per code and one generic sentence for any other", () => {
    expect(explainCode("not_approved")).toBe("Cloud AI isn't turned on for this workspace, so nothing was sent.");
    expect(explainCode("timed_out")).toBe("Cloud AI took too long to answer, so nothing was saved. Try again.");
    expect(explainCode("something_new")).toBe(GENERIC);
    expect(explainCode("failed")).toBe(GENERIC);
  });
});
