import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { SealedTransportError } from "@calimero-network/mero-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FromSpeech, ToSpeech } from "./ai/speechProtocol";
import type { DeviceInfo } from "./lib/device";
import { CLOUD_SUMMARY, SPEAKERS_LATER, UploadRecording, type SpeechWorkerFactory } from "./UploadRecording";
import { CLOUD_AI_READY, getAnalyzeWith, setAnalyzeWith } from "./lib/analyzeWith";
import type { PieceEncoder } from "./lib/cloudPieces";
import type { PieceView, SegmentView } from "./generated/client";
import { MAX_AUDIO_BYTES } from "./lib/upload";
import { setVoicesJob, useVoicesJob } from "./lib/voicesJobs";
import { fakeWorkspace, meeting, type Handler } from "./test/workspace";
import type { Workspace } from "./useWorkspace";
import { describedBy } from "./test/a11y";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

/** A fixed device, so no test reads this machine's cores or GPU. */
const MAC: DeviceInfo = {
  webgpu: true,
  maxBufferSize: 4 * 2 ** 30,
  memoryGb: 4,
  cores: 10,
  chromeOS: false,
  mobile: false,
  gpu: null,
  cached: ["balanced"],
};
const LAPTOP: DeviceInfo = { ...MAC, webgpu: false, maxBufferSize: 0, cores: 4 };

// jsdom's Blob has no arrayBuffer().
if (!Blob.prototype.arrayBuffer) {
  Blob.prototype.arrayBuffer = function (this: Blob) {
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result as ArrayBuffer);
      r.onerror = () => reject(r.error);
      r.readAsArrayBuffer(this);
    });
  };
}

type FakeWorker = SpeechWorkerFactory & { made: number; runs: ToSpeech[]; send: (data: FromSpeech) => void };

/** A speech worker that answers a run with some progress, then `done`; with `held`, only what the test `send`s. */
function fakeWorker(done: Extract<FromSpeech, { type: "done" }>, held = false): FakeWorker {
  const factory = (() => {
    factory.made += 1;
    const w = {
      onmessage: null as ((e: MessageEvent<FromSpeech>) => void) | null,
      onerror: null,
      terminate: vi.fn(),
      postMessage: vi.fn((msg: ToSpeech) => {
        factory.runs.push(msg);
        const send = (data: FromSpeech) => w.onmessage?.({ data } as MessageEvent<FromSpeech>);
        factory.send = send;
        if (held || msg.type === "prepare") return;
        setTimeout(() => {
          send({ type: "progress", stage: "load", fraction: 0.5, bytes: { loaded: 5, total: 10 } });
          send({ type: "model", modelId: "whisper-base", name: "Whisper base" });
          send({ type: "progress", stage: "transcribe", fraction: 1 });
          send(done);
        }, 0);
      }),
    };
    return w as unknown as ReturnType<SpeechWorkerFactory>;
  }) as FakeWorker;
  factory.made = 0;
  factory.runs = [];
  return factory;
}

/** 150 one-second lines, two voices, one of them an action item. */
const DONE: Extract<FromSpeech, { type: "done" }> = {
  type: "done",
  chunks: Array.from({ length: 150 }, (_, i) => ({
    start: i,
    end: i + 0.9,
    text: i === 3 ? "I will send the deck to the design team tomorrow." : `Line number ${i}.`,
  })),
  turns: [
    { start: 0, end: 75, id: 0 },
    { start: 75, end: 151, id: 1 },
  ],
};

const decode = vi.fn(async () => ({ audio: new Float32Array(16_000 * 150), durationMs: 150_000 }));
const probe = vi.fn(async () => 150_000 as number | null);

function setup(
  handlers: Record<string, Handler> = {},
  opts: { decode?: typeof decode; probe?: typeof probe; missing?: (repos: readonly string[]) => Promise<string[]>; device?: DeviceInfo; encoder?: PieceEncoder; worker?: FakeWorker } = {},
) {
  const order: string[] = [];
  const track =
    (method: string, answer: Handler): Handler =>
    (args) => {
      order.push(method);
      return answer(args);
    };
  const fake = fakeWorkspace({
    startMeeting: track("startMeeting", () => "m1"),
    appendSegments: track("appendSegments", (a) => ({ added: (a.segments as unknown[]).length, skipped: 0, nextSeq: 0 })),
    attachAudio: track("attachAudio", () => meeting({ id: "m1" })),
    endMeeting: track("endMeeting", () => meeting({ id: "m1" })),
    addAction: track("addAction", () => "a1"),
    recordingsLeft: () => 100,
    ...handlers,
  });
  type Upload = Workspace["blobs"]["upload"];
  const upload = fake.workspace.blobs.upload as unknown as ReturnType<typeof vi.fn<Upload>>;
  const realUpload = upload.getMockImplementation()!;
  upload.mockImplementation(async (meetingId, bytes, mime, durationMs) => {
    order.push("upload");
    return realUpload(meetingId, bytes, mime, durationMs);
  });
  const worker = opts.worker ?? fakeWorker(DONE);
  const onDone = vi.fn();
  render(
    <UploadRecording
      workspace={fake.workspace}
      onDone={onDone}
      onClose={() => {}}
      createWorker={worker}
      decode={opts.decode ?? decode}
      probe={opts.probe ?? probe}
      detect={async () => opts.device ?? LAPTOP}
      modelsMissing={opts.missing ?? (async () => [])}
      makeEncoder={async () => opts.encoder ?? OGG}
      billing={null}
      pollMs={5}
    />,
  );
  return { ...fake, order, onDone, worker, upload };
}

/** An encoder that writes each piece as four bytes ("OggS"). */
const OGG: PieceEncoder = { mime: "audio/ogg", pieceSeconds: 30, searchSeconds: 5, encode: async () => Uint8Array.of(0x4f, 0x67, 0x67, 0x53) };

/**
 * The contract's Cloud AI side: `transcribePiece` takes a piece, `transcribing`
 * shows it done (or as `outcome` says) once `ready()` allows, and `transcript`
 * answers a line per piece done, the first an action item.
 */
function cloudContract(outcome: (index: number, attempt: number) => Partial<PieceView> = () => ({ status: "done", lines: 1 }), ready: () => boolean = () => true) {
  const pieces = new Map<number, PieceView & { attempt: number }>();
  let n = 0;
  return {
    pieces,
    handlers: {
      transcribePiece: (a: Record<string, unknown>) => {
        const index = a.index as number;
        const attempt = (pieces.get(index)?.attempt ?? 0) + 1;
        n += 1;
        const actionId = `a.${n}`;
        pieces.set(index, { index, startMs: a.startMs as number, status: "sent", reason: "", code: "", fatal: false, lines: 0, actionId, attempt });
        return actionId;
      },
      transcribing: (a: Record<string, unknown>) =>
        [...pieces.values()]
          .filter((p) => p.index >= (a.fromIndex as number))
          .sort((x, y) => x.index - y.index)
          .map(({ attempt, ...p }) => (ready() ? { ...p, status: "done", lines: 1, ...outcome(p.index, attempt) } : p)),
      transcript: () => ({
        segments: [...pieces.values()]
          .filter((p) => p.status !== "failed" && outcome(p.index, p.attempt).status !== "failed")
          .sort((x, y) => x.index - y.index)
          .map(
            (p): SegmentView => ({
              seq: p.index * 100,
              startMs: p.startMs + 500,
              endMs: p.startMs + 2_500,
              speaker: "others",
              name: "",
              text: p.index === 0 ? "I will send the deck to the design team tomorrow." : `Piece ${p.index}.`,
              edited: false,
            }),
          ),
        next: null,
      }),
      nameSegments: (a: Record<string, unknown>) => (a.names as unknown[]).length,
    } satisfies Record<string, Handler>,
  };
}

function choose(size = 3, name = "standup.mp3", type = "audio/mpeg") {
  const file = new File([new Uint8Array(Math.min(size, 3))], name, { type });
  if (size > 1_000) Object.defineProperty(file, "size", { value: size });
  fireEvent.change(screen.getByTestId("upload-file"), { target: { files: [file] } });
}

describe("UploadRecording", () => {
  it("saves the transcript, then the audio, ends the meeting, and runs nothing else by itself", async () => {
    setAnalyzeWith("cloud", "summary");
    setAnalyzeWith("cloud", "analyze");
    setAnalyzeWith("cloud", "actions");
    const { order, sent, onDone, upload } = setup();
    choose();
    fireEvent.click(screen.getByTestId("upload-start"));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("m1"));
    // The parts go up inside `upload`, which then attaches them. No action items, summary or people: those are buttons.
    expect(order).toEqual(["startMeeting", "appendSegments", "appendSegments", "upload", "attachAudio", "endMeeting"]);
    expect(screen.queryByText(/Finding action items/)).toBeNull();
    const start = sent.find((s) => s.method === "startMeeting")!.args;
    expect(start).toMatchObject({ title: "standup", platform: "upload", url: "", model: "whisper-base", language: "en" });
    const batches = sent.filter((s) => s.method === "appendSegments").map((s) => (s.args.segments as unknown[]).length);
    expect(batches).toEqual([100, 50]);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(sent.find((s) => s.method === "attachAudio")!.args).toMatchObject({ meetingId: "m1", mime: "audio/mpeg", durationMs: 150_000 });
  });

  it("asks before downloading the speech and voice models: Cancel starts nothing, Download and continue transcribes", async () => {
    const decodeSpy = vi.fn(async () => ({ audio: new Float32Array(16_000 * 150), durationMs: 150_000 }));
    const { order, onDone, worker } = setup({}, { decode: decodeSpy, missing: async (repos) => [...repos] });
    choose();
    fireEvent.click(screen.getByTestId("upload-start"));
    let dialog = await screen.findByRole("dialog", { name: "Download a model to this browser?" });
    expect(dialog.textContent).toMatch(/Speech to text · Whisper/);
    expect(dialog.textContent).toContain("Telling voices apart · pyannote");
    expect(dialog.textContent).toContain("Voice prints · WeSpeaker");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Download a model to this browser?" })).toBeNull());
    expect(decodeSpy).not.toHaveBeenCalled();
    expect(worker.made).toBe(0);
    expect(order).toEqual([]);
    expect(screen.getByTestId("upload-start")).toBeTruthy();

    fireEvent.click(screen.getByTestId("upload-start"));
    dialog = await screen.findByRole("dialog", { name: "Download a model to this browser?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Download and continue" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("m1"));
    expect(order[0]).toBe("startMeeting");
  });

  it("says the model is being prepared, not a full download count, once every byte is in", async () => {
    const worker = fakeWorker(DONE, true);
    setup({}, { worker });
    choose();
    fireEvent.click(screen.getByTestId("upload-start"));
    await waitFor(() => expect(worker.runs).toHaveLength(1));
    act(() => worker.send({ type: "progress", stage: "load", fraction: 0.5, bytes: { loaded: 5_000_000, total: 10_000_000 } }));
    expect(await screen.findByText("5.0 / 10 MB")).toBeTruthy();
    expect(screen.getByText("Loading the speech model")).toBeTruthy();
    act(() => worker.send({ type: "progress", stage: "load", fraction: 1, bytes: { loaded: 10_000_000, total: 10_000_000 } }));
    expect(await screen.findByText("Preparing the speech model")).toBeTruthy();
    expect(screen.queryByText("10 / 10 MB")).toBeNull();
  });

  it("keeps no audio for a file too large for one blob", async () => {
    const { order, onDone, upload } = setup();
    choose(MAX_AUDIO_BYTES + 1);
    expect(screen.getByText(/The transcript is saved without the audio/)).toBeTruthy();
    fireEvent.click(screen.getByTestId("upload-start"));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("m1"));
    expect(upload).not.toHaveBeenCalled();
    expect(order).not.toContain("attachAudio");
  });

  it("refuses a recording over three hours before decoding it", async () => {
    const decodeSpy = vi.fn(async () => ({ audio: new Float32Array(16), durationMs: 1_000 }));
    const { order } = setup({}, { decode: decodeSpy, probe: vi.fn(async () => 5 * 60 * 60_000) });
    choose();
    fireEvent.click(screen.getByTestId("upload-start"));
    expect(await screen.findByText("Recordings up to 3 hours can be uploaded.")).toBeTruthy();
    expect(decodeSpy).not.toHaveBeenCalled();
    expect(order).toEqual([]);
  });

  it("ends a half-saved meeting when cancelled and offers to open it", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const { order, onDone, upload } = setup({
      appendSegments: async (a) => {
        order.push("appendSegments");
        await gate;
        return { added: (a.segments as unknown[]).length, skipped: 0, nextSeq: 0 };
      },
    });
    choose();
    fireEvent.click(screen.getByTestId("upload-start"));
    await waitFor(() => expect(order).toContain("appendSegments"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(order).toContain("endMeeting"));
    expect(screen.queryByText(/Nothing was saved/)).toBeNull();
    expect(screen.getByText(/the rest was cancelled/)).toBeTruthy();
    await act(async () => release());
    // A cancel keeps nothing more: not the audio either.
    expect(upload).not.toHaveBeenCalled();
    expect(order).not.toContain("attachAudio");
    expect(order).not.toContain("addAction");
    expect(screen.queryByTestId("upload-start")).toBeNull();
    fireEvent.click(screen.getByTestId("upload-open"));
    expect(onDone).toHaveBeenCalledWith("m1");
  });

  it("keeps the audio when saving the transcript fails after the meeting started", async () => {
    const { order, onDone, upload } = setup({
      appendSegments: () => {
        order.push("appendSegments");
        throw new Error("the node is unreachable");
      },
    });
    choose();
    fireEvent.click(screen.getByTestId("upload-start"));
    expect(await screen.findByText("the node is unreachable")).toBeTruthy();
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0]!.slice(0, 1)).toEqual(["m1"]);
    expect(order.indexOf("attachAudio")).toBeLessThan(order.indexOf("endMeeting"));
    expect(order).not.toContain("addAction");
    expect(screen.getByRole("status").textContent).toBe("The audio is saved, but the transcript is missing or incomplete; the rest did not finish.");
    expect(onDone).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("upload-open"));
    expect(onDone).toHaveBeenCalledWith("m1");
  });

  it("keeps a transcript whose save failed, and saves it on retry", async () => {
    let failing = true;
    const { sent, onDone } = setup({
      appendSegments: (a) => {
        if (failing) throw new Error("the node is unreachable");
        return { added: (a.segments as unknown[]).length, skipped: 0, nextSeq: 0 };
      },
    });
    choose();
    fireEvent.click(screen.getByTestId("upload-start"));
    expect(await screen.findByText("the node is unreachable")).toBeTruthy();
    failing = false;
    fireEvent.click(screen.getByTestId("upload-resave"));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("m1"));
    const resent = sent.filter((s) => s.method === "appendSegments").slice(1).flatMap((s) => s.args.segments as unknown[]);
    expect(resent).toHaveLength(150);
  });

  it("says in plain words that the node is out of reach, when saving and when saving again", async () => {
    const { onDone } = setup({
      appendSegments: () => {
        throw new SealedTransportError(503, undefined, "Sealed request refused: HTTP 503");
      },
    });
    const plain = "Can't reach Sylence right now. Check your connection, then try again.";
    choose();
    fireEvent.click(screen.getByTestId("upload-start"));
    expect((await screen.findByRole("alert")).textContent).toBe(plain);
    fireEvent.click(screen.getByTestId("upload-resave"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(plain));
    expect(screen.queryByText(/Sealed request refused/)).toBeNull();
    expect(onDone).not.toHaveBeenCalled();
  });

  it("asks before the page closes while a recording is being transcribed", async () => {
    let release: () => void = () => {};
    const slow = vi.fn(async () => {
      await new Promise<void>((r) => (release = r));
      return { audio: new Float32Array(16_000 * 150), durationMs: 150_000 };
    });
    const { onDone } = setup({}, { decode: slow });
    choose();
    fireEvent.click(screen.getByTestId("upload-start"));
    await waitFor(() => expect(slow).toHaveBeenCalledTimes(1));
    // The warning is registered in an effect, which can commit after decoding starts.
    await waitFor(() => {
      const leaving = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(leaving);
      expect(leaving.defaultPrevented).toBe(true);
    });
    await act(async () => release());
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("m1"));
  });

  it("starts one meeting when cancelled and started again while decoding", async () => {
    let first = true;
    let releaseFirst: () => void = () => {};
    const slowThenFast = vi.fn(async () => {
      if (first) {
        first = false;
        await new Promise<void>((r) => (releaseFirst = r));
      }
      return { audio: new Float32Array(16_000 * 150), durationMs: 150_000 };
    });
    const { order, onDone } = setup({}, { decode: slowThenFast });
    choose();
    fireEvent.click(screen.getByTestId("upload-start"));
    await waitFor(() => expect(slowThenFast).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("Cancelled. Nothing was saved.")).toBeTruthy();
    fireEvent.click(screen.getByTestId("upload-start"));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("m1"));
    await act(async () => releaseFirst());
    await new Promise((r) => setTimeout(r, 10));
    expect(order.filter((m) => m === "startMeeting")).toHaveLength(1);
  });

  it("goes on without the audio when attaching it fails: ends the meeting, says why", async () => {
    const { order, onDone } = setup({
      attachAudio: () => {
        order.push("attachAudio");
        throw new Error("the node refused the recording");
      },
    });
    choose();
    fireEvent.click(screen.getByTestId("upload-start"));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(onDone.mock.calls[0]).toEqual(["m1", "The audio could not be kept: the node refused the recording"]);
    expect(order).toContain("endMeeting");
    expect(order).not.toContain("addAction");
    expect(order.filter((m) => m === "startMeeting")).toHaveLength(1);
  });

  describe("a recording another meeting holds", () => {
    /** `attachAudio` refused as the contract refuses a file meeting `m0` holds. */
    const heldBy = (over: Partial<ReturnType<typeof meeting>> | null, handlers: Record<string, Handler> = {}) =>
      setup({
        attachAudio: () => {
          throw Object.assign(new Error("app error"), {
            appCode: "InAnotherMeeting",
            fields: { message: "that recording belongs to another meeting", meetingId: "m0" },
          });
        },
        getMeeting: () => {
          if (!over) throw Object.assign(new Error("app error"), { appCode: "NotFound", fields: { message: "no such meeting" } });
          return meeting({ id: "m0", title: "Board review", recorder: "bob", ...over });
        },
        myAccount: () => "bob",
        ...handlers,
      });

    it("moves it to this meeting when asked, then says it is saved", async () => {
      const { sent, order, onDone } = heldBy({}, { moveAudio: () => meeting({ id: "m1" }) });
      choose();
      fireEvent.click(screen.getByTestId("upload-start"));
      const choice = await screen.findByTestId("upload-elsewhere");
      expect(choice.textContent).toMatch(/^This recording is already attached to "Board review" \(.*2026.*\)\./);
      expect(screen.queryByText(/Transcribed on this laptop/)).toBeNull();
      // The transcript is done before the question: the meeting ended, nothing else run.
      expect(order).toContain("endMeeting");
      expect(order).not.toContain("addAction");
      expect(onDone).not.toHaveBeenCalled();
      expect(screen.queryByRole("alert")).toBeNull();
      fireEvent.click(within(choice).getByRole("button", { name: "Move it to this meeting" }));
      expect(await screen.findByText("The transcript and the audio are saved; the recording moved to this meeting.")).toBeTruthy();
      expect(screen.queryByTestId("upload-elsewhere")).toBeNull();
      expect(sent.find((s) => s.method === "moveAudio")!.args).toEqual({ meetingId: "m1", parts: 1, mime: "audio/mpeg", durationMs: 150_000 });
      fireEvent.click(screen.getByTestId("upload-open"));
      expect(onDone).toHaveBeenCalledWith("m1");
    });

    it("says why a move failed and still offers the choice", async () => {
      heldBy(
        {},
        {
          moveAudio: () => {
            throw Object.assign(new Error("app error"), { appCode: "Forbidden", fields: { message: "only the meeting's recorder may change it" } });
          },
        },
      );
      choose();
      fireEvent.click(screen.getByTestId("upload-start"));
      fireEvent.click(within(await screen.findByTestId("upload-elsewhere")).getByRole("button", { name: "Move it to this meeting" }));
      expect((await screen.findByRole("alert")).textContent).toBe("only the meeting's recorder may change it");
      expect(screen.getByTestId("upload-elsewhere")).toBeTruthy();
    });

    it("opens that meeting, and offers no move of a meeting someone else recorded", async () => {
      const { onDone } = heldBy({ recorder: "cy" });
      choose();
      fireEvent.click(screen.getByTestId("upload-start"));
      const choice = await screen.findByTestId("upload-elsewhere");
      expect(choice.textContent).toContain('"Board review"');
      expect(within(choice).queryByRole("button", { name: "Move it to this meeting" })).toBeNull();
      fireEvent.click(within(choice).getByRole("button", { name: "Open that meeting" }));
      expect(onDone).toHaveBeenCalledWith("m0");
    });

    it("keeps the transcript only, with no word about the audio, when that meeting cannot be read", async () => {
      const { onDone } = heldBy(null);
      choose();
      fireEvent.click(screen.getByTestId("upload-start"));
      const choice = await screen.findByTestId("upload-elsewhere");
      expect(choice.textContent).toMatch(/^This recording is already attached to another meeting\./);
      expect(within(choice).queryByRole("button", { name: "Open that meeting" })).toBeNull();
      fireEvent.click(within(choice).getByRole("button", { name: "Keep transcript only" }));
      expect(onDone.mock.calls).toEqual([["m1"]]);
    });
  });

  it("keeps no audio of a type the workspace does not keep, and still saves the transcript", async () => {
    const { order, onDone, upload } = setup();
    choose(3, "clip.mov", "video/quicktime");
    expect(screen.getByText(/transcribed without keeping the audio/)).toBeTruthy();
    fireEvent.click(screen.getByTestId("upload-start"));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("m1"));
    expect(upload).not.toHaveBeenCalled();
    expect(order).not.toContain("attachAudio");
  });

  it("uploads a type under its usual name", async () => {
    const { sent, onDone, upload } = setup();
    choose(3, "talk.mp3", "audio/mp3");
    fireEvent.click(screen.getByTestId("upload-start"));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("m1"));
    expect(upload.mock.calls[0]![2]).toBe("audio/mpeg");
    expect(sent.find((s) => s.method === "attachAudio")!.args).toMatchObject({ mime: "audio/mpeg" });
  });

  it("refuses a large file whose length the browser cannot tell", async () => {
    const decodeSpy = vi.fn(async () => ({ audio: new Float32Array(16), durationMs: 1_000 }));
    setup({}, { decode: decodeSpy, probe: vi.fn(async () => null) });
    choose(500 * 1024 * 1024);
    fireEvent.click(screen.getByTestId("upload-start"));
    expect(await screen.findByText(/cannot tell how long this recording is/)).toBeTruthy();
    expect(decodeSpy).not.toHaveBeenCalled();
  });

  it("ends a started meeting when the dialog goes away mid-run", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const { order } = setup({
      appendSegments: async (a) => {
        order.push("appendSegments");
        await gate;
        return { added: (a.segments as unknown[]).length, skipped: 0, nextSeq: 0 };
      },
    });
    choose();
    fireEvent.click(screen.getByTestId("upload-start"));
    await waitFor(() => expect(order).toContain("appendSegments"));
    cleanup();
    await waitFor(() => expect(order).toContain("endMeeting"));
    await act(async () => release());
    expect(order).not.toContain("attachAudio");
  });

  it("skips the audio without uploading it when the account is at its cap", async () => {
    const { order, onDone } = setup({ recordingsLeft: () => 0 });
    choose();
    fireEvent.click(screen.getByTestId("upload-start"));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(order).not.toContain("upload");
    expect(order).not.toContain("attachAudio");
    expect(String(onDone.mock.calls[0]![1])).toMatch(/100 recordings/);
  });

  it("offers every model, recommends the big one on a strong Mac reporting 4 GB, and remembers the pick", async () => {
    const { worker, onDone } = setup({}, { device: MAC });
    const picker = await screen.findByTestId("upload-model");
    expect(picker.textContent).toContain("Whisper large-v3 turbo");
    expect(picker.textContent).toContain("Recommended");
    expect(picker.textContent).toContain("1.5 GB · downloads once · fast here");
    expect(screen.getByTestId("upload-summary").textContent).toMatch(/Downloads Whisper large-v3 turbo \(1.5 GB\)/);
    expect(screen.getByTestId("upload-device").textContent).toContain("10 cores · WebGPU · 4 GB+ memory");
    expect(screen.getByTestId("upload-device").textContent).not.toContain("graphics chip");

    fireEvent.click(picker);
    const list = screen.getByRole("listbox");
    expect(within(list).getAllByRole("option").map((o) => o.textContent)).toEqual([
      expect.stringContaining("Whisper large-v3 turbo"),
      expect.stringContaining("Whisper base77 MB · on this device"),
      expect.stringContaining("Moonshine base"),
      expect.stringContaining("Moonshine tiny"),
    ]);
    // Keyboard: down twice to Moonshine base, Enter picks it.
    fireEvent.keyDown(list, { key: "ArrowDown" });
    fireEvent.keyDown(list, { key: "ArrowDown" });
    fireEvent.keyDown(list, { key: "Enter" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByTestId("upload-model").textContent).toContain("Moonshine base");
    expect(localStorage.getItem("sylence.upload.tier")).toBe("light");

    choose();
    fireEvent.click(screen.getByTestId("upload-start"));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("m1"));
    expect(worker.runs[0]).toMatchObject({ type: "run", tier: "light", language: "en" });
  });

  it("shows a warning instead of hiding a model, and greys out one that cannot run", async () => {
    setup({}, { device: LAPTOP });
    fireEvent.click(await screen.findByTestId("upload-model"));
    const best = screen.getByTestId("upload-model-best");
    expect(best.getAttribute("aria-disabled")).toBe("true");
    expect(best.textContent).toMatch(/Needs WebGPU/);
    fireEvent.click(best);
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByTestId("upload-model").textContent).toContain("Whisper base");

    fireEvent.change(screen.getByTestId("upload-language"), { target: { value: "de" } });
    fireEvent.click(screen.getByTestId("upload-model"));
    expect(screen.getByTestId("upload-model-light").textContent).toMatch(/English only/);
  });

  it("asks to download the model that was picked, and falls back from a remembered one that cannot run", async () => {
    localStorage.setItem("sylence.upload.tier", "ultralight");
    const seen: string[][] = [];
    const { worker, onDone } = setup({}, {
      device: { ...MAC, cached: [] },
      missing: async (repos) => {
        seen.push([...repos]);
        return [...repos];
      },
    });
    expect((await screen.findByTestId("upload-model")).textContent).toContain("Moonshine tiny");
    fireEvent.change(screen.getByTestId("upload-language"), { target: { value: "fr" } });
    expect(screen.getByTestId("upload-model").textContent).toContain("Whisper large-v3 turbo");
    choose();
    fireEvent.click(screen.getByTestId("upload-start"));
    const dialog = await screen.findByRole("dialog", { name: "Download a model to this browser?" });
    expect(dialog.textContent).toContain("Whisper large-v3 turbo");
    expect(seen.at(-1)![0]).toBe("onnx-community/whisper-large-v3-turbo");
    fireEvent.click(within(dialog).getByRole("button", { name: "Download and continue" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("m1"));
    expect(worker.runs[0]).toMatchObject({ tier: "best", language: "fr" });
  });
});

describe("UploadRecording with Cloud AI", () => {
  it.skipIf(CLOUD_AI_READY)("shows Cloud AI as coming soon and transcribes on this laptop, even where Cloud AI was kept", async () => {
    setAnalyzeWith("cloud");
    const { order, onDone, worker } = setup();
    const cloud = screen.getByTestId("upload-engine-cloud");
    expect(cloud.hasAttribute("disabled")).toBe(true);
    expect(describedBy(cloud)).toBe("Coming soon");
    expect(screen.getByTestId("upload-engine-local").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(cloud);
    expect(screen.queryByTestId("upload-cloud")).toBeNull();
    expect(await screen.findByTestId("upload-model")).toBeTruthy();
    choose();
    fireEvent.click(screen.getByTestId("upload-start"));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("m1"));
    expect(order).toContain("appendSegments");
    expect(order).not.toContain("transcribePiece");
    expect(worker.runs[0]!.type).toBe("run");
  });

  it.skipIf(!CLOUD_AI_READY)("transcribes on this laptop by default, with Cloud AI as the other choice", async () => {
    setup();
    expect(screen.getByTestId("upload-engine-local").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("upload-engine-cloud").textContent).toContain("Cloud AI");
    expect(await screen.findByTestId("upload-model")).toBeTruthy();
    fireEvent.click(screen.getByTestId("upload-engine-cloud"));
    expect(screen.queryByTestId("upload-model")).toBeNull();
    expect(screen.getByTestId("upload-summary").textContent).toBe(CLOUD_SUMMARY);
  });

  it.skipIf(!CLOUD_AI_READY)("defaults to Cloud AI when the workspace analyzes with it, saves without waiting on the voice models, and names the lines by voice after", async () => {
    setAnalyzeWith("cloud");
    let ready = false;
    const contract = cloudContract(undefined, () => ready);
    const { sent, order, onDone, worker } = setup(contract.handlers, { missing: async (repos) => [...repos], worker: fakeWorker(DONE, true) });
    expect(screen.getByTestId("upload-engine-cloud").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("upload-summary").textContent).toBe("Transcribed by Cloud AI. Only the voice models (36 MB) download, once, to tell voices apart.");
    expect(screen.queryByTestId("upload-model")).toBeNull();
    choose();
    fireEvent.click(screen.getByTestId("upload-start"));
    const dialog = await screen.findByRole("dialog", { name: "Download a model to this browser?" });
    expect(dialog.textContent).toContain("Telling voices apart · pyannote");
    expect(dialog.textContent).not.toMatch(/Whisper|Moonshine/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Download and continue" }));

    // Three pieces in flight while Cloud AI works on them.
    await waitFor(() => expect(screen.getByTestId("upload-cloud-progress").textContent).toMatch(/^Cloud AI is transcribing · 0 of \d+$/));
    await waitFor(() => expect(contract.pieces.size).toBe(3));
    expect(screen.getByTestId("upload-dialog").textContent).not.toMatch(/voice models|Telling voices apart/);
    ready = true;
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("m1", SPEAKERS_LATER));
    expect(sent.some((x) => x.method === "nameSegments")).toBe(false);
    worker.send(DONE);

    const start = sent.find((x) => x.method === "startMeeting")!.args;
    expect(start).toMatchObject({ platform: "upload", model: "Cloud AI", language: "en" });
    const piecesSent = sent.filter((x) => x.method === "transcribePiece").map((x) => x.args);
    expect(piecesSent.length).toBeGreaterThanOrEqual(5);
    piecesSent.forEach((a, i) => expect(a).toMatchObject({ meetingId: "m1", index: i, mime: "audio/ogg", audio: "T2dnUw", language: "en" }));
    const starts = piecesSent.map((a) => a.startMs as number);
    expect(starts[0]).toBe(0);
    expect(starts.every((v, i) => i === 0 || v > starts[i - 1]!)).toBe(true);
    expect(starts.at(-1)!).toBeLessThan(150_000);
    expect(order).not.toContain("appendSegments");
    // The voice models ran on the samples alone (no speech model), and their labels name the lines.
    expect(worker.runs.map((r) => r.type)).toEqual(["prepare", "voices"]);
    await waitFor(() => expect(sent.some((x) => x.method === "nameSegments")).toBe(true));
    const names = sent.filter((x) => x.method === "nameSegments").flatMap((x) => x.args.names as { seq: number; name: string }[]);
    expect(names).toHaveLength(piecesSent.length);
    expect(names[0]).toEqual({ seq: 0, name: "Speaker 1" });
    expect(names.at(-1)!.name).toBe("Speaker 2");
    expect(order.indexOf("endMeeting")).toBeGreaterThan(order.indexOf("attachAudio"));
    // Cloud AI transcribed it, and that is all it did: no action items, summary or people by themselves.
    expect(sent.filter((x) => /^(addAction|analyzeWithAi|setSummary|setInsights)$/.test(x.method))).toEqual([]);
  });

  it.skipIf(!CLOUD_AI_READY)("remembers Cloud AI once picked; the voices' progress and failure stay for the meeting's page, naming nothing", async () => {
    const contract = cloudContract();
    const { sent, onDone, worker } = setup(contract.handlers, { worker: fakeWorker(DONE, true) });
    fireEvent.click(screen.getByTestId("upload-engine-cloud"));
    choose();
    fireEvent.click(screen.getByTestId("upload-start"));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("m1", SPEAKERS_LATER));
    expect(getAnalyzeWith()).toBe("cloud");
    const job = renderHook(() => useVoicesJob("m1"));
    expect(job.result.current).toMatchObject({ step: "Loading the voice models" });
    act(() => worker.send({ type: "progress", stage: "voices", fraction: 1, bytes: { loaded: 10, total: 10 } }));
    expect(job.result.current).toMatchObject({ step: "Preparing the voice models", fraction: 0.4 });
    act(() => worker.send({ type: "error", error: "no WebAssembly" }));
    expect(job.result.current).toEqual({ meetingId: "m1", error: "no WebAssembly" });
    expect(sent.some((x) => x.method === "nameSegments")).toBe(false);
    act(() => setVoicesJob("m1", null));
  });

  it.skipIf(!CLOUD_AI_READY)("sends a failed piece again twice, then saves the rest and says what is missing", async () => {
    setAnalyzeWith("cloud");
    const contract = cloudContract((index) => (index === 1 ? { status: "failed", reason: "the inference service answered 502", code: "provider_error", fatal: false, lines: 0 } : { status: "done", lines: 1 }));
    const { sent, onDone } = setup(contract.handlers);
    choose();
    fireEvent.click(screen.getByTestId("upload-start"));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(sent.filter((x) => x.method === "transcribePiece" && x.args.index === 1)).toHaveLength(3);
    const [id, note] = onDone.mock.calls[0]!;
    expect(id).toBe("m1");
    expect(String(note)).toMatch(/^Cloud AI could not transcribe 1 stretch of \d+, so the transcript has gaps there\. Cloud AI couldn't answer this time/);
  });

  it.skipIf(!CLOUD_AI_READY)("stops on a refusal of the workspace's Cloud AI, says so in words, and ends the meeting", async () => {
    setAnalyzeWith("cloud");
    const contract = cloudContract(() => ({ status: "failed", reason: "this workspace's Cloud AI does not let Sylence ask it", code: "no_access", fatal: true, lines: 0 }));
    const { sent, order, onDone, upload } = setup(contract.handlers);
    choose();
    fireEvent.click(screen.getByTestId("upload-start"));
    expect(await screen.findByText(/This workspace's Cloud AI doesn't let Sylence ask it/)).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
    expect(order).toContain("endMeeting");
    // The voice models started with the upload; the failed run leaves no voices job loading on the meeting.
    expect(renderHook(() => useVoicesJob("m1")).result.current).toBeNull();
    // Every piece failed, yet the recording is kept for playback.
    expect(upload).toHaveBeenCalledTimes(1);
    expect(sent.find((x) => x.method === "attachAudio")!.args).toMatchObject({ meetingId: "m1", mime: "audio/mpeg", durationMs: 150_000 });
    expect(order.indexOf("attachAudio")).toBeLessThan(order.indexOf("endMeeting"));
    expect(screen.getByRole("status").textContent).toMatch(/^The audio is saved, but the transcript is missing or incomplete/);
    expect(sent.filter((x) => x.method === "transcribePiece").length).toBeLessThanOrEqual(3);
    expect(screen.getByTestId("upload-open")).toBeTruthy();
  });

  it("transcribes on this laptop when picked, even where the workspace analyzes with Cloud AI", async () => {
    setAnalyzeWith("cloud");
    const { order, onDone, worker } = setup();
    fireEvent.click(screen.getByTestId("upload-engine-local"));
    expect(await screen.findByTestId("upload-model")).toBeTruthy();
    choose();
    fireEvent.click(screen.getByTestId("upload-start"));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("m1"));
    expect(getAnalyzeWith()).toBe("local");
    expect(order).toContain("appendSegments");
    expect(order).not.toContain("transcribePiece");
    expect(worker.runs[0]!.type).toBe("run");
  });
});
