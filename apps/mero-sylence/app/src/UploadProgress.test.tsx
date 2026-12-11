import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  STALL_MS,
  UploadProgress,
  type Run,
  type Step,
} from "./UploadProgress";

const CLOUD: Step[] = [
  { id: "decode", label: "Reading the recording" },
  { id: "transcribe", label: "Transcribing with Cloud AI" },
  { id: "save", label: "Saving to the workspace" },
];

const LOCAL: Step[] = [
  { id: "decode", label: "Reading the recording" },
  { id: "load", label: "Loading the speech model" },
  { id: "transcribe", label: "Transcribing" },
  { id: "save", label: "Saving to the workspace" },
];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function show(run: Run, steps = CLOUD, overall = 0.1) {
  const view = render(
    <UploadProgress steps={steps} run={run} overall={overall} />,
  );
  return {
    ...view,
    update: (next: Run, at = overall) =>
      view.rerender(<UploadProgress steps={steps} run={next} overall={at} />),
  };
}

const tick = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe("UploadProgress", () => {
  it("counts the time so far every second", () => {
    show({ step: "decode", fraction: 0 });
    expect(screen.getByTestId("upload-elapsed").textContent).toBe(
      "Elapsed 0:00",
    );
    tick(1_000);
    expect(screen.getByTestId("upload-elapsed").textContent).toBe(
      "Elapsed 0:01",
    );
    tick(82_000);
    expect(screen.getByTestId("upload-elapsed").textContent).toBe(
      "Elapsed 1:23",
    );
  });

  it("says the time left only once the first piece is in: time so far over pieces done, times pieces left", () => {
    const { update } = show({
      step: "transcribe",
      fraction: 0,
      count: { done: 0, total: 5 },
    });
    tick(30_000);
    expect(screen.queryByTestId("upload-left")).toBeNull();
    update({ step: "transcribe", fraction: 0.2, count: { done: 1, total: 5 } });
    tick(1_000);
    // 31 s for one piece, four to go: about 2 min.
    expect(screen.getByTestId("upload-left").textContent).toBe(
      "About 2 min left",
    );
    update({ step: "transcribe", fraction: 0.8, count: { done: 4, total: 5 } });
    tick(1_000);
    expect(screen.getByTestId("upload-left").textContent).toBe(
      "Less than a minute left",
    );
    update({ step: "save", fraction: 0 });
    expect(screen.queryByTestId("upload-left")).toBeNull();
  });

  it("measures Cloud AI's pace from the first piece sent, not from starting the meeting", () => {
    const { update } = show({ step: "transcribe", fraction: 0 });
    tick(60_000);
    update({ step: "transcribe", fraction: 0, count: { done: 0, total: 3 } });
    tick(60_000);
    update({
      step: "transcribe",
      fraction: 1 / 3,
      count: { done: 1, total: 3 },
    });
    tick(1_000);
    expect(screen.getByTestId("upload-left").textContent).toBe(
      "About 2 min left",
    );
  });

  it("gives the time and the estimate on this laptop too, from the transcribing step's share done", () => {
    const { update } = show({ step: "load", fraction: 0.5 }, LOCAL);
    tick(5_000);
    expect(screen.queryByTestId("upload-left")).toBeNull();
    update({ step: "transcribe", fraction: 0 });
    tick(60_000);
    update({ step: "transcribe", fraction: 0.25 });
    tick(1_000);
    expect(screen.getByTestId("upload-elapsed").textContent).toBe(
      "Elapsed 1:06",
    );
    expect(screen.getByTestId("upload-left").textContent).toBe(
      "About 3 min left",
    );
    expect(screen.queryByTestId("upload-pieces")).toBeNull();
  });

  it("shimmers the bar once it has not moved for two seconds, and stops when it moves", () => {
    const { update } = show(
      { step: "transcribe", fraction: 0, count: { done: 0, total: 4 } },
      CLOUD,
      0.1,
    );
    const bar = screen.getByTestId("upload-bar");
    tick(STALL_MS - 100);
    expect(bar.classList.contains("stalled")).toBe(false);
    tick(100);
    expect(bar.classList.contains("stalled")).toBe(true);
    update(
      { step: "transcribe", fraction: 0.25, count: { done: 1, total: 4 } },
      0.3,
    );
    expect(bar.classList.contains("stalled")).toBe(false);
    tick(STALL_MS);
    expect(bar.classList.contains("stalled")).toBe(true);
  });

  it("fills a cell per piece transcribed, and pulses the cloud while pieces are out", () => {
    const { update } = show({
      step: "transcribe",
      fraction: 0,
      count: { done: 0, total: 4 },
    });
    const cells = () => [
      ...screen.getByTestId("upload-pieces").querySelectorAll(".upload-piece"),
    ];
    expect(cells()).toHaveLength(4);
    expect(cells().filter((c) => c.classList.contains("done"))).toHaveLength(0);
    expect(
      screen.getByTestId("upload-pieces-cloud").classList.contains("busy"),
    ).toBe(true);
    update({ step: "transcribe", fraction: 0.5, count: { done: 2, total: 4 } });
    expect(cells().map((c) => c.className)).toEqual([
      "upload-piece done",
      "upload-piece done",
      "upload-piece current",
      "upload-piece",
    ]);
    expect(
      screen.getByRole("img", { name: "2 of 4 pieces transcribed" }),
    ).toBeTruthy();
    // More pieces are made than first thought: the row grows.
    update({ step: "transcribe", fraction: 0.8, count: { done: 4, total: 5 } });
    expect(cells()).toHaveLength(5);
    update({ step: "transcribe", fraction: 1, count: { done: 5, total: 5 } });
    expect(cells().every((c) => c.classList.contains("done"))).toBe(true);
    expect(
      screen.getByTestId("upload-pieces-cloud").classList.contains("busy"),
    ).toBe(false);
  });

  it("marks the steps behind as done and the current one as active", () => {
    show({ step: "transcribe", fraction: 0, count: { done: 0, total: 2 } });
    const items = screen.getAllByRole("listitem");
    expect(items.map((li) => li.className)).toEqual([
      "upload-step done",
      "upload-step active",
      "upload-step todo",
    ]);
    expect(screen.getByTestId("upload-cloud-progress").textContent).toBe(
      "Cloud AI is transcribing · 0 of 2",
    );
  });
});
