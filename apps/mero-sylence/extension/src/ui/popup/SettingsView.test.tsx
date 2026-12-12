import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CLOUD_AI_READY, DEFAULT_SETTINGS, KEYS, type AuthState } from "../../lib/messages";
import { installFakeChrome, type FakeChrome } from "../../test/fakeChrome";
import { REGISTRY_URL, SettingsView } from "./SettingsView";

const AUTH: AuthState = {
  accountId: "acc-1",
  session: { accountId: "acc-1", sessionToken: "t", refreshToken: "r", expiresAt: 2e12 },
  nodeUrl: "https://node.example",
  nodes: [],
  page: { origin: "https://sylence.example", version: "0.1.0" },
  workspace: { appId: "app-1", name: "Design team" },
};

let chrome: FakeChrome;
const types = () => chrome.sent.map((m) => (m as { type: string }).type);

/** A laptop that runs the bigger notes model: WebGPU and 8 GB; nothing downloaded yet. */
function strongLaptop() {
  Object.defineProperty(navigator, "gpu", { configurable: true, value: { requestAdapter: async () => ({ limits: { maxBufferSize: 2 ** 31 } }) } });
  Object.defineProperty(navigator, "deviceMemory", { configurable: true, value: 8 });
  Object.defineProperty(navigator, "hardwareConcurrency", { configurable: true, value: 10 });
}

beforeEach(() => {
  for (const k of ["gpu", "deviceMemory", "hardwareConcurrency"]) delete (navigator as unknown as Record<string, unknown>)[k];
  Object.defineProperty(globalThis, "caches", {
    configurable: true,
    value: { open: async () => ({ keys: async () => [] }) },
  });
  chrome = installFakeChrome();
});

describe("settings: about", () => {
  it("shows the version, opens the web app and links to the registry page", async () => {
    render(<SettingsView auth={AUTH} settings={DEFAULT_SETTINGS} onBack={() => undefined} />);
    const about = screen.getByTestId("about");
    expect(about.textContent).toContain("Sylence 0.1.4");
    const registry = within(about).getByRole("link", { name: /View on App Registry/ });
    expect(registry.getAttribute("href")).toBe("https://apps.calimero.network/apps/com.calimero.sylence");
    expect(REGISTRY_URL).toBe(registry.getAttribute("href"));
    expect(registry.getAttribute("target")).toBe("_blank");
    fireEvent.click(within(about).getByRole("button", { name: /Open Sylence/ }));
    await waitFor(() => expect(chrome.sent).toContainEqual({ type: "openWebApp", appId: "app-1" }));
  });

  it("signed out: no web app to open, the registry link stays", () => {
    render(<SettingsView auth={null} settings={DEFAULT_SETTINGS} onBack={() => undefined} />);
    expect(screen.queryByRole("button", { name: /Open Sylence/ })).toBeNull();
    expect(screen.getByRole("link", { name: /View on App Registry/ })).toBeTruthy();
    expect(types()).not.toContain("openWebApp");
  });
});

describe("settings: smart notes card", () => {
  it("off: one card with the switch, no model disclosure", () => {
    render(<SettingsView auth={AUTH} settings={{ ...DEFAULT_SETTINGS, smartNotes: false }} onBack={() => undefined} />);
    const card = screen.getByTestId("notes-card");
    expect(within(card).getByRole("switch", { name: "Smart notes and summary" }).getAttribute("aria-checked")).toBe("false");
    expect(within(card).getByText("Beta")).toBeTruthy();
    expect(within(card).queryByRole("button", { name: /^Model/ })).toBeNull();
  });

  it("on: summarises the choice, and the disclosure opens the models and download inside the card", async () => {
    strongLaptop();
    const settings = { ...DEFAULT_SETTINGS, smartNotes: true, notesModel: "auto" as const };
    render(<SettingsView auth={AUTH} settings={settings} onBack={() => undefined} />);
    const card = screen.getByTestId("notes-card");
    await waitFor(() => expect(screen.getByTestId("notes-summary").textContent).toBe("Automatic · Qwen2.5 0.5B on this laptop"));
    const disclosure = within(card).getByRole("button", { name: /^Model/ });
    expect(disclosure.textContent).toContain("Not downloaded");
    // Collapsed by default.
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("radiogroup", { name: "Smart notes model" })).toBeNull();
    expect(screen.queryByTestId("notes-download")).toBeNull();

    fireEvent.click(disclosure);
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    const panel = document.getElementById(disclosure.getAttribute("aria-controls")!)!;
    expect(card.contains(panel)).toBe(true);
    const group = within(panel).getByRole("radiogroup", { name: "Smart notes model" });
    // No 1.5B: its weights can't load in a browser.
    expect(within(group).getAllByRole("radio")).toHaveLength(2);
    expect(within(group).getByRole("radio", { name: /Automatic/ }).getAttribute("aria-checked")).toBe("true");
    expect(within(group).queryByText("1.8 GB")).toBeNull();
    expect(within(group).getByText("786 MB")).toBeTruthy();
    const download = within(panel).getByTestId("notes-download");
    fireEvent.click(within(download).getByRole("button", { name: /786 MB/ }));
    await waitFor(() => expect(chrome.sent).toContainEqual({ type: "preloadNotes", model: "small" }));

    fireEvent.click(within(group).getByRole("radio", { name: /^Qwen2.5 0.5B/ }));
    await waitFor(() => expect((chrome.areas.local.get(KEYS.settings) as { notesModel: string }).notesModel).toBe("small"));

    fireEvent.click(disclosure);
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("radiogroup", { name: "Smart notes model" })).toBeNull();
  });

  it("Cloud AI: shown as coming soon until it is ready, and a kept Cloud AI choice writes notes on this laptop", () => {
    if (CLOUD_AI_READY) return;
    strongLaptop();
    const settings = { ...DEFAULT_SETTINGS, smartNotes: true, notesModel: "auto" as const, notesEngine: "cloud" as const };
    render(<SettingsView auth={AUTH} settings={settings} onBack={() => undefined} />);
    const card = within(screen.getByTestId("notes-card"));
    fireEvent.click(card.getByRole("button", { name: /^Model/ }));
    const cloud = card.getByRole("radio", { name: /Cloud AI/ }) as HTMLButtonElement;
    expect(cloud.disabled).toBe(true);
    expect(cloud.textContent).toMatch(/Coming soon/);
    expect(card.getByRole("radio", { name: "This laptop" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("notes-summary").textContent).not.toMatch(/Cloud AI/);
    expect(screen.queryByTestId("notes-cloud")).toBeNull();
  });

  it.skipIf(!CLOUD_AI_READY)("Cloud AI: chosen in the card, nothing to download, says what is sent where", async () => {
    strongLaptop();
    const settings = { ...DEFAULT_SETTINGS, smartNotes: true, notesModel: "auto" as const };
    const { rerender } = render(<SettingsView auth={AUTH} settings={settings} onBack={() => undefined} />);
    fireEvent.click(within(screen.getByTestId("notes-card")).getByRole("button", { name: /^Model/ }));
    fireEvent.click(within(screen.getByTestId("notes-card")).getByRole("radio", { name: "Cloud AI" }));
    await waitFor(() => expect((chrome.areas.local.get(KEYS.settings) as { notesEngine: string }).notesEngine).toBe("cloud"));
    rerender(<SettingsView auth={AUTH} settings={{ ...settings, notesEngine: "cloud" }} onBack={() => undefined} />);
    expect(screen.getByTestId("notes-summary").textContent).toBe("Cloud AI · nothing to download");
    expect(screen.getByTestId("notes-cloud").textContent).toMatch(/Cloud AI/);
    expect(screen.queryByRole("radiogroup", { name: "Smart notes model" })).toBeNull();
    expect(screen.queryByTestId("notes-download")).toBeNull();
  });

  it("a fixed model: summary names it with its size, and a downloaded one says so", async () => {
    strongLaptop();
    Object.defineProperty(globalThis, "caches", {
      configurable: true,
      value: {
        open: async () => ({
          keys: async () => [{ url: "https://huggingface.co/onnx-community/Qwen2.5-0.5B-Instruct/resolve/main/onnx/model_q4.onnx" }],
        }),
      },
    });
    const settings = { ...DEFAULT_SETTINGS, smartNotes: true, notesModel: "small" as const };
    render(<SettingsView auth={AUTH} settings={settings} onBack={() => undefined} />);
    await waitFor(() => expect(screen.getByTestId("notes-summary").textContent).toBe("Qwen2.5 0.5B · 786 MB"));
    const disclosure = screen.getByRole("button", { name: /^Model/ });
    await waitFor(() => expect(disclosure.textContent).toContain("Downloaded"));
    fireEvent.click(disclosure);
    expect(screen.getByTestId("notes-download").textContent).toBe("Qwen2.5 0.5B is downloaded (786 MB)");
  });
});

describe("settings: transcription", () => {
  const radio = (name: string) => within(screen.getByTestId("transcription")).getByRole("radio", { name: name === "Cloud AI" ? /^Cloud AI/ : name });

  it.skipIf(CLOUD_AI_READY)("Cloud AI is coming soon: cannot be picked, and a kept Cloud AI choice transcribes on this laptop", () => {
    render(<SettingsView auth={AUTH} settings={{ ...DEFAULT_SETTINGS, notesEngine: "cloud", transcription: "cloud" }} onBack={() => undefined} />);
    const cloud = radio("Cloud AI") as HTMLButtonElement;
    expect(cloud.disabled).toBe(true);
    expect(cloud.title).toBe("Cloud AI is coming soon");
    expect(cloud.textContent).toContain("Coming soon");
    expect(cloud.getAttribute("aria-checked")).toBe("false");
    expect(radio("This laptop").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByLabelText("Speech model")).toBeTruthy();
    expect(screen.getByTestId("transcription-note").textContent).toMatch(/on this laptop/);
  });

  it("on this laptop by default with notes on this laptop: the speech model is chosen here", () => {
    render(<SettingsView auth={AUTH} settings={DEFAULT_SETTINGS} onBack={() => undefined} />);
    expect(radio("This laptop").getAttribute("aria-checked")).toBe("true");
    expect(radio("Cloud AI").getAttribute("aria-checked")).toBe("false");
    expect(screen.getByLabelText("Speech model")).toBeTruthy();
    expect(screen.getByTestId("transcription-note").textContent).toMatch(/on this laptop/);
  });

  it.skipIf(!CLOUD_AI_READY)("Cloud AI by default when Cloud AI writes the notes: nothing downloads, no speech model, no second pass", () => {
    render(<SettingsView auth={AUTH} settings={{ ...DEFAULT_SETTINGS, notesEngine: "cloud" }} onBack={() => undefined} />);
    expect(radio("Cloud AI").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("transcription-note").textContent).toBe("Transcribed live by Cloud AI. Nothing downloads.");
    expect(screen.queryByLabelText("Speech model")).toBeNull();
    const improve = screen.getByRole("switch", { name: "Improve the transcript after the call" }) as HTMLButtonElement;
    expect(improve.disabled).toBe(true);
    expect(improve.getAttribute("aria-checked")).toBe("false");
    // Action items need no speech model on the laptop with Cloud AI.
    expect((screen.getByRole("switch", { name: "Find action items" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it.skipIf(!CLOUD_AI_READY)("toggles between this laptop and Cloud AI, whatever writes the notes", async () => {
    const { rerender } = render(<SettingsView auth={AUTH} settings={DEFAULT_SETTINGS} onBack={() => undefined} />);
    fireEvent.click(radio("Cloud AI"));
    await waitFor(() => expect((chrome.areas.local.get(KEYS.settings) as { transcription: string }).transcription).toBe("cloud"));
    rerender(<SettingsView auth={AUTH} settings={{ ...DEFAULT_SETTINGS, transcription: "cloud" }} onBack={() => undefined} />);
    expect(screen.getByTestId("transcription-note").textContent).toBe("Transcribed live by Cloud AI. Nothing downloads.");
    fireEvent.click(radio("This laptop"));
    await waitFor(() => expect((chrome.areas.local.get(KEYS.settings) as { transcription: string }).transcription).toBe("local"));
    rerender(<SettingsView auth={AUTH} settings={{ ...DEFAULT_SETTINGS, notesEngine: "cloud", transcription: "local" }} onBack={() => undefined} />);
    expect(radio("This laptop").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByLabelText("Speech model")).toBeTruthy();
  });

  it("Cloud AI can't be picked with no calls left", async () => {
    render(<SettingsView auth={AUTH} settings={DEFAULT_SETTINGS} onBack={() => undefined} billing loadPlan={async () => ({ plan: "free" as const, credits: 0, mock: false })} />);
    await waitFor(() => expect((radio("Cloud AI") as HTMLButtonElement).disabled).toBe(true));
  });
});

describe("settings: plan and Cloud AI calls (billing on)", () => {
  const settings = { ...DEFAULT_SETTINGS, smartNotes: true, notesModel: "auto" as const };

  it.skipIf(!CLOUD_AI_READY)("shows Free with no calls, opens the web app to buy, and Cloud AI cannot be picked", async () => {
    const loadPlan = vi.fn(async () => ({ plan: "free" as const, credits: 0, mock: false }));
    render(<SettingsView auth={AUTH} settings={settings} onBack={() => undefined} billing loadPlan={loadPlan} />);
    await waitFor(() => expect(screen.getByTestId("plan-name").textContent).toBe("Free"));
    expect(screen.getByTestId("plan-balance").textContent).toContain("free and unlimited");
    expect(loadPlan).toHaveBeenCalledWith(AUTH);
    fireEvent.click(screen.getByRole("button", { name: /Buy calls/ }));
    await waitFor(() => expect(chrome.sent).toContainEqual({ type: "openWebApp", action: "credits" }));
    fireEvent.click(within(screen.getByTestId("notes-card")).getByRole("button", { name: /^Model/ }));
    expect((within(screen.getByTestId("notes-card")).getByRole("radio", { name: "Cloud AI" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("notes-no-credits").textContent).toMatch(/No Cloud AI calls left/);
  });

  it.skipIf(!CLOUD_AI_READY)("shows Cloud AI and the calls left; Cloud AI can be picked", async () => {
    render(<SettingsView auth={AUTH} settings={settings} onBack={() => undefined} billing loadPlan={async () => ({ plan: "cloud", credits: 1234, mock: false })} />);
    await waitFor(() => expect(screen.getByTestId("plan-name").textContent).toBe("Cloud AI"));
    expect(screen.getByTestId("plan-balance").textContent).toBe("1,234 Cloud AI calls left");
    fireEvent.click(within(screen.getByTestId("notes-card")).getByRole("button", { name: /^Model/ }));
    expect((within(screen.getByTestId("notes-card")).getByRole("radio", { name: "Cloud AI" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId("notes-no-credits")).toBeNull();
  });

  it.skipIf(CLOUD_AI_READY)("Cloud AI is coming soon: Free, Cloud AI marked coming soon, nothing to buy and no plan read", () => {
    const loadPlan = vi.fn(async () => ({ plan: "free" as const, credits: 0, mock: false }));
    render(<SettingsView auth={AUTH} settings={settings} onBack={() => undefined} billing loadPlan={loadPlan} />);
    expect(screen.getByTestId("plan-name").textContent).toBe("Free");
    expect(screen.getByTestId("plan-cloud-soon").textContent).toContain("Coming soon");
    expect(screen.queryByRole("button", { name: /Buy calls/ })).toBeNull();
    expect(loadPlan).not.toHaveBeenCalled();
    expect(screen.queryByTestId("notes-no-credits")).toBeNull();
  });

  it("billing off: no plan card, Cloud AI as before", () => {
    const loadPlan = vi.fn();
    render(<SettingsView auth={AUTH} settings={settings} onBack={() => undefined} billing={false} loadPlan={loadPlan} />);
    expect(screen.queryByTestId("plan-card")).toBeNull();
    expect(loadPlan).not.toHaveBeenCalled();
  });
});

describe("settings: telling the call it's recorded", () => {
  it("is off by default and shown only in the developer section", async () => {
    expect(DEFAULT_SETTINGS.announceRecording).toBe(false);
    const { unmount } = render(<SettingsView auth={AUTH} settings={DEFAULT_SETTINGS} onBack={() => undefined} />);
    expect(screen.queryByRole("switch", { name: "Tell the call it’s recorded" })).toBeNull();
    expect(screen.getByRole("switch", { name: "Speaker names" })).toBeTruthy();
    unmount();
    render(<SettingsView auth={AUTH} settings={{ ...DEFAULT_SETTINGS, developer: true }} onBack={() => undefined} />);
    const dev = screen.getByTestId("developer");
    const toggle = within(dev).getByRole("switch", { name: "Tell the call it’s recorded" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    await waitFor(() => expect((chrome.areas.local.get(KEYS.settings) as { announceRecording: boolean }).announceRecording).toBe(true));
  });

  it("stays in sight while on with developer mode off, and turning developer mode off keeps it on", async () => {
    const on = { ...DEFAULT_SETTINGS, developer: true, announceRecording: true };
    const { unmount } = render(<SettingsView auth={AUTH} settings={on} onBack={() => undefined} />);
    fireEvent.click(screen.getByRole("switch", { name: "Developer mode" }));
    await waitFor(() => expect(chrome.areas.local.get(KEYS.settings)).toMatchObject({ developer: false, announceRecording: true }));
    unmount();
    render(<SettingsView auth={AUTH} settings={{ ...on, developer: false }} onBack={() => undefined} />);
    expect(screen.queryByTestId("developer")).toBeNull();
    const toggle = screen.getByRole("switch", { name: "Tell the call it’s recorded" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    await waitFor(() => expect((chrome.areas.local.get(KEYS.settings) as { announceRecording: boolean }).announceRecording).toBe(false));
  });
});
