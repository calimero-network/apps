import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalimeroClient } from "@calimero-network/mero-js";

import { WorkspaceUpdateNotice } from "./WorkspaceUpdateNotice";

const APP = "app-sylence-1";
const PKG = "com.calimero.sylence";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function fakeClient({ available, mayApprove = true, unit = false }: { available: string | null; mayApprove?: boolean; unit?: boolean }) {
  const pageCreate = vi.fn(async () => ({ requestId: "req-1", url: "https://node.example/consent/req-1" }));
  const pageResult = vi.fn(async () => ({ status: "approved" }));
  const client = {
    apps: {
      update: vi.fn(async () => ({
        app: APP,
        running: { package: PKG, version: "0.0.27" },
        available: available ? { package: PKG, version: available, source: "release" } : null,
        unit,
        mayApprove,
        approvers: "owner-and-admins",
      })),
    },
    consent: { pageCreate, pageResult },
  } as unknown as CalimeroClient;
  return { client, pageCreate, pageResult };
}

const PAGE = "https://sylence.example/0.0.28/people";

describe("WorkspaceUpdateNotice", () => {
  it("offers a newer release in one line, and Update opens the node's approval page", async () => {
    const { client, pageCreate } = fakeClient({ available: "0.0.28" });
    const navigate = vi.fn();
    render(<WorkspaceUpdateNotice client={client} appId={APP} href={() => PAGE} replaceUrl={vi.fn()} navigate={navigate} />);
    expect((await screen.findByTestId("workspace-update")).textContent).toBe("A newer version of this workspace is available · Update");
    fireEvent.click(screen.getByTestId("workspace-update-go"));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("https://node.example/consent/req-1"));
    expect(pageCreate).toHaveBeenCalledWith({ body: expect.objectContaining({ kind: "upgrade", subject: { app: APP, toVersion: "0.0.28" } }) });
  });

  it("asks for the unit's upgrade when the workspace has apps of its own", async () => {
    const { client, pageCreate } = fakeClient({ available: "0.0.28", unit: true });
    render(<WorkspaceUpdateNotice client={client} appId={APP} href={() => PAGE} replaceUrl={vi.fn()} navigate={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("workspace-update-go"));
    await waitFor(() => expect(pageCreate).toHaveBeenCalledWith({ body: expect.objectContaining({ kind: "upgradeUnit" }) }));
  });

  it("says nothing when the workspace runs the newest, or to someone who may not approve", async () => {
    const current = fakeClient({ available: null });
    const { unmount } = render(<WorkspaceUpdateNotice client={current.client} appId={APP} href={() => PAGE} replaceUrl={vi.fn()} />);
    await waitFor(() => expect((current.client as unknown as { apps: { update: ReturnType<typeof vi.fn> } }).apps.update).toHaveBeenCalled());
    expect(screen.queryByTestId("workspace-update")).toBeNull();
    unmount();
    const member = fakeClient({ available: "0.0.28", mayApprove: false });
    render(<WorkspaceUpdateNotice client={member.client} appId={APP} href={() => PAGE} replaceUrl={vi.fn()} />);
    await waitFor(() => expect((member.client as unknown as { apps: { update: ReturnType<typeof vi.fn> } }).apps.update).toHaveBeenCalled());
    expect(screen.queryByTestId("workspace-update")).toBeNull();
  });

  it("back from the approval page, clears its parameters from the address", async () => {
    const { client, pageResult } = fakeClient({ available: "0.0.28" });
    const navigate = vi.fn();
    render(<WorkspaceUpdateNotice client={client} appId={APP} href={() => PAGE} replaceUrl={vi.fn()} navigate={navigate} />);
    fireEvent.click(await screen.findByTestId("workspace-update-go"));
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    cleanup();
    const replaceUrl = vi.fn();
    render(<WorkspaceUpdateNotice client={client} appId={APP} href={() => `${PAGE}?request_id=req-1&result=approved`} replaceUrl={replaceUrl} />);
    await waitFor(() => expect(replaceUrl).toHaveBeenCalledWith(PAGE));
    expect(pageResult).toHaveBeenCalledWith({ request: "req-1" });
  });
});
