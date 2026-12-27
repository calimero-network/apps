import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { addApps, addedApps } from "./addApps";
import { ConnectedAppsSection, type ConnectedApps } from "./ConnectedApps";
import { createFeed } from "./feeds";
import type { ConnectionView } from "./generated/client";

const channel = (name: string) => ({ app_id: name, app: "chat", name, added_at: 1 }) as unknown as ConnectionView;
const apps = (over: Partial<ConnectedApps>): ConnectedApps => ({
  org: "Acme",
  connections: [],
  pages: { "com.calimero.chat": "https://chat.test/" },
  pageOf: () => null,
  off: [],
  openApp: vi.fn(() => true),
  connect: vi.fn(),
  connecting: null,
  disconnect: vi.fn(async () => {}),
  added: [],
  open: false,
  otherOrgs: async () => [],
  addFeed: async () => {},
  error: null,
  ...over,
});

describe("Settings → Connected apps", () => {
  it("opens an app, which connects itself, and says when this cluster has not got it", () => {
    const a = apps({});
    render(<ConnectedAppsSection apps={a} />);
    fireEvent.click(within(screen.getByTestId("connected-chat")).getByRole("button", { name: "Open" }));
    expect(a.openApp).toHaveBeenCalledWith("chat");
    expect(screen.getByRole("link", { name: "Chat" }).getAttribute("href")).toBe("https://chat.test/");
    const issues = within(screen.getByTestId("connected-issue-tracker"));
    expect(issues.getByText("Not on this cluster")).toBeTruthy();
    expect((issues.getByRole("button", { name: "Open" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("connects an app you turned off only when you turn it on", () => {
    const a = apps({ off: ["chat"] });
    render(<ConnectedAppsSection apps={a} />);
    const chat = within(screen.getByTestId("connected-chat"));
    expect(chat.getByText("Turned off for this feed. Nothing in Chat reaches it.")).toBeTruthy();
    fireEvent.click(chat.getByRole("button", { name: "Turn on" }));
    expect(a.connect).toHaveBeenCalledWith("chat");
    expect(a.openApp).not.toHaveBeenCalled();
  });

  it("asks before it connects an app to a feed others read", () => {
    const a = apps({ open: true });
    render(<ConnectedAppsSection apps={a} />);
    const chat = within(screen.getByTestId("connected-chat"));
    fireEvent.click(chat.getByRole("button", { name: "Connect" }));
    expect(chat.getByText(/will read what Chat sends to it, private messages too/)).toBeTruthy();
    expect(a.connect).not.toHaveBeenCalled();
    fireEvent.click(chat.getByRole("button", { name: "Connect Chat" }));
    expect(a.connect).toHaveBeenCalledWith("chat");
    expect(a.openApp).not.toHaveBeenCalled();
  });

  it("turns an app off only once you confirm", () => {
    const a = apps({ connections: [channel("#launch"), channel("#general")] });
    render(<ConnectedAppsSection apps={a} />);
    const chat = within(screen.getByTestId("connected-chat"));
    expect(chat.getByText("2 channels: #general, #launch")).toBeTruthy();
    fireEvent.click(chat.getByRole("button", { name: "Turn off" }));
    expect(a.disconnect).not.toHaveBeenCalled();
    fireEvent.click(chat.getByRole("button", { name: "Turn off Chat" }));
    expect(a.disconnect).toHaveBeenCalledWith("chat");
  });
});

describe("Settings → Add apps", () => {
  const pages = { "com.calimero.chat": "https://chat.test/", "com.calimero.mero-crm": "https://crm.test/", "com.calimero.mero-sign": "https://sign.test/" };

  it("adds the apps you pick with one approval, and offers none you have", async () => {
    const add = vi.fn(async () => "You are not an admin there.");
    render(<ConnectedAppsSection apps={apps({ pages, added: ["com.calimero.mero-sign"], add })} />);
    const section = within(screen.getByRole("region", { name: "Add apps" }));
    expect(section.queryByRole("checkbox", { name: /Sign/ })).toBeNull();
    expect((section.getByRole("button", { name: "Add app" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(section.getByRole("checkbox", { name: /Chat/ }));
    fireEvent.click(section.getByRole("checkbox", { name: /CRM/ }));
    fireEvent.click(section.getByRole("button", { name: "Add 2 apps" }));
    expect(add).toHaveBeenCalledWith(["com.calimero.chat", "com.calimero.mero-crm"]);
    expect((await section.findByRole("alert")).textContent).toBe("You are not an admin there.");
  });

  it("adds nothing beside a feed the whole organization can read", () => {
    render(<ConnectedAppsSection apps={apps({ pages, open: true })} />);
    const section = within(screen.getByRole("region", { name: "Add apps" }));
    expect(section.getByText(/Make a new feed/)).toBeTruthy();
    expect(section.queryByRole("checkbox")).toBeNull();
  });

  it("counts apps the organization has already as added, and says when the cluster is too old", async () => {
    const refuse = (e: object) => ({ openConsentPage: vi.fn(async () => Promise.reject(e)) }) as never;
    expect(await addApps(refuse({ code: "ALREADY_ADDED" }), "o1", ["com.calimero.chat"])).toBe(true);
    expect(addedApps("o1")).toEqual(["com.calimero.chat"]);
    await expect(addApps(refuse({ message: "unknown variant `addApps`" }), "o2", ["x"])).rejects.toThrow("needs an update");
    expect(addedApps("o2")).toEqual([]);
  });
});

describe("a feed beside your other apps", () => {
  it("is on a closed team of its own, or yours alone where it can have none", async () => {
    const create = vi.fn(async (_: unknown) => ({ appId: "f" }));
    const teamCreate = vi.fn(async (_: unknown) => ({ teamId: "t" }));
    const items = [{ teamId: "hf", package: "com.calimero.hyperfeed" }];
    const orgs = { teamCreate, appTeamList: async () => ({ mode: "standalone", items, next: null }) };
    const client = { apps: { create }, orgs } as never;
    await createFeed(client, { package: "com.calimero.hyperfeed" }, "Mine", "org");
    expect(teamCreate).toHaveBeenCalledWith({ org: "org", name: "Feed: Mine", join: "invite", parent: "hf" });
    await createFeed(client, "bundle", "Mine", "org");
    expect(create.mock.calls.map(([a]) => (a as { grants?: unknown }).grants)).toEqual([[{ kind: "team", team: "t" }], []]);
  });
});
