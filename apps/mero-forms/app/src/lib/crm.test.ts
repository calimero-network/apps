import { describe, expect, it } from "vitest";
import { guessMapping, linkTo } from "../CrmSettings";
import { parseRoute, routeHash } from "../route";
import { NO_LINK, crmState, isLinked } from "./crm";

const link = { ...NO_LINK, context_id: "crm-1", stage_id: "stage-lead", name_field: "name" };

describe("the CRM link", () => {
  it("offers to send again once a pipeline is late, not while it may still answer", () => {
    const r = { crm_deal: "", crm_asked_at: 1_000, crm_error: "" };
    expect(crmState(r, 2_000)).toBe("sending");
    expect(crmState(r, 61_001)).toBe("out");
    expect(crmState({ ...r, crm_asked_at: 0, crm_error: "no" })).toBe("refused");
    expect(crmState({ ...r, crm_deal: "d" }, 2_000)).toBe("in");
  });

  it("keeps the mapping when the pipeline changes, and sends by itself when new", () => {
    const choice = { pipeline: "crm-2", pipelineName: "Partners", stage: "s2", stageName: "New" };
    const fields = [{ id: "full_name", kind: "text", label: "", help: "", required: true, options: [] }];
    expect(linkTo({ crm: NO_LINK, fields }, choice)).toMatchObject({ context_id: "crm-2", name_field: "full_name", automatic: true });
    expect(linkTo({ crm: link, fields }, choice)).toMatchObject({ context_id: "crm-2", stage_name: "New", name_field: "name", automatic: false });
  });

  it("knows a linked form", () => {
    expect(isLinked(NO_LINK)).toBe(false);
    expect(isLinked(link)).toBe(true);
  });

  it("guesses which question fills which CRM field", () => {
    expect(
      guessMapping([
        { id: "full_name", kind: "text", label: "", help: "", required: true, options: [] },
        { id: "work_email", kind: "email", label: "", help: "", required: true, options: [] },
        { id: "company", kind: "text", label: "", help: "", required: false, options: [] },
        { id: "tel", kind: "phone", label: "", help: "", required: false, options: [] },
      ]),
    ).toEqual({
      name_field: "full_name",
      email_field: "work_email",
      phone_field: "tel",
      organization_field: "company",
      title_field: "",
    });
  });
});

describe("routes", () => {
  it("round-trips a form tab through the hash", () => {
    const r = { page: "form" as const, id: "abc123", tab: "connect" as const };
    expect(parseRoute(routeHash(r))).toEqual(r);
    const open = { page: "form" as const, id: "abc123", tab: "responses" as const, response: "d4e5" };
    expect(parseRoute(routeHash(open))).toEqual(open);
    expect(parseRoute("#/form/abc123/nope")).toEqual({ page: "form", id: "abc123", tab: "responses" });
    expect(parseRoute("#/form/NOT-HEX")).toEqual({ page: "forms" });
    expect(parseRoute("#/team")).toEqual({ page: "team" });
    expect(parseRoute("")).toEqual({ page: "forms" });
  });
});
