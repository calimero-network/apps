import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EMOTION_MODEL, WRITERS } from "./ai/insightsProtocol";
import { VOICE_MODELS } from "./ai/speechProtocol";
import { MODEL_REVISIONS } from "./ai/models";
import { formatMb, modelToDownload, MODEL_SIZES_MB } from "./lib/modelDownloads";
import { missingModels } from "./lib/storedModels";
import { useModelConsent, type MissingModels } from "./useModelConsent";

afterEach(cleanup);

/** A page with one button that asks before "downloading" `repos`. */
function Harness({ repos, missing, onAnswer }: { repos: string[]; missing: MissingModels; onAnswer: (ok: boolean) => void }) {
  const consent = useModelConsent(missing);
  const [asked, setAsked] = useState(0);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setAsked((n) => n + 1);
          void consent.confirm(repos).then(onAnswer);
        }}
      >
        Go {asked}
      </button>
      {consent.dialog}
    </>
  );
}

const dialog = () => screen.queryByRole("dialog", { name: "Download a model to this browser?" });

describe("useModelConsent", () => {
  it("resolves at once with no dialog when every model is stored", async () => {
    const onAnswer = vi.fn();
    const missing = vi.fn(async () => []);
    render(<Harness repos={[EMOTION_MODEL.repo]} missing={missing} onAnswer={onAnswer} />);
    fireEvent.click(screen.getByRole("button", { name: /Go/ }));
    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith(true));
    expect(missing).toHaveBeenCalledWith([EMOTION_MODEL.repo]);
    expect(dialog()).toBeNull();
  });

  it("lists each model to download with its size and its Hugging Face page at the pinned commit", async () => {
    const onAnswer = vi.fn();
    const repos = [EMOTION_MODEL.repo, WRITERS.small.repo, VOICE_MODELS.segmentation.repo];
    // The emotion model is stored already: only the other two are listed.
    render(<Harness repos={repos} missing={async (r) => r.filter((x) => x !== EMOTION_MODEL.repo)} onAnswer={onAnswer} />);
    fireEvent.click(screen.getByRole("button", { name: /Go/ }));
    const d = await screen.findByRole("dialog", { name: "Download a model to this browser?" });
    expect(d.getAttribute("aria-modal")).toBe("true");
    const items = within(d).getAllByTestId("model-download-item");
    expect(items).toHaveLength(2);
    expect(items[0]!.textContent).toContain("Profiles and notes · Qwen2.5 0.5B");
    expect(items[0]!.textContent).toContain("483 MB");
    expect(items[1]!.textContent).toContain("Telling voices apart · pyannote");
    expect(items[1]!.textContent).toContain("2 MB");
    expect(d.textContent).toContain("In all");
    expect(d.textContent).toContain("485 MB");
    const link = within(items[0]!).getByRole("link");
    expect(link.getAttribute("href")).toBe(`https://huggingface.co/${WRITERS.small.repo}/tree/${MODEL_REVISIONS[WRITERS.small.repo]}`);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(d.textContent).toMatch(/once from Hugging Face/);
    expect(d.textContent).toMatch(/never leaves this laptop/);
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("Cancel answers false and closes", async () => {
    const onAnswer = vi.fn();
    render(<Harness repos={[EMOTION_MODEL.repo]} missing={async (r) => [...r]} onAnswer={onAnswer} />);
    fireEvent.click(screen.getByRole("button", { name: /Go/ }));
    const d = await screen.findByRole("dialog");
    fireEvent.click(within(d).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith(false));
    expect(dialog()).toBeNull();
  });

  it("Esc and a click on the backdrop cancel", async () => {
    const onAnswer = vi.fn();
    render(<Harness repos={[EMOTION_MODEL.repo]} missing={async (r) => [...r]} onAnswer={onAnswer} />);
    fireEvent.click(screen.getByRole("button", { name: /Go/ }));
    fireEvent.keyDown(await screen.findByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(onAnswer).toHaveBeenLastCalledWith(false));

    fireEvent.click(screen.getByRole("button", { name: /Go/ }));
    const d = await screen.findByRole("dialog");
    fireEvent.mouseDown(d);
    fireEvent.click(d);
    await waitFor(() => expect(onAnswer).toHaveBeenCalledTimes(2));
    expect(onAnswer).toHaveBeenLastCalledWith(false);
  });

  it("Download and continue answers true; focus starts on it and goes back after", async () => {
    const onAnswer = vi.fn();
    render(<Harness repos={[EMOTION_MODEL.repo]} missing={async (r) => [...r]} onAnswer={onAnswer} />);
    const go = screen.getByRole("button", { name: /Go/ });
    go.focus();
    fireEvent.click(go);
    const d = await screen.findByRole("dialog");
    const primary = within(d).getByRole("button", { name: "Download and continue" });
    expect(document.activeElement).toBe(primary);
    // Tab from the last control comes back to the first, inside the dialog.
    fireEvent.keyDown(primary, { key: "Tab" });
    expect(d.contains(document.activeElement)).toBe(true);
    fireEvent.click(primary);
    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith(true));
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(go);
  });

  it("answers false if the page goes away while asking", async () => {
    const onAnswer = vi.fn();
    const view = render(<Harness repos={[EMOTION_MODEL.repo]} missing={async (r) => [...r]} onAnswer={onAnswer} />);
    fireEvent.click(screen.getByRole("button", { name: /Go/ }));
    await screen.findByRole("dialog");
    view.unmount();
    await act(async () => undefined);
    expect(onAnswer).toHaveBeenCalledWith(false);
  });
});

describe("model download helpers", () => {
  it("knows the size and name of every pinned model", () => {
    for (const repo of Object.keys(MODEL_REVISIONS)) {
      const m = modelToDownload(repo);
      expect(MODEL_SIZES_MB[repo], repo).toBeGreaterThan(0);
      expect(m.name).not.toBe(repo);
    }
    expect(formatMb(125)).toBe("125 MB");
    expect(formatMb(1221)).toBe("1.2 GB");
  });

  it("missingModels reads the cache once and keeps the order asked", async () => {
    const hf = (repo: string, file: string) => `https://huggingface.co/${repo}/resolve/abc/${file}`;
    const keys = [new Request(hf(EMOTION_MODEL.repo, "onnx/model_quantized.onnx")), new Request(hf(WRITERS.small.repo, "config.json"))];
    const open = vi.fn(async () => ({ keys: async () => keys }));
    const store = { open } as unknown as CacheStorage;
    expect(await missingModels([WRITERS.small.repo, EMOTION_MODEL.repo, VOICE_MODELS.embedding.repo], store)).toEqual([
      WRITERS.small.repo,
      VOICE_MODELS.embedding.repo,
    ]);
    expect(open).toHaveBeenCalledTimes(1);
    expect(await missingModels([EMOTION_MODEL.repo], undefined)).toEqual([EMOTION_MODEL.repo]);
  });
});
