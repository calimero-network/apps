/**
 * A Hyperfeed row opens its response: the workspace and form it is in, with
 * that response open. The whole app on a mocked CalimeroClient.
 */
import { StrictMode, type ComponentType } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { CalimeroSession } from "@calimero-network/mero-js";
import { SessionStore, captureOpenAt, openAtPending, resolveTarget } from "@calimero-apps/connect";
import { withRoutes } from "@calimero-apps/connect/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { APP, type SessionDeps } from "./session";
import { getActive } from "./lib/workspaceStore";

vi.mock("./pages/landing/LandingPage", () => ({
  default: ({ onConnect }: { onConnect?: () => void }) => (
    <button type="button" onClick={onConnect}>
      Landing sign in
    </button>
  ),
}));

// By glob: the test project leaves App.tsx out, with the generated landing page it imports.
const pages = import.meta.glob<{ App: ComponentType<{ deps: SessionDeps }> }>("./App.tsx");

const SESSION: CalimeroSession = { accountId: "acct-me", sessionToken: "s", refreshToken: "r", expiresAt: 9e12 };
const ENV = { DEV: true, VITE_CALIMERO_BUNDLE: "bundle-hash" };
const SLOW = { timeout: 4_000 };

const FORM = {
  id: "f0a1", title: "Contact", description: "", open: true, public: false, link_cap: 0, captcha_key: "",
  fields: [{ id: "name", kind: "text", label: "Name", required: true, options: [], placeholder: "", help: "" }],
  crm: { context_id: "", stage_id: "", name_field: "", email_field: "", phone_field: "", organization_field: "", title_field: "", automatic: false, pipeline_name: "", stage_name: "" },
  created_at: "1", created_by: "acct-me", updated_at: "1",
};
const response = (id: string, name: string) => ({
  id, form_id: FORM.id, answers: [{ field_id: "name", label: "Name", kind: "text", values: [name] }],
  source: "", created_at: "1", submitted_by: "acct-x", link: "", archived: false,
  crm_deal: "", crm_sent_at: "0", crm_sent_by: "", crm_asked_at: "0", crm_error: "",
});

async function open(query: string, signedIn = true) {
  window.history.replaceState(null, "", `/${query}`);
  captureOpenAt();
  if (signedIn) new SessionStore(APP, resolveTarget(ENV), localStorage).save(SESSION);
  let session: CalimeroSession | undefined;
  const app = (appId: string, org: string) => ({
    appId, name: appId, owner: "acct-me", org, bundle: "bundle-hash", package: null, version: null,
  });
  const answers: Record<string, unknown> = {
    myAccount: "acct-me", amITeam: true, amIAdmin: false, workspaceName: "Marketing", getForm: FORM,
    listForms: [], listResponses: [response("aa11", "Ada Lovelace"), response("bb22", "Bo Diddley")],
  };
  const client = withRoutes({
    get session() {
      return session;
    },
    useSession: vi.fn((s: CalimeroSession) => {
      session = s;
    }),
    signIn: vi.fn(async () => (session = SESSION)),
    signOut: vi.fn(async () => undefined),
    me: vi.fn(async () => ({
      accountId: "acct-me",
      orgs: ["org-1", "org-2"].map((orgId) => ({ orgId, name: orgId, role: "member" })),
    })),
    getOrg: vi.fn(async () => ({ members: { "acct-me": "member" }, memberMetadata: { "acct-me": { name: "Ann" } } })),
    listApps: vi.fn(async () => [app("forms-1", "org-1"), app("forms-2", "org-2")]),
    call: vi.fn(async () => ({ index: 1, result: null, events: [] })),
    view: vi.fn(async (_app: string, method: string) => ({ index: 1, result: answers[method] ?? null })),
    events: vi.fn(async function* () {}),
  });
  const { App } = await pages["./App.tsx"]!();
  render(
    <StrictMode>
      <App deps={{ env: ENV, makeClient: async () => withRoutes(client), passkey: () => ({}) as never }} />
    </StrictMode>,
  );
  return client;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(cleanup);

describe("a place a Hyperfeed row opens", () => {
  it("is the response, open on its form in its own workspace; closing it leaves the form", async () => {
    const client = await open("?open=forms-2&item=f0a1:bb22");
    expect(await screen.findByRole("dialog", { name: "response from Bo Diddley" }, SLOW)).toBeTruthy();
    expect(getActive()).toEqual({ appId: "forms-2", org: "org-2" });
    expect(client.view.mock.calls.some(([app]) => app === "forms-1")).toBe(false);
    expect(openAtPending()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(window.location.hash).toBe("#/form/f0a1/responses");
  });

  it("is opened after a sign-in too", async () => {
    await open("?open=forms-2&item=f0a1:aa11", false);
    fireEvent.click(await screen.findByText("Landing sign in", {}, SLOW));
    fireEvent.click(await screen.findByTestId("signin-passkey", {}, SLOW));
    expect(await screen.findByRole("dialog", { name: "response from Ada Lovelace" }, SLOW)).toBeTruthy();
  });

  it("is the usual front page when it names nothing this person reaches", async () => {
    await open("?open=forms-gone&item=f0a1:aa11");
    expect(await screen.findByText("Join with an invitation", {}, SLOW)).toBeTruthy();
    expect(getActive()).toBeNull();
    expect(openAtPending()).toBeNull();
  });
});
