import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MeetingView } from "./generated/client";
import type { BillingClient } from "./lib/billing";
import { Usage, type UsageClient } from "./Usage";

afterEach(cleanup);

const meeting = (over: Partial<MeetingView>): MeetingView => ({ durationMs: 0, words: 0, openActions: 0, ...over }) as MeetingView;

function fakeClient(over: Partial<UsageClient> = {}): UsageClient {
  return {
    storageUsage: async () => ({ recordings: 12, bytes: "48200000" }),
    cloudAiUsage: async () => ({
      requests: 340,
      max: 6_000,
      windowStart: String(Date.UTC(2026, 10, 21, 12)),
      windowEnd: String(Date.UTC(2026, 11, 21, 12)),
    }),
    listMeetings: async () => [
      meeting({ durationMs: 3_600_000, words: 9_000, openActions: 3 }),
      meeting({ durationMs: 1_800_000, words: 4_500, openActions: 1 }),
    ],
    ...over,
  };
}

const billingWith = (credits: number): BillingClient => ({
  mock: true,
  balance: async () => ({ plan: credits > 0 ? "cloud" : "free", credits, recent: [] }),
  packs: async () => [],
  checkout: async () => "#",
  estimate: () => 1,
});

const estimate = async () => ({ usage: 1_600_000_000, quota: 60_000_000_000 });
const runs = () => ({ transcription: 4, summary: 2, actions: 1, analyze: 0 });

const block = (id: string) => screen.getByTestId(`usage-${id}`);
const row = (id: string, label: string) => within(block(id)).getByText(label).closest("div")!.querySelector("dd")!;

describe("usage", () => {
  it("shows storage, Cloud AI, local runs and activity for the open workspace", async () => {
    render(<Usage client={fakeClient()} billingClient={billingWith(7)} cloudReady estimate={estimate} localRuns={runs} />);

    await waitFor(() => expect(row("storage", "Recordings kept").textContent).toBe("12 of 100"));
    expect(row("storage", "Recording size").textContent).toBe("48.2 MB");
    expect(row("storage", "Downloaded models").textContent).toBe("0 B");
    await waitFor(() => expect(row("storage", "Browser storage for this site").textContent).toBe("1.6 GB of 60 GB"));
    expect(within(block("storage")).getByRole("meter", { name: "Recordings kept" }).getAttribute("aria-valuenow")).toBe("12");

    await waitFor(() => expect(row("cloud", "Calls left").textContent).toBe("7"));
    expect(row("cloud", "Requests this period").textContent).toBe("340 of 6,000");
    expect(screen.getByTestId("usage-window").textContent).toMatch(/Nov 21 – Dec 21\..*Dec 21\./);
    expect(within(block("cloud")).queryByText("Coming soon")).toBeNull();

    expect(within(block("local")).getByText("on this device")).toBeTruthy();
    expect(row("local", "Transcriptions").textContent).toBe("4");
    expect(row("local", "Summaries").textContent).toBe("2");
    expect(row("local", "Action items").textContent).toBe("1");
    expect(row("local", "People insights").textContent).toBe("0");

    expect(row("activity", "Meetings").textContent).toBe("2");
    expect(row("activity", "Hours").textContent).toBe("1.5 h");
    expect(row("activity", "Words").textContent).toBe("13,500");
    expect(row("activity", "Open actions").textContent).toBe("4");
  });

  it("shows only this device's figures without an open workspace", async () => {
    render(<Usage client={null} billingClient={null} cloudReady={false} estimate={estimate} localRuns={runs} />);
    await waitFor(() => expect(row("storage", "Browser storage for this site").textContent).toBe("1.6 GB of 60 GB"));
    expect(within(block("storage")).queryByText("Recordings kept")).toBeNull();
    expect(within(block("cloud")).getByText("Coming soon")).toBeTruthy();
    expect(within(block("cloud")).getByText("Open a workspace to see these.")).toBeTruthy();
    expect(within(block("activity")).getByText("Open a workspace to see these.")).toBeTruthy();
    expect(row("local", "Transcriptions").textContent).toBe("4");
  });

  it("hides calls left while Cloud AI is coming soon, and marks what could not be read", async () => {
    const balance = vi.fn();
    const client = fakeClient({ cloudAiUsage: () => Promise.reject(new Error("offline")) });
    render(
      <Usage
        client={client}
        billingClient={{ ...billingWith(3), balance }}
        cloudReady={false}
        estimate={async () => undefined}
        localRuns={() => ({ transcription: 0, summary: 0, actions: 0, analyze: 0 })}
      />,
    );
    await waitFor(() => expect(row("cloud", "Requests this period").textContent).toBe("—"));
    expect(within(block("cloud")).queryByText("Calls left")).toBeNull();
    expect(balance).not.toHaveBeenCalled();
    expect(screen.queryByTestId("usage-window")).toBeNull();
    expect(row("storage", "Browser storage for this site").textContent).toBe("—");
    expect(within(block("local")).getByText("Nothing run on this device yet.")).toBeTruthy();
  });

  it("on a workspace whose contract has no usage views yet, shows — for them and the rest as usual", async () => {
    const unknown = () => Promise.reject(Object.assign(new Error("UnknownMethod"), { appCode: "UnknownMethod", fields: {} }));
    render(
      <Usage
        client={fakeClient({ storageUsage: unknown, cloudAiUsage: unknown })}
        billingClient={null}
        cloudReady
        estimate={estimate}
        localRuns={runs}
      />,
    );
    await waitFor(() => expect(row("activity", "Meetings").textContent).toBe("2"));
    expect(row("storage", "Recordings kept").textContent).toBe("—");
    expect(row("storage", "Recording size").textContent).toBe("—");
    expect(row("cloud", "Requests this period").textContent).toBe("—");
    expect(screen.queryByTestId("usage-window")).toBeNull();
    expect(screen.queryByText(/UnknownMethod/)).toBeNull();
  });
});
