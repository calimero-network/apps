import { afterEach, describe, expect, it } from "vitest";
import { AiError, CLOUD_AI_READY, NO_ANSWER_CODE, aiErrorOf, aiFailureNotice, codeOfError, getAnalyzeWith, setAnalyzeWith, storedAnalyzeWith } from "./analyzeWith";

describe("the remembered model, per task", () => {
  afterEach(() => localStorage.clear());

  it("starts each task on the shared choice earlier versions kept", () => {
    setAnalyzeWith("cloud");
    expect(storedAnalyzeWith("summary")).toBe("cloud");
    expect(storedAnalyzeWith("actions")).toBe("cloud");
    expect(storedAnalyzeWith("analyze")).toBe("cloud");
    localStorage.clear();
    expect(storedAnalyzeWith("summary")).toBe("local");
  });

  it("keeps each task's choice apart from the others'", () => {
    setAnalyzeWith("cloud");
    setAnalyzeWith("local", "summary");
    setAnalyzeWith("cloud", "actions");
    setAnalyzeWith("local", "analyze");
    expect(storedAnalyzeWith("summary")).toBe("local");
    expect(storedAnalyzeWith("actions")).toBe("cloud");
    expect(storedAnalyzeWith("analyze")).toBe("local");
    // The shared one, for uploads and reviews, is untouched.
    expect(storedAnalyzeWith()).toBe("cloud");
    setAnalyzeWith("cloud", "summary");
    expect(storedAnalyzeWith("summary")).toBe("cloud");
    expect(storedAnalyzeWith("analyze")).toBe("local");
  });

  it("starts on this laptop whatever was kept while Cloud AI can't be picked", () => {
    setAnalyzeWith("cloud", "summary");
    expect(getAnalyzeWith("summary")).toBe(CLOUD_AI_READY ? "cloud" : "local");
  });
});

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
