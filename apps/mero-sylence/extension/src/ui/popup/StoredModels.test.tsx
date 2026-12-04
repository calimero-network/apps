import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeChrome } from "../../test/fakeChrome";
import { bytesLabel, loadingLabel } from "../modelLabels";
import { StoredModels } from "./StoredModels";

const hf = (repo: string, file: string) => `https://huggingface.co/${repo}/resolve/main/${file}`;
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0 Safari/537.36";
const WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0";

function store(files: Record<string, number>) {
  const deleted: string[] = [];
  const cache = {
    keys: async () => Object.keys(files).filter((u) => !deleted.includes(u)).map((url) => ({ url })),
    match: async (r: { url: string }) => ({ headers: new Headers({ "content-length": String(files[r.url]) }) }),
    delete: async (r: { url: string }) => (deleted.push(r.url), true),
  };
  return { store: { open: async () => cache } as unknown as CacheStorage, deleted };
}

const FILES = {
  [hf("onnx-community/whisper-base", "onnx/encoder_model_quantized.onnx")]: 25_000_000,
  [hf("onnx-community/whisper-base", "onnx/decoder_model_merged_quantized.onnx")]: 52_000_000,
  [hf("onnx-community/Qwen2.5-1.5B-Instruct", "onnx/model_q4f16.onnx")]: 1_221_000_000,
};

let fake: ReturnType<typeof installFakeChrome>;
beforeEach(() => {
  fake = installFakeChrome();
});

describe("labels", () => {
  it("says Downloading only for a model not on the laptop", () => {
    expect(loadingLabel("Whisper base", 0.42, false)).toBe("Downloading Whisper base · 42%");
    expect(loadingLabel("Whisper base", 0.42, true)).toBe("Loading Whisper base…");
    expect(bytesLabel(0)).toBe("—");
    expect(bytesLabel(77_000_000)).toBe("77 MB");
    expect(bytesLabel(1_467_000_000)).toBe("1.5 GB");
  });
});

describe("settings: models on this laptop", () => {
  it("lists each model with its size and the total, and where Chrome keeps them on a Mac", async () => {
    const { store: s } = store(FILES);
    render(<StoredModels store={s} userAgent={MAC} />);
    const speech = await screen.findByTestId("stored-speech-balanced");
    expect(speech.textContent).toContain("Whisper base");
    expect(speech.textContent).toContain("77 MB");
    expect(screen.getByTestId("stored-notes-better").textContent).toContain("1.2 GB");
    expect(screen.getByTestId("stored-total").textContent).toBe("1.3 GB in all");
    const where = screen.getByTestId("stored-where");
    expect(where.textContent).toMatch(/Chrome.s own storage for the Sylence extension/);
    expect(where.textContent).toContain("~/Library/Application Support/Google/Chrome/<Profile>/Service Worker/CacheStorage");
  });

  it("copies the path", async () => {
    let copied = "";
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => void (copied = t) } });
    render(<StoredModels store={store(FILES).store} userAgent={MAC} />);
    fireEvent.click(await screen.findByRole("button", { name: "Copy path" }));
    await waitFor(() => expect(copied).toBe("~/Library/Application Support/Google/Chrome/<Profile>/Service Worker/CacheStorage"));
    expect(await screen.findByText("Copied")).toBeTruthy();
  });

  it("elsewhere: a general note, no path to copy", async () => {
    render(<StoredModels store={store(FILES).store} userAgent={WIN} />);
    await screen.findByTestId("stored-speech-balanced");
    expect(screen.queryByRole("button", { name: "Copy path" })).toBeNull();
    expect(screen.getByTestId("stored-where").textContent).toMatch(/inside your Chrome profile folder/);
  });

  it("removes a model only after it is confirmed", async () => {
    const f = store(FILES);
    let changed = 0;
    render(<StoredModels store={f.store} userAgent={WIN} onChanged={() => changed++} />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove Whisper base" }));
    expect(f.deleted).toEqual([]);
    const ask = screen.getByRole("group", { name: "Remove Whisper base?" });
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("group", { name: "Remove Whisper base?" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Remove Whisper base" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Remove Whisper base?" })).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.queryByTestId("stored-speech-balanced")).toBeNull());
    expect(f.deleted.every((u) => u.includes("/onnx-community/whisper-base/"))).toBe(true);
    expect(f.deleted).toHaveLength(2);
    expect(changed).toBe(1);
    expect(screen.getByTestId("stored-notes-better")).toBeTruthy();
  });

  it("nothing downloaded", async () => {
    render(<StoredModels store={store({}).store} userAgent={WIN} />);
    expect(await screen.findByText(/Nothing downloaded yet/)).toBeTruthy();
    expect(screen.queryByTestId("stored-total")).toBeNull();
  });

  it("opens Chrome's settings page for the extension's stored data", async () => {
    render(<StoredModels store={store(FILES).store} userAgent={MAC} />);
    fireEvent.click(await screen.findByTestId("stored-show"));
    await waitFor(() => expect(fake.created).toEqual(["chrome://settings/content/siteDetails?site=chrome-extension%3A%2F%2Ftest"]));
  });

  it("falls back to every site's data when that page will not open", async () => {
    const create = vi.mocked(chrome.tabs.create);
    create.mockRejectedValueOnce(new Error("Cannot open"));
    render(<StoredModels store={store(FILES).store} userAgent={WIN} />);
    fireEvent.click(await screen.findByTestId("stored-show"));
    await waitFor(() => expect(fake.created).toEqual(["chrome://settings/content/all"]));
  });
});
