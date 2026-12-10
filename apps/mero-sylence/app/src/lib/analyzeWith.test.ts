import { describe, expect, it } from "vitest";
import { AiError, NO_ANSWER_CODE, aiErrorOf, aiFailureNotice, codeOfError } from "./analyzeWith";

describe("aiFailureNotice", () => {
  it("picks the callout by the failure's code", () => {
    expect(aiFailureNotice("out_of_requests")).toMatchObject({ title: "Out of Cloud AI calls", buyCredits: true });
    expect(aiFailureNotice(NO_ANSWER_CODE)).toMatchObject({ title: "No answer from Cloud AI yet" });
    expect(aiFailureNotice("not_approved")?.title).toBe("Use the local model for now");
    expect(aiFailureNotice("awaiting_approval")?.title).toBe("Use the local model for now");
  });

  it("says where the model picker is", () => {
    expect(aiFailureNotice("not_approved", "pick Local model here")?.hint).toMatch(/pick Local model here/);
  });

  it("gives no callout for another code, however its message starts", () => {
    expect(aiFailureNotice("busy")).toBeNull();
    expect(aiFailureNotice("failed")).toBeNull();
    expect(aiFailureNotice(null)).toBeNull();
    expect(aiFailureNotice(undefined)).toBeNull();
  });
});

describe("codeOfError", () => {
  it("reads an AiError's code, a Cloud AI refusal's code, else the unknown one", () => {
    expect(codeOfError(new AiError("x", "busy"))).toBe("busy");
    expect(codeOfError({ appCode: "CloudAi", fields: { code: "not_approved" } })).toBe("not_approved");
    expect(codeOfError(new Error("offline"))).toBe("failed");
    expect(aiErrorOf({ appCode: "CloudAi", fields: { code: "not_approved" } }).code).toBe("not_approved");
  });
});
