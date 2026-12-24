/**
 * A Hyperfeed row opens its event: the calendar it is in, on its day, with the
 * event open. The real screens and store on a mocked CalimeroClient.
 */
import { StrictMode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { CalimeroSession } from "@calimero-network/mero-js";
import { SessionStore, captureOpenAt, openAtPending, resolveTarget } from "@calimero-apps/connect";
import { withRoutes } from "@calimero-apps/connect/testing";
import { Provider } from "react-redux";
import { BrowserRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import App from "./App";
import { APP, type SessionDeps } from "./api/session";
import { SessionProvider } from "./api/sessionContext";
import { ModalProvider } from "./providers/ModalProvider";
import { PopupProvider } from "./providers/PopupProvider";
import { ThemeProvider } from "./providers/ThemeProvider";
import { store } from "./store/store";
import { closeModalEdit } from "./store/modals/actions";

vi.mock("./pages/landing/LandingPage", () => ({
  default: ({ onConnect }: { onConnect?: () => void }) => (
    <button type="button" onClick={onConnect}>
      Landing sign in
    </button>
  ),
}));

const ME = "acct-me";
const SESSION: CalimeroSession = { accountId: ME, sessionToken: "s", refreshToken: "r", expiresAt: 9e12 };
const ENV = { DEV: true, VITE_CALIMERO_BUNDLE: "bundle-hash" };
const SLOW = { timeout: 4_000 };

const event = (id: string, title: string, day: string) => ({
  id, title, description: "", owner: ME, peers: [], color: "#4b46f0", event_type: "event",
  start: `${day}T09:00:00.000Z`, end: `${day}T10:00:00.000Z`, created_at: "1", updated_at: "1",
});

function fakeClient(signedIn: boolean) {
  let session: CalimeroSession | undefined;
  if (signedIn) new SessionStore(APP, resolveTarget(ENV), localStorage).save(SESSION);
  const app = (appId: string, org: string) => ({
    appId, name: appId, owner: ME, org, bundle: "bundle-hash", package: null, version: null,
  });
  const answers: Record<string, unknown> = {
    getMembers: [{ id: ME, username: "Ada", joined_at: "1" }],
    getEvents: [event("ev-1", "Standup", "2031-03-12")],
    getPrivateEvents: [event("ev-2", "Intro call", "2032-05-05")],
  };
  return withRoutes({
    get session() {
      return session;
    },
    useSession: vi.fn((s: CalimeroSession) => {
      session = s;
    }),
    signIn: vi.fn(async () => (session = SESSION)),
    signOut: vi.fn(async () => undefined),
    me: vi.fn(async () => ({
      accountId: ME,
      orgs: ["org-1", "org-2"].map((orgId) => ({ orgId, name: orgId, role: "owner" })),
    })),
    getOrg: vi.fn(async () => ({ name: "Team", members: { [ME]: "owner" }, memberMetadata: { [ME]: { name: "Ada" } } })),
    listApps: vi.fn(async () => [app("cal-1", "org-1"), app("cal-2", "org-2")]),
    call: vi.fn(async () => ({ index: 1, result: null, events: [] })),
    view: vi.fn(async (_app: string, method: string) => ({ index: 1, result: answers[method] ?? null })),
    events: vi.fn(async function* () {}),
  });
}

function open(query: string, signedIn = true) {
  window.history.replaceState(null, "", `/${query}`);
  captureOpenAt();
  const client = fakeClient(signedIn);
  const deps: SessionDeps = {
    env: ENV,
    makeClient: async () => withRoutes(client),
    passkey: () => ({ create: vi.fn(), get: vi.fn() }),
  };
  render(
    <StrictMode>
      <SessionProvider deps={deps}>
        <ThemeProvider>
          <Provider store={store}>
            <ModalProvider>
              <PopupProvider>
                <BrowserRouter>
                  <App />
                </BrowserRouter>
              </PopupProvider>
            </ModalProvider>
          </Provider>
        </ThemeProvider>
      </SessionProvider>
    </StrictMode>,
  );
  return client;
}

/** The title in the open event's form. */
const openEvent = (title: string) => screen.findByDisplayValue(title, {}, SLOW);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  store.dispatch(closeModalEdit());
});

describe("a place a Hyperfeed row opens", () => {
  it("is the event in its own calendar, on its day, and only once", async () => {
    open("?open=cal-2&item=ev-1");
    expect(await openEvent("Standup")).toBeTruthy();
    expect(window.location.pathname).toBe("/teams/org-2/calendar/cal-2");
    expect(screen.getAllByText(/Mar.*2031/).length).toBeGreaterThan(0);
    expect(openAtPending()).toBeNull();
    // A reload keeps the history entry: it must not open the event again.
    expect(JSON.stringify(window.history.state)).not.toContain("ev-1");
  });

  it("is a booked meeting too, after a sign-in", async () => {
    open("?open=cal-2&item=ev-2", false);
    fireEvent.click(await screen.findByText("Landing sign in", {}, SLOW));
    fireEvent.click(await screen.findByTestId("signin-passkey", {}, SLOW));
    expect(await openEvent("Intro call")).toBeTruthy();
    expect(window.location.pathname).toBe("/teams/org-2/calendar/cal-2");
  });

  it("is the calendar alone when the event is gone", async () => {
    open("?open=cal-2&item=ev-gone");
    expect(await screen.findByTestId("open-booking-links", {}, SLOW)).toBeTruthy();
    expect(window.location.pathname).toBe("/teams/org-2/calendar/cal-2");
    expect(screen.queryByTestId("event-submit")).toBeNull();
  });

  it("is the usual front page when it names nothing this person reaches", async () => {
    open("?open=cal-gone&item=ev-1");
    await waitFor(() => expect(window.location.pathname).toBe("/teams"), SLOW);
    expect((await screen.findAllByText("org-1", {}, SLOW)).length).toBeGreaterThan(0);
    expect(openAtPending()).toBeNull();
  });
});
