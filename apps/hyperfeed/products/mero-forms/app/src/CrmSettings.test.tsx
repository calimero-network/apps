import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withRoutes } from "@calimero-apps/connect/testing";

import { NO_LINK } from "./lib/crm";
import type { FormView } from "./formsApi";
import { fakeWorkspace } from "./test/workspace";

const CRM = "http://crm.test";
vi.stubEnv("VITE_CALIMERO_APP_ORIGINS", JSON.stringify({ "com.calimero.mero-crm": CRM }));
// No CRM in the cluster's package list: only the development origin names its page.
const client = withRoutes({
  getPackage: async () => {
    throw new Error("no packages here");
  },
});
vi.mock("./sessionContext", () => ({ useSignedIn: () => ({ client, target: null }) }));
const { CrmSettings } = await import("./CrmSettings");

const FORM = {
  id: "f0",
  title: "Contact",
  fields: [
    { id: "name", kind: "text", label: "Name", help: "", required: true, options: [] },
    { id: "email", kind: "email", label: "Email", help: "", required: true, options: [] },
  ],
  crm: NO_LINK,
} as unknown as FormView;

function open() {
  const contract = fakeWorkspace({ workspaceName: () => "Marketing", setCrmLink: () => ({ id: "f0", fields: [] }) });
  render(<CrmSettings form={FORM} workspace={contract.workspace} appId="app-forms-1" org="org-1" />);
  return contract;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("choosing a pipeline on Hyperfeed CRM's own page", () => {
  it("offers this workspace to that page only, and sends new responses there from then on", async () => {
    const popup = { postMessage: vi.fn() };
    const opened = vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
    const { sent } = open();
    await waitFor(() => expect(sent.some((c) => c.method === "workspaceName")).toBe(true));
    fireEvent.click(await screen.findByRole("button", { name: "Choose a pipeline" }));
    expect(opened).toHaveBeenCalledWith(`${CRM}/#connect-forms`, "_blank");

    const say = (origin: string, data: object) => window.dispatchEvent(new MessageEvent("message", { origin, source: popup as never, data }));
    const chosen = { type: "calimero:forms-done", pipeline: "crm-1", pipelineName: "Sales", stage: "s1", stageName: "Lead in" };
    say(CRM, { type: "calimero:forms-hello" });
    expect(popup.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ app: "app-forms-1", name: "Marketing", org: "org-1", form: "Contact" }),
      CRM,
    );
    say("http://elsewhere.test", chosen);
    expect(sent.some((c) => c.method === "setCrmLink")).toBe(false);
    say(CRM, chosen);
    await waitFor(() =>
      expect(sent.find((c) => c.method === "setCrmLink")?.args).toMatchObject({
        formId: "f0",
        link: { contextId: "crm-1", stageId: "s1", pipelineName: "Sales", stageName: "Lead in", nameField: "name", emailField: "email", automatic: true },
      }),
    );
  });

  it("says when the browser blocked the page", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Choose a pipeline" }));
    expect(screen.getByText(/browser blocked/)).toBeTruthy();
  });
});
