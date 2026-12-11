// @vitest-environment node
import { createHash } from "node:crypto";
import { unzipSync, strFromU8 } from "fflate";
import { describe, expect, it, vi } from "vitest";
import type { ActionView, FolderMeeting, FolderView, Insights, MeetingView, SegmentView } from "../generated/client";
import { isPremium, mockBilling, type BillingClient } from "./billing";
import {
  archiveName,
  downloadSink,
  exportWorkspace,
  isCancel,
  planParts,
  scriptJson,
  uniqueSlugs,
  type ArchiveSink,
  type ExportOptions,
  type ExportProgress,
  type ExportSource,
} from "./exportWorkspace";
import { speakerKey, keyName, toMarkdown } from "./transcript";

const NOW = new Date("2026-12-11T10:00:00Z");

function meeting(id: string, title: string, over: Partial<MeetingView> = {}): MeetingView {
  return {
    id,
    title,
    platform: "meet",
    url: "",
    model: "",
    language: "en",
    recorder: "acct-john",
    startedAt: String(Date.UTC(2026, 10, 23, 14, 5)),
    endedAt: "",
    durationMs: 12 * 60_000,
    summary: `What ${title} settled.`,
    segments: 3,
    words: 30,
    nextSeq: 3,
    revised: false,
    live: false,
    openActions: 1,
    audio: { blob: `blob-${id}`, mime: "audio/webm;codecs=opus", size: 5, durationMs: 12 * 60_000 },
    speakerNames: [{ label: "others", name: "Eve" }],
    speakers: [],
    notified: true,
    ...over,
  };
}

const seg = (seq: number, speaker: string, text: string, name = ""): SegmentView => ({
  seq,
  startMs: seq * 4_000,
  endMs: seq * 4_000 + 3_000,
  speaker,
  name,
  text,
  edited: false,
});

interface Fixture {
  meetings: MeetingView[];
  segments: Record<string, SegmentView[]>;
  actions: Record<string, ActionView[]>;
  insights: Record<string, Insights | null>;
  folders: { folder: FolderView; ids: string[] }[];
}

function fixture(): Fixture {
  const meetings = [
    meeting("m1", "Weekly sync"),
    meeting("m2", "Weekly sync", { audio: { blob: "blob-m2", mime: "audio/mpeg", size: 5, durationMs: 1 } }),
    meeting("m3", "Design review: </script> & more", { audio: null }),
  ];
  const action = (meetingId: string, text: string, done: boolean): ActionView => ({
    id: `${meetingId}-${text}`,
    meetingId,
    text,
    assignee: "Sam",
    done,
    sourceSeq: null,
    createdBy: "acct-john",
    createdAt: "0",
    updatedAt: "0",
  });
  return {
    meetings,
    segments: {
      m1: [seg(0, "you", "Hello all"), seg(1, "others", "Hi John"), seg(2, "others", "Ship it", "Alex"), seg(3, "you", "Agreed"), seg(4, "others", "Bye")],
      m2: [seg(0, "you", "Second sync")],
      m3: [],
    },
    actions: { m1: [action("m1", "Send the notes", false), action("m1", "Book the room", true)], m2: [], m3: [] },
    insights: {
      m1: { model: "x", updatedBy: "acct-john", updatedAt: "0", people: [{ label: "others", tone: "Warm", profile: "Asks good questions.", emotions: [{ label: "calm", share: 600 }], keyPoints: ["Wants a date"] }] },
      m2: null,
      m3: null,
    },
    folders: [{ folder: { id: "f1", name: "Hiring", kind: "interviews" } as FolderView, ids: ["m1", "m3"] }],
  };
}

/** A fake workspace that pages transcripts two lines at a time. */
function fakeClient(f: Fixture): ExportSource & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    listMeetings: async () => f.meetings,
    transcript: async ({ meetingId, fromSeq }) => {
      calls.push(`transcript:${meetingId}:${fromSeq}`);
      const all = f.segments[meetingId] ?? [];
      const page = all.filter((s) => s.seq >= fromSeq).slice(0, 2);
      const last = page[page.length - 1];
      const next = last && all.some((s) => s.seq > last.seq) ? last.seq + 1 : null;
      return { segments: page, next };
    },
    listActions: async ({ meetingId }) => f.actions[meetingId] ?? [],
    insights: async ({ meetingId }) => f.insights[meetingId] ?? null,
    listFolders: async () => f.folders.map((x) => x.folder),
    folderMeetings: async ({ folderId }) =>
      f.folders.find((x) => x.folder.id === folderId)!.ids.map((id) => ({ meeting: f.meetings.find((m) => m.id === id)! }) as FolderMeeting),
  };
}

/** A sink that keeps each archive's bytes. */
function memorySink() {
  const archives: { name: string; bytes: Uint8Array }[] = [];
  let aborted = 0;
  const sink: ArchiveSink = {
    open: async (name) => {
      const chunks: Uint8Array[] = [];
      return new WritableStream<Uint8Array>({
        write: (c) => void chunks.push(c),
        close: () => {
          const size = chunks.reduce((n, c) => n + c.byteLength, 0);
          const bytes = new Uint8Array(size);
          let at = 0;
          for (const c of chunks) {
            bytes.set(c, at);
            at += c.byteLength;
          }
          archives.push({ name, bytes });
        },
        abort: () => void (aborted += 1),
      });
    },
  };
  return { sink, archives, aborted: () => aborted };
}

function options(f: Fixture, over: Partial<ExportOptions> = {}): ExportOptions {
  return {
    client: fakeClient(f),
    audio: async (m) => new Blob([new TextEncoder().encode(`audio${m.id.slice(1)}`)], { type: m.audio!.mime }),
    workspaceName: "Acme Team",
    recorderName: (r) => (r === "acct-john" ? "John" : "Someone"),
    now: NOW,
    ...over,
  };
}

/** The data a viewer page carries. */
function pageData(html: string): Record<string, unknown> {
  const m = /<script type="application\/json" id="sylence-data">([^<]*)<\/script>/.exec(html);
  expect(m).not.toBeNull();
  return JSON.parse(m![1]!) as Record<string, unknown>;
}

describe("export workspace archive", () => {
  it("lays out pages, transcripts, recordings, assets and a manifest", async () => {
    const f = fixture();
    const { sink, archives } = memorySink();
    const result = await exportWorkspace(options(f), sink);
    expect(result).toMatchObject({ meetings: 3, parts: ["sylence-acme-team-2026-12-11.zip"], missingAudio: [] });
    expect(archives).toHaveLength(1);
    expect(result.bytes).toBe(archives[0]!.bytes.byteLength);

    const files = unzipSync(archives[0]!.bytes);
    expect(Object.keys(files).sort()).toEqual(
      [
        "assets/viewer.css",
        "assets/viewer.js",
        "audio/weekly-sync.webm",
        "audio/weekly-sync-2.mp3",
        "index.html",
        "manifest.json",
        "meetings/design-review-script-more.html",
        "meetings/weekly-sync.html",
        "meetings/weekly-sync-2.html",
        "transcripts/design-review-script-more.md",
        "transcripts/weekly-sync.md",
        "transcripts/weekly-sync-2.md",
      ].sort(),
    );
    expect(strFromU8(files["assets/viewer.css"]!)).toContain(".transcript-tools");
    expect(strFromU8(files["assets/viewer.js"]!)).toContain("sylence-data");
    expect(strFromU8(files["audio/weekly-sync.webm"]!)).toBe("audio1");
    expect(strFromU8(files["audio/weekly-sync-2.mp3"]!)).toBe("audio2");

    // The Markdown is the meeting page's Download, every page of the transcript included.
    const m1 = f.meetings[0]!;
    const aliases = new Map([["others", "Eve"]]);
    const expected = toMarkdown(m1, f.segments.m1!, f.actions.m1!, "John", undefined, (s) => keyName(speakerKey(s.speaker, s.name), "John", aliases));
    expect(strFromU8(files["transcripts/weekly-sync.md"]!)).toBe(expected);
    expect(expected).toContain("Bye");

    // A page: strict CSP, data inlined as JSON that never closes the script, relative assets.
    const html = strFromU8(files["meetings/design-review-script-more.html"]!);
    expect(html).toContain(`http-equiv="Content-Security-Policy" content="default-src 'self' file:; connect-src 'none'; form-action 'none'`);
    expect(html).toContain('<script src="../assets/viewer.js"></script>');
    expect(html).toContain("<title>Design review: &#60;/script&#62; &#38; more · Sylence</title>");
    expect(html).not.toMatch(/<form/);
    const design = pageData(html);
    expect(design.meeting).toMatchObject({ title: "Design review: </script> & more" });
    expect(design.collections).toEqual(["Hiring"]);

    const sync = pageData(strFromU8(files["meetings/weekly-sync.html"]!));
    expect(sync.audio).toEqual({ src: "../audio/weekly-sync.webm", mime: "audio/webm;codecs=opus" });
    expect(sync.segments).toHaveLength(5);
    expect((sync.segments as { speaker: string }[]).map((s) => s.speaker)).toEqual(["John", "Eve", "Alex", "John", "Eve"]);
    expect(sync.actions).toEqual([
      { text: "Send the notes", assignee: "Sam", done: false },
      { text: "Book the room", assignee: "Sam", done: true },
    ]);
    expect(sync.people).toEqual([{ name: "Eve", tone: "Warm", profile: "Asks good questions.", keyPoints: ["Wants a date"], emotions: [{ label: "calm", share: 0.6 }] }]);

    const index = pageData(strFromU8(files["index.html"]!)) as { workspace: string; meetings: { slug: string; hasAudio: boolean; collections: string[] }[]; collections: unknown };
    expect(index.workspace).toBe("Acme Team");
    expect(index.meetings.map((m) => [m.slug, m.hasAudio])).toEqual([
      ["weekly-sync", true],
      ["weekly-sync-2", true],
      ["design-review-script-more", false],
    ]);
    expect(index.collections).toEqual([{ name: "Hiring", kind: "interviews", slugs: ["weekly-sync", "design-review-script-more"] }]);

    // Every other file's SHA-256 is in the manifest.
    const manifest = JSON.parse(strFromU8(files["manifest.json"]!)) as { files: Record<string, string>; algorithm: string };
    expect(manifest.algorithm).toBe("SHA-256");
    expect(Object.keys(manifest.files).sort()).toEqual(Object.keys(files).filter((n) => n !== "manifest.json").sort());
    for (const [name, hash] of Object.entries(manifest.files)) {
      expect(hash).toBe(createHash("sha256").update(files[name]!).digest("hex"));
    }
  });

  it("reads every page of a transcript", async () => {
    const f = fixture();
    const opts = options(f);
    await exportWorkspace(opts, memorySink().sink);
    const calls = (opts.client as ReturnType<typeof fakeClient>).calls.filter((c) => c.startsWith("transcript:m1"));
    expect(calls).toEqual(["transcript:m1:0", "transcript:m1:2", "transcript:m1:4"]);
  });

  it("goes on without a recording that cannot be read, and says which", async () => {
    const f = fixture();
    const { sink, archives } = memorySink();
    const audio = vi.fn(async (m: MeetingView) => {
      if (m.id === "m2") throw new Error("the recording came back incomplete");
      return new Blob(["audio1"]);
    });
    const result = await exportWorkspace(options(f, { audio }), sink);
    expect(result.missingAudio).toEqual(["Weekly sync"]);
    // The meeting without audio is never asked for its recording.
    expect(audio.mock.calls.map(([m]) => m.id)).toEqual(["m1", "m2"]);
    const files = unzipSync(archives[0]!.bytes);
    expect(Object.keys(files).filter((n) => n.startsWith("audio/"))).toEqual(["audio/weekly-sync.webm"]);
    const page2 = pageData(strFromU8(files["meetings/weekly-sync-2.html"]!));
    expect(page2.audio).toBeNull();
    expect(page2.audioNote).toMatch(/could not be read/);
    expect(pageData(strFromU8(files["meetings/design-review-script-more.html"]!)).audioNote).toBe("This meeting has no recording.");
  });

  it("stops when cancelled, without reading the rest", async () => {
    const f = fixture();
    const { sink, archives, aborted } = memorySink();
    const ctl = new AbortController();
    const audio = vi.fn(async () => new Blob(["x"]));
    const seen: ExportProgress[] = [];
    const run = exportWorkspace(
      options(f, {
        audio,
        signal: ctl.signal,
        onProgress: (p) => {
          seen.push(p);
          if (p.done === 1) ctl.abort();
        },
      }),
      sink,
    );
    const err = await run.then(
      () => null,
      (e: unknown) => e,
    );
    expect(isCancel(err)).toBe(true);
    expect(archives).toHaveLength(0);
    expect(aborted()).toBe(1);
    expect(audio).toHaveBeenCalledTimes(1);
    expect(seen.at(-1)?.done).toBe(1);
  });

  it("reports meetings done out of the total", async () => {
    const seen: ExportProgress[] = [];
    await exportWorkspace(options(fixture(), { onProgress: (p) => seen.push(p) }), memorySink().sink);
    expect(seen[0]).toMatchObject({ done: 0, total: 3 });
    expect(seen.at(-1)).toMatchObject({ done: 3, total: 3, current: null });
    expect(seen.at(-1)!.bytes).toBeGreaterThan(0);
  });
});

describe("file names", () => {
  it("gives a title used twice a number, and keeps long titles unique", () => {
    const long = "a".repeat(80);
    const slugs = uniqueSlugs([
      { id: "1", title: "Weekly sync" },
      { id: "2", title: "Weekly  Sync!" },
      { id: "3", title: "weekly-sync" },
      { id: "4", title: "" },
      { id: "5", title: "***" },
      { id: "6", title: long },
      { id: "7", title: long },
    ]);
    expect([...slugs.values()]).toEqual(["weekly-sync", "weekly-sync-2", "weekly-sync-3", "meeting", "meeting-2", "a".repeat(60), `${"a".repeat(60)}-2`]);
  });

  it("names the archive after the workspace and the day, and numbers parts", () => {
    expect(archiveName("Acme Team", NOW)).toBe("sylence-acme-team-2026-12-11.zip");
    expect(archiveName("", NOW)).toBe("sylence-workspace-2026-12-11.zip");
    expect(archiveName("Acme", NOW, 2, 3)).toBe("sylence-acme-2026-12-11-part-2-of-3.zip");
  });

  it("keeps </script> out of inlined data", () => {
    expect(scriptJson({ t: "</script><!-- & x" })).toBe('{"t":"\\u003c/script\\u003e\\u003c!-- \\u0026 x"}');
    expect(JSON.parse(scriptJson({ t: "</script>" }))).toEqual({ t: "</script>" });
  });
});

describe("downloads split under 2 GB", () => {
  it("plans parts by recording size", () => {
    const mb = 1024 * 1024;
    const m = (size: number) => ({ segments: 0, audio: { blob: "", mime: "", size, durationMs: 0 } });
    expect(planParts([m(40 * mb), m(40 * mb), m(40 * mb)], 100 * mb).map((p) => p.length)).toEqual([2, 1]);
    expect(planParts([m(10), m(10)], 100 * mb).map((p) => p.length)).toEqual([2]);
    expect(planParts([], 100 * mb)).toEqual([[]]);
  });

  it("downloads each part as it is finished", async () => {
    const f = fixture();
    const saved: { name: string; size: number }[] = [];
    // Each recording is over half the limit: one per part, the meeting without one rides along.
    f.meetings = f.meetings.map((m) => (m.audio ? { ...m, audio: { ...m.audio, size: 1_200_000_000 } } : m));
    const result = await exportWorkspace(options(f), downloadSink((blob, name) => saved.push({ name, size: blob.size })), true);
    expect(saved.map((s) => s.name)).toEqual([
      "sylence-acme-team-2026-12-11-part-1-of-2.zip",
      "sylence-acme-team-2026-12-11-part-2-of-2.zip",
    ]);
    expect(result.parts).toHaveLength(2);
    expect(saved.reduce((n, s) => n + s.size, 0)).toBe(result.bytes);
  });
});

describe("the premium gate", () => {
  it("is a paid Cloud plan", async () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    const client = mockBilling(storage);
    expect(await isPremium(client)).toBe(false);
    await client.checkout((await client.packs())[0]!);
    expect(await isPremium(client)).toBe(true);
  });

  it("is open to everyone with billing off", async () => {
    expect(await isPremium(null)).toBe(true);
  });

  it("is off with billing on and a balance that can't be read", async () => {
    const broken = { balance: () => Promise.reject(new Error("down")) } as unknown as BillingClient;
    expect(await isPremium(broken)).toBe(false);
  });
});
