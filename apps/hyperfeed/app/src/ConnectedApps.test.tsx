import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { ConnectedAppsSection, type ConnectedApps } from "./ConnectedApps";
import { createFeed } from "./feeds";
import type { ConnectionView } from "./generated/client";

const channel = (name: string) => ({ app_id: name, app: "chat", name, added_at: 1 }) as unknown as ConnectionView;
const apps = (over: Partial<ConnectedApps>): ConnectedApps => ({
  org: "Acme",
  connections: [],
  pages: { "com.calimero.chat": "https://chat.test/" },
  pageOf: () => null,
  connect: vi.fn(),
  connecting: null,
  disconnect: vi.fn(async () => {}),
  otherOrgs: async () => [],
  addFeed: async () => {},
  error: null,
  ...over,
});

describe("Settings → Connected apps", () => {
  it("connects an app this cluster has, and says when it has not", () => {
    const a = apps({});
    render(<ConnectedAppsSection apps={a} />);
    fireEvent.click(within(screen.getByTestId("connected-chat")).getByRole("button", { name: "Connect" }));
    expect(a.connect).toHaveBeenCalledWith("chat", "com.calimero.chat");
    expect(screen.getByRole("link", { name: "Chat" }).getAttribute("href")).toBe("https://chat.test/");
    const issues = within(screen.getByTestId("connected-issue-tracker"));
    expect(issues.getByText("Not on this cluster")).toBeTruthy();
    expect((issues.getByRole("button", { name: "Connect" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("disconnects only once you confirm", () => {
    const a = apps({ connections: [channel("#launch"), channel("#general")] });
    render(<ConnectedAppsSection apps={a} />);
    const chat = within(screen.getByTestId("connected-chat"));
    expect(chat.getByText("2 channels: #general, #launch")).toBeTruthy();
    fireEvent.click(chat.getByRole("button", { name: "Disconnect" }));
    expect(a.disconnect).not.toHaveBeenCalled();
    fireEvent.click(chat.getByRole("button", { name: "Disconnect Chat" }));
    expect(a.disconnect).toHaveBeenCalledWith("chat");
  });
});

describe("a feed in your team's organization", () => {
  it("is granted to nobody else, and one in its own organization is left to the people invited there", async () => {
    const create = vi.fn(async (_: unknown) => ({ appId: "f" }));
    const client = { apps: { create } } as never;
    await createFeed(client, "bundle", "Mine", "team", { onlyMine: true });
    await createFeed(client, "bundle", "Mine", "own");
    expect(create.mock.calls.map(([a]) => (a as { grants?: unknown }).grants)).toEqual([[], undefined]);
  });
});
