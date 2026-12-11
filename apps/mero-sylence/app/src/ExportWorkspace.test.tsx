import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MeetingView } from "./generated/client";
import { ExportWorkspace, type ExportTarget } from "./ExportWorkspace";
import type { ArchiveSink, ExportSource } from "./lib/exportWorkspace";
import type { WorkspaceBlobs } from "./useWorkspace";

afterEach(cleanup);

const meeting = (id: string, title: string): MeetingView =>
  ({ id, title, platform: "zoom", startedAt: "0", durationMs: 0, summary: "", segments: 0, recorder: "acct-john", audio: null, speakerNames: [] }) as unknown as MeetingView;

/** A workspace of `n` meetings without recordings; `gate` holds each transcript read until released. */
function workspace(n: number, gate?: Promise<void>): ExportSource {
  return {
    listMeetings: async () => Array.from({ length: n }, (_, i) => meeting(`m${i}`, `Call with Eve ${i + 1}`)),
    transcript: async () => {
      await gate;
      return { segments: [], next: null };
    },
    listActions: async () => [],
    insights: async () => null,
    listFolders: async () => [],
    folderMeetings: async () => [],
  };
}

const blobs: WorkspaceBlobs = { appId: "app", upload: () => Promise.reject(new Error("no")), download: () => Promise.reject(new Error("no")) };

function sinkTarget() {
  const written: string[] = [];
  let aborted = false;
  const sink: ArchiveSink = {
    open: async (name) =>
      new WritableStream<Uint8Array>({
        close: () => void written.push(name),
        abort: () => void (aborted = true),
      }),
  };
  const target: ExportTarget = { pick: vi.fn(async () => ({ sink, split: false })) };
  return { target, written, aborted: () => aborted };
}

const props = { blobs, workspaceName: "Acme", me: "acct-john", nameOf: () => "John" };

describe("Export workspace", () => {
  it("shows a lock and an upsell without the Cloud plan, and no export button", async () => {
    render(<ExportWorkspace {...props} client={workspace(1)} premium={async () => false} />);
    expect((await screen.findByTestId("export-locked")).textContent).toMatch(/Part of the Cloud plan/);
    expect(screen.queryByTestId("export-start")).toBeNull();
  });

  it("works with no lock while billing is off", async () => {
    render(<ExportWorkspace {...props} client={workspace(1)} />);
    expect(await screen.findByTestId("export-start")).toBeTruthy();
    expect(screen.queryByTestId("export-locked")).toBeNull();
    expect(screen.queryByText(/Coming soon/)).toBeNull();
  });

  it("exports with the Cloud plan and says what it wrote", async () => {
    const { target, written } = sinkTarget();
    render(<ExportWorkspace {...props} client={workspace(2)} premium={async () => true} target={target} />);
    fireEvent.click(await screen.findByTestId("export-start"));
    expect(target.pick).toHaveBeenCalledWith(expect.stringMatching(/^sylence-acme-\d{4}-\d\d-\d\d\.zip$/));
    await waitFor(() => expect(screen.getByTestId("export-dialog").textContent).toMatch(/Exported Acme/));
    expect(screen.getByTestId("export-dialog").textContent).toMatch(/2 meetings/);
    expect(written).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByText(/Exported Acme/)).toBeNull();
  });

  it("shows progress while running, and Cancel stops it", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { target, written, aborted } = sinkTarget();
    render(<ExportWorkspace {...props} client={workspace(3, gate)} premium={async () => true} target={target} />);
    fireEvent.click(await screen.findByTestId("export-start"));
    await waitFor(() => expect(screen.getByTestId("export-count").textContent).toBe("0 of 3 meetings"));
    expect(screen.getByTestId("export-bytes").textContent).toMatch(/written/);
    fireEvent.click(screen.getByTestId("export-cancel"));
    release();
    await waitFor(() => expect(screen.queryByTestId("export-cancel")).toBeNull());
    expect(written).toHaveLength(0);
    expect(aborted()).toBe(true);
    expect(screen.queryByText(/The export stopped/)).toBeNull();
  });

  it("does nothing when the file picker is closed", async () => {
    const target: ExportTarget = { pick: async () => null };
    render(<ExportWorkspace {...props} client={workspace(1)} premium={async () => true} target={target} />);
    fireEvent.click(await screen.findByTestId("export-start"));
    await waitFor(() => expect((screen.getByTestId("export-start") as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByText(/Exporting/)).toBeNull();
  });
});
