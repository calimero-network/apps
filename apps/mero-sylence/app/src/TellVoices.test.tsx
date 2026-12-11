import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FromSpeech, ToSpeech } from "./ai/speechProtocol";
import type { DeviceInfo } from "./lib/device";
import { TellVoices, type VoicesWorkerFactory } from "./TellVoices";
import { setVoicesJob } from "./lib/voicesJobs";

afterEach(() => {
  cleanup();
  setVoicesJob("m1", null);
});

const strong: DeviceInfo = { webgpu: false, maxBufferSize: 0, memoryGb: 8, cores: 8, chromeOS: false, mobile: false, gpu: null, cached: [] };
const lines = [
  { seq: 0, speaker: "others", name: "", startMs: 0, endMs: 2_000, text: "Morning" },
  { seq: 1, speaker: "others", name: "", startMs: 2_100, endMs: 4_000, text: "Hi" },
  { seq: 2, speaker: "others", name: "", startMs: 4_100, endMs: 6_000, text: "Hey" },
  { seq: 3, speaker: "you", name: "", startMs: 6_100, endMs: 7_000, text: "Hello" },
];

function setup({
  device = strong,
  hold = false,
  given = lines,
  missing = async () => [],
}: { device?: DeviceInfo; hold?: boolean; given?: typeof lines; missing?: (repos: readonly string[]) => Promise<string[]> } = {}) {
  const named: { meetingId: string; names: { seq: number; name: string }[] }[] = [];
  const act = vi.fn(async (fn: (c: unknown) => Promise<unknown>) =>
    fn({ nameSegments: async (args: (typeof named)[number]) => (named.push(args), args.names.length) }),
  );
  const sent: ToSpeech[] = [];
  const terminate = vi.fn();
  const createWorker: VoicesWorkerFactory = () => {
    const w = {
      onmessage: null as ((e: MessageEvent<FromSpeech>) => void) | null,
      onerror: null,
      terminate,
      postMessage: (m: ToSpeech) => {
        sent.push(m);
        if (hold) return;
        setTimeout(() => {
          w.onmessage?.({ data: { type: "progress", stage: "diarize", fraction: 0.5 } } as unknown as MessageEvent<FromSpeech>);
          w.onmessage?.({
            data: {
              type: "done",
              chunks: [],
              turns: [
                { start: 0, end: 2.05, id: 4 },
                { start: 2.05, end: 4.05, id: 9 },
                { start: 4.05, end: 6.05, id: 4 },
              ],
            },
          } as unknown as MessageEvent<FromSpeech>);
        }, 0);
      },
    };
    return w as unknown as ReturnType<VoicesWorkerFactory>;
  };
  render(
    <TellVoices
      workspace={{ act: act as never, blobs: { appId: "app" } as never }}
      meeting={{ id: "m1", audio: { blob: "b", mime: "audio/wav", size: 10, durationMs: 5_000 } as never }}
      lines={given}
      createWorker={createWorker}
      decode={async () => ({ audio: new Float32Array(16_000 * 5), durationMs: 5_000 })}
      getRecording={async () => new Blob(["x"])}
      detect={async () => device}
      modelsMissing={missing}
    />,
  );
  return { named, sent, terminate };
}

describe("Tell voices apart", () => {
  it("shows how far the voices an upload left running are, and cancels them", async () => {
    const cancel = vi.fn();
    setVoicesJob("m1", { meetingId: "m1", step: "Preparing the voice models", fraction: 0.4, cancel });
    setup();
    expect(screen.getByTestId("voices-running").textContent).toContain("Preparing the voice models…");
    expect(screen.queryByTestId("tell-voices")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(cancel).toHaveBeenCalled();
  });

  it("says why the upload's voices failed, and tries again from the saved recording", async () => {
    setVoicesJob("m1", { meetingId: "m1", error: "no WebAssembly" });
    const { named } = setup();
    expect((await screen.findByRole("alert")).textContent).toBe("Telling the voices apart failed: no WebAssembly");
    fireEvent.click(await screen.findByRole("button", { name: /Try again/ }));
    await waitFor(() => expect(named).toHaveLength(1));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("runs the voice models only, then names the unnamed lines Voice 1, Voice 2 for everyone", async () => {
    const { named, sent } = setup();
    expect(screen.getByText("3 lines have no speaker name")).toBeTruthy();
    const button = screen.getByRole("button", { name: /Tell voices apart/ });
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
    fireEvent.click(button);
    expect((await screen.findByTestId("voices-done")).textContent).toMatch(/Named 3 lines by voice/);
    expect(sent.map((m) => m.type)).toEqual(["voices"]);
    expect(named).toEqual([
      {
        meetingId: "m1",
        names: [
          { seq: 0, name: "Voice 1" },
          { seq: 1, name: "Voice 2" },
          { seq: 2, name: "Voice 1" },
        ],
      },
    ]);
  });

  it("isn't offered for one unnamed line in a named call", async () => {
    const named = Array.from({ length: 12 }, (_, i) => ({ seq: 10 + i, speaker: "others", name: "Eve", startMs: i, endMs: i + 1, text: "ok" }));
    setup({ given: [lines[0]!, ...named] });
    await Promise.resolve();
    expect(screen.queryByTestId("tell-voices")).toBeNull();
    expect(screen.queryByText(/no speaker name/)).toBeNull();
  });

  it("is off on a device that can't run the voice models, and says why", async () => {
    setup({ device: { ...strong, mobile: true } });
    expect(await screen.findByText(/Phones and tablets cannot run/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Tell voices apart/ })).toHaveProperty("disabled", true);
  });

  it("asks before downloading the voice models: Cancel runs nothing, Download and continue runs them", async () => {
    const { named, sent } = setup({ missing: async (repos) => [...repos] });
    const button = screen.getByRole("button", { name: /Tell voices apart/ });
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
    fireEvent.click(button);
    let dialog = await screen.findByRole("dialog", { name: "Download a model to this browser?" });
    expect(dialog.textContent).toContain("Telling voices apart · pyannote");
    expect(dialog.textContent).toContain("Voice prints · WeSpeaker");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent).toEqual([]);
    expect(screen.queryByTestId("voices-running")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Tell voices apart/ }));
    dialog = await screen.findByRole("dialog", { name: "Download a model to this browser?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Download and continue" }));
    expect((await screen.findByTestId("voices-done")).textContent).toMatch(/Named 3 lines/);
    expect(sent.map((m) => m.type)).toEqual(["voices"]);
    expect(named).toHaveLength(1);
  });

  it("can be cancelled while it runs, and names nothing", async () => {
    const { named, terminate } = setup({ hold: true });
    const button = screen.getByRole("button", { name: /Tell voices apart/ });
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(terminate).toHaveBeenCalled();
    expect(await screen.findByRole("button", { name: /Tell voices apart/ })).toBeTruthy();
    expect(named).toEqual([]);
  });
});
