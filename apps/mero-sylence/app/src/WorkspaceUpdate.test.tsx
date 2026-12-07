import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("./sessionContext", () => ({ useMaybeSignedIn: () => ({ client: session.client }) }));
// The real consent request, without leaving the page (jsdom has no navigation).
vi.mock("@calimero-apps/passkey", async (importOriginal) => {
  const real = await importOriginal<typeof import("@calimero-apps/passkey")>();
  return {
    ...real,
    startUpgrade: (...[client, app, version, returnTo, options]: Parameters<typeof real.startUpgrade>) =>
      real.startUpgrade(client, app, version, returnTo, { ...options, navigate: () => {} }),
  };
});

import { WorkspaceUpdate } from "./WorkspaceUpdate";

const APP = "app-sylence-1";
const PKG = "com.calimero.sylence";

type Link = { name: string; mode: "create" | "attach" | null; inRange: boolean | null };

function fakeClient({ unit, available, links = [] }: { unit: boolean; available: string | null; links?: Link[] }) {
  const pageCreate = vi.fn(async () => ({ requestId: "req-1", url: "https://node.example/consent/req-1" }));
  const linksRead = vi.fn(async () => ({ app: APP, links }));
  session.client = {
    apps: {
      update: vi.fn(async () => ({
        app: APP,
        running: { package: PKG, version: "1.0.0" },
        available: available ? { package: PKG, version: available, source: "release" } : null,
        unit,
        mayApprove: true,
        approvers: "owner-and-admins",
      })),
      links: linksRead,
    },
    consent: { pageCreate },
  };
  return { pageCreate, linksRead };
}

afterEach(() => {
  cleanup();
  session.client = null;
});

describe("WorkspaceUpdate", () => {
  it("asks for the unit's upgrade when the workspace has apps of its own", async () => {
    const { pageCreate } = fakeClient({ unit: true, available: "1.2.0" });
    render(<WorkspaceUpdate appId={APP} />);
    expect(await screen.findByText(/Sylence and its Cloud AI endpoint update together/)).toBeTruthy();
    fireEvent.click(screen.getByTestId("workspace-update-go"));
    await waitFor(() => expect(pageCreate).toHaveBeenCalled());
    expect(pageCreate).toHaveBeenCalledWith({
      body: expect.objectContaining({ kind: "upgradeUnit", subject: { app: APP, toVersion: "1.2.0" } }),
    });
  });

  it("asks for a plain upgrade when the workspace has no apps of its own", async () => {
    const { pageCreate } = fakeClient({ unit: false, available: "1.2.0" });
    render(<WorkspaceUpdate appId={APP} />);
    fireEvent.click(await screen.findByTestId("workspace-update-go"));
    await waitFor(() => expect(pageCreate).toHaveBeenCalled());
    expect(pageCreate).toHaveBeenCalledWith({
      body: expect.objectContaining({ kind: "upgrade", subject: { app: APP, toVersion: "1.2.0" } }),
    });
    expect(screen.queryByText(/Cloud AI endpoint/)).toBeNull();
  });

  it("does not say it runs the newest while its Cloud AI endpoint is out of range, and offers the unit's update", async () => {
    const { pageCreate } = fakeClient({ unit: true, available: null, links: [{ name: "inference", mode: "create", inRange: false }] });
    render(<WorkspaceUpdate appId={APP} />);
    expect(await screen.findByText(/its Cloud AI endpoint has not been updated with it yet/)).toBeTruthy();
    expect(screen.queryByText(/runs the newest/)).toBeNull();
    fireEvent.click(screen.getByTestId("workspace-update-go"));
    await waitFor(() => expect(pageCreate).toHaveBeenCalled());
    expect(pageCreate).toHaveBeenCalledWith({
      body: expect.objectContaining({ kind: "upgradeUnit", subject: { app: APP, toVersion: "1.0.0" } }),
    });
  });

  it("runs the newest when the whole unit is current", async () => {
    const { linksRead } = fakeClient({ unit: true, available: null, links: [{ name: "inference", mode: "create", inRange: true }] });
    render(<WorkspaceUpdate appId={APP} />);
    expect(await screen.findByText(/runs the newest Sylence/)).toBeTruthy();
    expect(linksRead).toHaveBeenCalledWith({ app: APP });
    expect(screen.queryByTestId("workspace-update-go")).toBeNull();
  });
});
