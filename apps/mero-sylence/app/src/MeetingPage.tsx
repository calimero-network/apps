import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { CheckSquare, Clock, Download, FileText, MessageCircle, Trash } from "@calimero-network/mero-icons";
import type { CSSProperties, ReactNode } from "react";
import type { MeetingView, SegmentView } from "./sylenceApi";
import { deleteMeetingFully } from "./sylenceApi";
import { ActionItems } from "./ActionItems";
import { LiveBadge } from "./MeetingsList";
import { PlatformMark } from "./PlatformMark";
import { PersonName, useSpaceNames } from "./names";
import { displayName } from "./lib/people";
import {
  formatClock,
  formatDuration,
  formatWhen,
  highlighter,
  markdownFileName,
  matchesAll,
  recordingFileName,
  platformName,
  queryWords,
  keyName,
  speakerKey,
  toMarkdown,
} from "./lib/transcript";
import { useTranscript } from "./useTranscript";
import { audioPending } from "./lib/recordingState";
import { AUTO_SUMMARY_MIN_LINES, useAutoSummary } from "./lib/autoSummary";
import { billing, canAffordRun, meetingShape } from "./lib/billing";
import type { Highlighter } from "./lib/transcript";
import { useRead, type Workspace } from "./useWorkspace";
import { LoadError } from "./LoadError";
import { Icon } from "./ui";
import { talkStats } from "./lib/stats";
import { speakerColor, speakerLanes } from "./lib/playback";
import { AssigneePicker, useMemberNames } from "./Assignee";
import { TellVoices } from "./TellVoices";
import { useVoicesJob } from "./lib/voicesJobs";
import { inPopover, Popover } from "./Popover";
import { usePresence } from "./usePresence";
import { SpeakerFilter } from "./SpeakerFilter";
import { narrows, type FilterSpeaker } from "./lib/speakerFilter";
import { assignables, type Assignable } from "./lib/assignee";
import { Player } from "./Player";
import { usePlayer, usePlayingIndex } from "./usePlayer";
import { SpeakersCard } from "./SpeakersCard";
import { forgetRecording, recordingBlob, useRecording } from "./useRecording";
import { PeopleCard } from "./PeopleCard";
import { useAnalyze } from "./useAnalyze";
import { MeetingSkeleton, TranscriptSkeleton } from "./Skeletons";
import { MeetingInfo } from "./MeetingInfo";
import { RegenerateActions } from "./RegenerateActions";
import { RegenerateSummary } from "./RegenerateSummary";
import { ConversationCharts } from "./ConversationCharts";
import { ShareDialog } from "./ShareDialog";
import { DevLogsDialog } from "./DevLogsDialog";
import { checkCall } from "./lib/callCheck";
import { record } from "./lib/devlog";
import { useApprovesOnPage } from "./useShareConsent";
import { faceInitials, isOutdatedWorkspace, selectLine, type SourceLine } from "./lib/share";
import "./meeting.css";
import "./share.css";
import type { Insights } from "./generated/client";
import { AddToFolder } from "./Folders";

/** One meeting: its header, summary, transcript (live while recording) and action items. */
export function MeetingPage({
  workspace,
  meetingId,
  me,
  isOwner,
  onBack,
  focusSeq,
}: {
  workspace: Workspace;
  meetingId: string;
  me: string;
  /** The signed-in account owns the workspace: it may delete any meeting. */
  isOwner: boolean;
  onBack: () => void;
  /** A line to scroll to and mark (a search hit, `#/m/<id>/<seq>`). */
  focusSeq?: number;
}) {
  const meeting = useRead(workspace.client, workspace.version, (c) => c.getMeeting({ meetingId }), [meetingId]);
  const actions = useRead(workspace.client, workspace.version, (c) => c.listActions({ meetingId }), [meetingId]);
  // Insights change rarely: read them once, then on their own event only.
  const [insightsVersion, setInsightsVersion] = useState(0);
  const { subscribe } = workspace;
  useEffect(
    () =>
      subscribe((event) => {
        if (event.kind === "InsightsChanged" && event.data.meetingId === meetingId) setInsightsVersion((v) => v + 1);
      }),
    [subscribe, meetingId],
  );
  const insights = useRead(workspace.client, insightsVersion, (c) => c.insights({ meetingId }), [meetingId]);
  const transcript = useTranscript(workspace, meetingId);
  const { nameOf } = useSpaceNames();
  const shareWorkspace = useMemo(
    () => ({ act: workspace.act, client: workspace.client, appId: workspace.blobs.appId }),
    [workspace.act, workspace.client, workspace.blobs.appId],
  );

  if (meeting.error && !meeting.data) {
    return (
      <section className="card">
        <BackButton onBack={onBack} />
        <LoadError error={meeting.error} onRetry={meeting.retry} />
      </section>
    );
  }
  if (!meeting.data) return <MeetingSkeleton />;

  const m = meeting.data;
  // The recorder's lines carry their name; "You" only while you haven't set one.
  const recorderName = m.recorder === me ? (nameOf(m.recorder) ?? "You") : displayName(m.recorder, null, nameOf(m.recorder));
  return (
    <MeetingBody
      workspace={workspace}
      meeting={m}
      recordingBlobs={workspace.blobs}
      shareWorkspace={shareWorkspace}
      folderWorkspace={workspace}
      segments={transcript.segments}
      more={transcript.next !== null}
      loadingMore={transcript.loading}
      transcriptError={transcript.error}
      onLoadMore={transcript.loadMore}
      onSegmentChanged={transcript.replace}
      actions={actions.data}
      insights={insights.data}
      me={me}
      isOwner={isOwner}
      recorderName={recorderName}
      onBack={onBack}
      focusSeq={focusSeq}
    />
  );
}

/** Hands `blob` to the browser as a download named `name`. */
export function saveFile(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  // Long enough for the browser to start reading it.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Whichever insights were saved last: a run here, or the latest read. */
function newer(a: Insights | null, b: Insights | null): Insights | null {
  if (!a || !b) return a ?? b;
  return Number(a.updatedAt) >= Number(b.updatedAt) ? a : b;
}

/** The meeting once read. Presentational apart from the calls it makes through `workspace.act`. */
export function MeetingBody({
  workspace,
  recordingBlobs,
  shareWorkspace,
  folderWorkspace,
  meeting: m,
  segments,
  more,
  loadingMore,
  transcriptError,
  onLoadMore,
  onSegmentChanged,
  actions,
  insights = null,
  me,
  isOwner,
  recorderName,
  onBack,
  focusSeq,
}: {
  /** What the page writes with, and its events (Analyze with Cloud AI waits on them). */
  workspace: Pick<Workspace, "act"> & Partial<Pick<Workspace, "subscribe">>;
  /** Where the recording is read from; without it there is no player. */
  recordingBlobs?: Workspace["blobs"];
  /** Where shares of selected lines are made and listed; without it there is no Select. */
  shareWorkspace?: Pick<Workspace, "act" | "client"> & { appId: string };
  /** Where the workspace's collections are read and changed; without it there is no "Collections" menu. */
  folderWorkspace?: Pick<Workspace, "act" | "client" | "version">;
  meeting: MeetingView;
  segments: SegmentView[];
  more: boolean;
  loadingMore: boolean;
  transcriptError: string | null;
  onLoadMore: () => unknown;
  onSegmentChanged: (s: SegmentView) => void;
  actions: import("./sylenceApi").ActionView[] | null;
  /** What was worked out about each person, if anyone ran Analyze. */
  insights?: Insights | null;
  me: string;
  isOwner: boolean;
  recorderName: string;
  onBack: () => void;
  focusSeq?: number;
}) {
  const recorder = m.recorder === me;
  const canEdit = recorder || isOwner;
  const [find, setFind] = useState("");
  // Typing stays quick on a long transcript: the list follows a beat behind.
  const deferredFind = useDeferredValue(find);
  const findWords = useMemo(() => queryWords(deferredFind), [deferredFind]);
  const mark = useMemo(() => highlighter(findWords), [findWords]);
  /** The speaker keys the transcript is narrowed to; empty is everyone. */
  const [who, setWho] = useState<ReadonlySet<string>>(() => new Set());
  // Names given to speakers ("Speaker 1" → "Eve"), by stable key; a re-read with the same names keeps the memo.
  const aliasesJson = JSON.stringify(m.speakerNames ?? []);
  const aliases = useMemo(
    () => new Map((JSON.parse(aliasesJson) as { label: string; name: string }[]).map((a) => [a.label, a.name])),
    [aliasesJson],
  );
  const nameOf = useCallback((key: string) => keyName(key, recorderName, aliases), [recorderName, aliases]);
  const labelOf = useCallback((s: SegmentView) => speakerKey(s.speaker, s.name), []);
  const stats = useMemo(() => talkStats(segments, labelOf), [segments, labelOf]);
  /** Speakers in the order they first spoke, with their line counts, for the filter. */
  const speakers = useMemo(
    () => [...stats.speakers].sort((a, b) => a.firstMs - b.firstMs).map((s) => ({ label: s.label, lines: s.lines })),
    [stats],
  );
  /** A speaker's place in the palette: by talk time, "Others" and strays last. */
  const colorIndexOf = useMemo(() => {
    const index = new Map(stats.speakers.map((s, i) => [s.label, i]));
    return (label: string) => index.get(label) ?? 7;
  }, [stats]);
  const colorOf = useCallback((label: string) => speakerColor(colorIndexOf(label)), [colorIndexOf]);
  /** The call's speakers as action items name them, in their transcript colour. */
  const actionSpeakers = useMemo(
    // An unnamed "Others" is no one to give work to.
    () => speakers.filter((s) => s.label !== "others").map((s) => ({ name: nameOf(s.label), color: colorOf(s.label) })),
    [speakers, nameOf, colorOf],
  );
  /**
   * Who the transcript can be narrowed to: everyone in the lines loaded, and,
   * while some are still to load, everyone the meeting says spoke.
   */
  const filterSpeakers = useMemo<FilterSpeaker[]>(() => {
    const list = speakers.map((s) => ({ label: s.label, name: nameOf(s.label), color: colorOf(s.label), lines: s.lines }));
    if (more) {
      const seen = new Set(list.map((s) => s.label));
      for (const sp of m.speakers ?? []) {
        const label = speakerKey(sp.speaker, sp.name);
        if (seen.has(label)) continue;
        seen.add(label);
        list.push({ label, name: nameOf(label), color: colorOf(label), lines: 0 });
      }
    }
    return list;
  }, [speakers, more, m.speakers, nameOf, colorOf]);
  const narrowed = narrows(who, filterSpeakers);
  const memberNames = useMemberNames();
  const actionPeople = useMemo(() => assignables(actionSpeakers, memberNames), [actionSpeakers, memberNames]);
  const shownSegments = useMemo(
    () =>
      segments.filter(
        (s) => (!findWords.length || matchesAll(s.text, findWords)) && (!narrowed || who.has(labelOf(s))),
      ),
    [segments, findWords, narrowed, who, labelOf],
  );

  // ── select lines to share ──
  const [selecting, setSelecting] = useState(false);
  const [selection, setSelection] = useState<{ selected: Set<number>; anchor: number | null }>(() => ({ selected: new Set(), anchor: null }));
  const [sharing, setSharing] = useState(false);
  const selectButton = useRef<HTMLButtonElement | null>(null);
  const selectAllButton = useRef<HTMLButtonElement | null>(null);
  const shownOrder = useMemo(() => shownSegments.map((s) => s.seq), [shownSegments]);
  const shownOrderRef = useRef(shownOrder);
  useEffect(() => {
    shownOrderRef.current = shownOrder;
  }, [shownOrder]);
  const toggleLine = useCallback((seq: number, shift: boolean) => {
    setSelection((st) => selectLine(st, shownOrderRef.current, seq, shift));
  }, []);
  const startSelecting = () => {
    setSelecting(true);
    setSelection({ selected: new Set(), anchor: null });
  };
  useEffect(() => {
    if (selecting) selectAllButton.current?.focus({ preventScroll: true });
  }, [selecting]);
  const stopSelecting = () => {
    setSelecting(false);
    setSharing(false);
    setSelection({ selected: new Set(), anchor: null });
    // Back to the button that started it, once it is rendered again.
    setTimeout(() => selectButton.current?.focus({ preventScroll: true }), 0);
  };
  const allShownSelected = shownOrder.length > 0 && shownOrder.every((s) => selection.selected.has(s));
  const selectAllShown = () =>
    setSelection((st) => {
      const selected = new Set(st.selected);
      for (const s of shownOrder) {
        if (allShownSelected) selected.delete(s);
        else selected.add(s);
      }
      return { selected, anchor: null };
    });
  const selectedCount = selection.selected.size;
  /** The chosen lines, taken as Share is pressed: a live transcript growing meanwhile leaves the share be. */
  const [shared, setShared] = useState<SourceLine[]>([]);
  const shareSeqs = (seqs: ReadonlySet<number>) => {
    setShared(segments.filter((s) => seqs.has(s.seq)).map((s) => ({ seq: s.seq, startMs: s.startMs, text: s.text, label: labelOf(s) })));
    setSharing(true);
  };
  const share = () => shareSeqs(selection.selected);

  const [textPick, setTextPick] = useState<{ seqs: number[]; top: number; left: number } | null>(null);
  // Whether this workspace can share yet: read once someone starts picking lines.
  const [shareState, setShareState] = useState<"on" | "off" | "old" | null>(null);
  const wantsToShare = selecting || textPick !== null;
  const approvesOnPage = useApprovesOnPage();
  useEffect(() => {
    if (!wantsToShare || shareState !== null || !shareWorkspace) return;
    let live = true;
    const ask = shareWorkspace.client ? shareWorkspace.client.shareLinkStatus() : shareWorkspace.act((c) => c.shareLinkStatus());
    ask.then(
      (st) => live && setShareState(st.enabled ? "on" : "off"),
      (e: unknown) => live && setShareState(isOutdatedWorkspace(e) ? "old" : null),
    );
    return () => {
      live = false;
    };
  }, [wantsToShare, shareState, shareWorkspace]);

  // ── highlight text in the transcript, then Share ──
  const transcriptCard = useRef<HTMLElement | null>(null);
  const transcriptList = useRef<HTMLOListElement | null>(null);
  useEffect(() => {
    if (!shareWorkspace || selecting) {
      setTextPick(null);
      return;
    }
    const read = () => {
      const sel = window.getSelection();
      const list = transcriptList.current;
      const card = transcriptCard.current;
      if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !list || !card) return setTextPick(null);
      const range = sel.getRangeAt(0);
      if (!list.contains(range.commonAncestorContainer) && !range.intersectsNode(list)) return setTextPick(null);
      // Typing in a line being edited is not picking lines.
      if ((range.commonAncestorContainer as Element).closest?.("textarea, input")) return setTextPick(null);
      const seqs: number[] = [];
      for (const li of Array.from(list.children)) {
        const m = /^line-(\d+)$/.exec(li.id);
        if (m && range.intersectsNode(li)) seqs.push(Number(m[1]));
      }
      if (!seqs.length) return setTextPick(null);
      const box = range.getBoundingClientRect();
      const host = card.getBoundingClientRect();
      setTextPick({ seqs, top: box.bottom - host.top + 8, left: Math.max(8, Math.min(box.left - host.left, host.width - 180)) });
    };
    let t: ReturnType<typeof setTimeout> | undefined;
    const soon = () => {
      clearTimeout(t);
      t = setTimeout(read, 120);
    };
    document.addEventListener("selectionchange", soon);
    return () => {
      clearTimeout(t);
      document.removeEventListener("selectionchange", soon);
    };
  }, [shareWorkspace, selecting]);
  const shareTextPick = () => {
    if (!textPick) return;
    shareSeqs(new Set(textPick.seqs));
    window.getSelection()?.removeAllRanges();
    setTextPick(null);
  };

  const voicesJob = useVoicesJob(m.id);
  const analyze = useAnalyze({ workspace, meetingId: m.id, segments, labelOf, stats, subscribe: workspace.subscribe });
  const analyzing = analyze.phase !== "idle" && analyze.phase !== "done" && analyze.phase !== "error";
  // Cloud AI credits on: the summary is written by itself only while the balance covers it.
  const canAfford = useMemo(() => {
    const client = billing();
    return client ? () => canAffordRun(client, meetingShape(segments, labelOf)) : undefined;
  }, [segments, labelOf]);
  // No summary yet and Cloud AI the summary's choice: write it without being asked (nothing to download).
  useAutoSummary({
    meetingId: m.id,
    live: m.live,
    summary: m.summary,
    canEdit,
    lines: segments.length,
    complete: !more,
    busy: analyzing,
    run: analyze.run,
    canAfford,
  });

  // ── playback ──
  const noBlobs = useMemo(() => ({ appId: "", upload: () => Promise.reject(new Error("no workspace")), download: () => Promise.reject(new Error("no workspace")) }), []);
  const recording = useRecording(recordingBlobs ?? noBlobs, m.id, recordingBlobs ? m.audio : null);
  const hasAudio = !!m.audio && !!recordingBlobs;
  const [devLogs, setDevLogs] = useState(false);
  const recordingView = hasAudio ? recording : null;
  // Saved correctly? Checked once the call has ended and its lines are here; a failure says so.
  const saveCheck = useMemo(
    () => (m.live || segments.length < m.segments || recordingView?.loading ? null : checkCall(m, segments.length, recordingView)),
    [m, segments.length, recordingView],
  );
  const saveFailed = saveCheck?.filter((c) => c.status === "fail") ?? [];
  const checkedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!saveCheck || checkedFor.current === m.id) return;
    checkedFor.current = m.id;
    const failed = saveCheck.filter((c) => c.status !== "ok").map((c) => c.id);
    record({ kind: "check", name: "saved correctly", meeting: m.id, ok: !saveCheck.some((c) => c.status === "fail"), ...(failed.length ? { code: failed.join(",") } : {}) });
  }, [saveCheck, m.id]);
  const player = usePlayer();
  // A format this browser's player refuses (an older WebM recording on Safari): play a WAV copy instead.
  const { playAsWav } = recording;
  useEffect(() => {
    if (player.unsupported && !recording.converted) playAsWav();
  }, [player.unsupported, recording.converted, playAsWav]);
  const [follow, setFollow] = useState(true);
  const byStart = useMemo(() => [...segments].sort((a, b) => a.startMs - b.startMs || a.seq - b.seq), [segments]);
  const playingIndex = usePlayingIndex(player, byStart, hasAudio && player.engaged);
  const playingSeq = playingIndex >= 0 ? (byStart[playingIndex]?.seq ?? null) : null;
  const lanes = useMemo(
    () => (hasAudio ? speakerLanes(segments, labelOf, stats.speakers.map((s) => s.label), m.audio?.durationMs || m.durationMs) : []),
    [hasAudio, segments, labelOf, stats, m.audio?.durationMs, m.durationMs],
  );
  const playingRef = useRef<HTMLLIElement | null>(null);
  useEffect(() => {
    if (follow && player.playing && playingSeq !== null) playingRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [follow, player.playing, playingSeq]);
  const { seek } = player;
  const seekTo = useCallback((ms: number) => seek(ms, true), [seek]);
  const lastSeq = segments.length ? segments[segments.length - 1]!.seq : -1;
  // An ended meeting is read whole: talk time, the timeline, playback and Analyze cover every line.
  // While live, finding reads the whole transcript and a linked line reads up to it.
  // A failed read waits for "Load more" instead of being retried in a loop.
  const wantsMore =
    more &&
    !loadingMore &&
    !transcriptError &&
    (!m.live || findWords.length > 0 || (focusSeq !== undefined && focusSeq > lastSeq));
  useEffect(() => {
    if (wantsMore) onLoadMore();
  }, [wantsMore, onLoadMore]);
  const focusedRef = useRef<HTMLLIElement | null>(null);
  const focusLoaded = focusSeq !== undefined && segments.some((s) => s.seq === focusSeq);
  useEffect(() => {
    if (focusLoaded) focusedRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focusLoaded]);
  // A linked line (a search hit) is where playback starts.
  const focusStart = focusLoaded ? segments.find((s) => s.seq === focusSeq)?.startMs : undefined;
  useEffect(() => {
    if (recording.url && focusStart !== undefined) seek(focusStart);
  }, [recording.url, focusStart, seek]);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [savingAudio, setSavingAudio] = useState(false);
  const segmentStart = useCallback((seq: number) => segments.find((s) => s.seq === seq)?.startMs, [segments]);

  // Built when asked for, not on every render.
  const markdown = () => toMarkdown(m, segments, actions ?? [], recorderName, undefined, (s) => nameOf(labelOf(s)));

  /** Runs a write; false (and the error shown) when it failed. */
  const run = useCallback(async (fn: () => Promise<unknown>): Promise<boolean> => {
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  }, []);
  const { act } = workspace;
  const meetingId = m.id;
  const saveLine = useCallback(
    (seq: number, text: string) =>
      run(async () => {
        const updated = await act((c) => c.editSegment({ meetingId, seq, text }));
        onSegmentChanged(updated);
      }),
    [run, act, meetingId, onSegmentChanged],
  );
  const makeAction = useCallback(
    (s: SegmentView, assignee: string) =>
      run(() => act((c) => c.addAction({ meetingId, text: s.text.slice(0, 500), assignee: assignee.trim(), sourceSeq: s.seq }))),
    [run, act, meetingId],
  );
  const canSeek = hasAudio && !!recording.url;
  // The playing line and the linked line may be the same row: one ref callback sets both.
  const rowRef = useCallback(
    (seq: number) => (el: HTMLLIElement | null) => {
      if (seq === focusSeq) focusedRef.current = el;
      if (seq === playingSeq) playingRef.current = el;
    },
    [focusSeq, playingSeq],
  );

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(markdown());
      setCopied(true);
      setTimeout(() => setCopied(false), 1_600);
    } catch {
      setError("Your browser did not let the page copy. Use Download instead.");
    }
  };

  const download = () => saveFile(new Blob([markdown()], { type: "text/markdown" }), markdownFileName(m.title));

  /** Saves the recording itself, read the way the player reads it. */
  const downloadRecording = async () => {
    if (!m.audio || !recordingBlobs) return;
    setSavingAudio(true);
    setError(null);
    try {
      const blob = await recordingBlob(recordingBlobs, m.id, m.audio);
      saveFile(blob, recordingFileName(m.title, m.audio.mime));
    } catch (e) {
      setError(`The recording did not download: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSavingAudio(false);
    }
  };

  return (
    <div className="meeting-page">
      <header className="meeting-head card">
        <div className="meeting-head-top">
          <BackButton onBack={onBack} />
          <div className="meeting-tools">
            <MeetingInfo meeting={m} />
            {folderWorkspace && <AddToFolder workspace={folderWorkspace} meetingId={m.id} />}
            <ExportMenu
              copied={copied}
              busy={savingAudio}
              hasAudio={hasAudio}
              onCopy={() => void copy()}
              onDownloadMarkdown={download}
              onDownloadRecording={() => void downloadRecording()}
              onDevLogs={() => setDevLogs(true)}
            />
            {(recorder || isOwner) && (
              <DeleteMeeting
                workspace={workspace}
                meetingId={m.id}
                onDeleted={() => {
                  // The recording kept in this browser goes with the meeting.
                  if (m.audio && recordingBlobs) void forgetRecording(recordingBlobs.appId, m.audio.blob);
                  onBack();
                }}
              />
            )}
          </div>
        </div>
        <div className="meeting-head-main">
          <span className="meeting-mark">
            <PlatformMark platform={m.platform} size={48} />
          </span>
          <div className="meeting-head-text">
            <Title meeting={m} editable={recorder} onRename={(title) => run(() => workspace.act((c) => c.renameMeeting({ meetingId: m.id, title })))} />
            <p className="meeting-meta">
              {m.live && <LiveBadge />}
              <span>{formatWhen(m.startedAt)}</span>
              <span className="dot" aria-hidden="true" />
              <span>{platformName(m.platform)}</span>
              <span className="dot" aria-hidden="true" />
              <span>
                {m.platform === "upload" ? "Uploaded by" : "Recorded by"} <PersonName account={m.recorder} />
              </span>
            </p>
          </div>
          {speakers.length > 0 && (
            <SpeakerFaces speakers={speakers.map((sp) => ({ label: sp.label, name: nameOf(sp.label), color: colorOf(sp.label) }))} />
          )}
        </div>
        <ul className="meeting-chips" aria-label="At a glance">
          <li className="chip-tone blue">
            <Clock size={14} aria-hidden="true" /> {m.durationMs ? formatDuration(m.durationMs) : "—"}
          </li>
          <li className="chip-tone amber">
            <FileText size={14} aria-hidden="true" /> {m.words.toLocaleString()} words
          </li>
          {speakers.length > 0 && (
            <li className="chip-tone violet" data-testid="speaker-count">
              <Icon name="users" size={14} /> {speakers.length} {speakers.length === 1 ? "speaker" : "speakers"}
            </li>
          )}
          <li className={`chip-tone coral${m.openActions ? " has-open" : ""}`}>
            <CheckSquare size={14} aria-hidden="true" /> {m.openActions} open
          </li>
          {m.notified && (
            <li className="chip-tone green" data-testid="call-notified" title="Sylence posted a note in the call's chat when recording started">
              <MessageCircle size={14} aria-hidden="true" /> Call told it's recorded
            </li>
          )}
        </ul>
      </header>

      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}

      {!hasAudio && recordingBlobs && audioPending(m) && (
        <div className="audio-pending" role="status" data-testid="audio-pending">
          <span className="audio-pending-spin" aria-hidden="true" />
          <div>
            <p className="audio-pending-title">Saving the recording…</p>
            <p className="audio-pending-text">
              The recorder's laptop is uploading the call's audio. It appears here by itself when it's done; a long call takes a minute or two.
            </p>
          </div>
        </div>
      )}

      {saveFailed.length > 0 && (
        <p className="notice save-check" role="status" data-testid="save-check">
          <span>
            <b>Part of this call may not have saved:</b> {saveFailed.map((c) => c.problem).join("; ")}.
          </span>
          <button type="button" className="btn small" onClick={() => setDevLogs(true)}>
            Get developer logs
          </button>
        </p>
      )}
      <DevLogsDialog open={devLogs} meeting={m} loadedLines={segments.length} recording={recordingView} onClose={() => setDevLogs(false)} />

      {hasAudio && (
        <Player
          player={player}
          src={recording.url}
          loading={recording.loading}
          error={recording.error}
          fallbackDurationMs={m.audio?.durationMs || m.durationMs}
          lanes={lanes}
          nameOf={nameOf}
          follow={follow}
          onFollow={setFollow}
        />
      )}

      <div className="meeting-grid">
        <div className="meeting-summary-slot">
          <Summary
            summary={m.summary}
            editable={recorder}
            onSave={(summary) => run(() => workspace.act((c) => c.setSummary({ meetingId: m.id, summary })))}
            regenerate={
              canEdit && !m.live && !more && (m.summary.trim() ? segments.length > 0 : segments.length >= AUTO_SUMMARY_MIN_LINES) ? (
                <RegenerateSummary
                  workspace={workspace}
                  meetingId={m.id}
                  summary={m.summary}
                  segments={segments}
                  canSave={recorder}
                  busy={analyzing}
                  writing={analyzing && analyze.engine === "cloud"}
                  auto
                />
              ) : undefined
            }
          />
        </div>

        {!m.live && segments.length > 1 && (
          <div className="meeting-charts-slot">
            <ConversationCharts
              segments={segments}
              labelOf={labelOf}
              stats={stats}
              nameOf={nameOf}
              colorOf={colorOf}
              durationMs={m.audio?.durationMs || m.durationMs}
              insights={newer(analyze.saved, insights)}
              onSeek={canSeek ? seekTo : undefined}
            />
          </div>
        )}

        <aside className="side meeting-rail" aria-label="Action items and people">
          <ActionItems
            workspace={workspace}
            meetingId={m.id}
            actions={actions}
            me={me}
            recorder={m.recorder}
            isOwner={isOwner}
            segmentStart={segmentStart}
            speakers={actionSpeakers}
            segments={segments}
            regenerate={
              canEdit && !m.live && !more && actions && segments.length > 0 ? (
                <RegenerateActions
                  workspace={workspace}
                  meetingId={m.id}
                  actions={actions}
                  segments={segments}
                  writers={[m.recorder, me]}
                />
              ) : undefined
            }
          />
          {!m.live && segments.length > 0 && (
            <PeopleCard
              insights={newer(analyze.saved, insights)}
              stats={stats}
              actions={actions}
              displayName={nameOf}
              canAnalyze={canEdit && !more}
              analyze={analyze}
              onSeek={hasAudio && recording.url ? (ms) => seekTo(ms) : undefined}
            />
          )}
          <SpeakersCard
            stats={stats}
            nameOf={nameOf}
            canRename={canEdit}
            onRename={(label, name) => run(() => workspace.act((c) => c.setSpeakerName({ meetingId: m.id, label, name })))}
            onSeek={hasAudio && recording.url ? (ms) => seekTo(ms) : undefined}
          />
        </aside>

        <section className="card transcript-card" aria-labelledby="transcript-title" ref={transcriptCard}>
          <div className="card-head">
            <span className="section-icon teal" aria-hidden="true">
              <Icon name="list" size={14} />
            </span>
            <h2 id="transcript-title">Transcript</h2>
            <span className="dim" data-testid="line-count">
              {findWords.length || narrowed
                ? `${shownSegments.length.toLocaleString()} of ${m.segments.toLocaleString()} lines`
                : `${m.segments.toLocaleString()} lines`}
            </span>
            <div className="search find">
              <Icon name="search" size={14} />
              <input
                type="search"
                aria-label="Find in transcript"
                placeholder="Find in transcript"
                value={find}
                onChange={(e) => setFind(e.target.value)}
                onKeyDown={(e) => {
                  // Enter plays from the first line found.
                  if (e.key === "Enter" && hasAudio && findWords.length && shownSegments[0]) seekTo(shownSegments[0].startMs);
                }}
              />
            </div>
            {!selecting && segments.length > 0 && shareWorkspace && (
              <button
                ref={selectButton}
                type="button"
                className="btn small ghost"
                onClick={startSelecting}
                title="Pick lines to share with a public link. You can also highlight text in the transcript."
                data-testid="select-lines"
              >
                <CheckSquare size={14} aria-hidden="true" /> Select to share
              </button>
            )}
          </div>
          {selecting && (
            <div
              className="select-bar"
              role="toolbar"
              aria-label="Selected lines"
              onKeyDown={(e) => {
                if (e.key === "Escape") stopSelecting();
              }}
            >
              <span className="select-count" aria-live="polite" data-testid="selected-count">
                {selectedCount.toLocaleString()} selected
                <span className="select-hint"> · Shift-click to select a range</span>
              </span>
              <button ref={selectAllButton} type="button" className="btn small ghost" onClick={selectAllShown} disabled={!shownOrder.length}>
                {allShownSelected ? "Clear all in view" : "Select all in view"}
              </button>
              <button type="button" className="btn small ghost" onClick={stopSelecting}>
                Cancel
              </button>
              <button type="button" className="btn small primary" disabled={!selectedCount} onClick={share}>
                <Icon name="link" size={14} /> Share {selectedCount ? `${selectedCount.toLocaleString()} ` : ""}
                {selectedCount === 1 ? "line" : "lines"}
              </button>
            </div>
          )}
          {wantsToShare && shareState && shareState !== "on" && (
            <p className="share-setup" role="note" data-testid="share-setup">
              <span className="share-setup-icon" aria-hidden="true">
                <Icon name="info" size={16} />
              </span>
              <span>
                {shareState === "old" ? (
                  <>
                    <b>This workspace runs an older Sylence.</b> Update it once under People → Updates (or from the Share dialog) before lines
                    can be shared.
                  </>
                ) : isOwner ? (
                  <>
                    <b>Public sharing is off in this workspace.</b> Before the first share, turn it on once: press Share, then{" "}
                    <b>Turn on public sharing</b> and {approvesOnPage ? "approve it on the Calimero page" : "confirm with your passkey"}. That
                    makes the workspace&apos;s public link; after that anyone in the workspace can share lines.
                  </>
                ) : (
                  <>
                    <b>Public sharing is off in this workspace.</b> Its owner turns it on once (Share → <b>Turn on public sharing</b>); until
                    then lines can&apos;t be shared.
                  </>
                )}
              </span>
            </p>
          )}
          {/* Stays mounted once the lines are named, to say so; it hides itself when there is nothing to do. */}
          {recordingBlobs && !more && (recorder || isOwner) && (!!voicesJob || (!!m.audio && segments.some((x) => x.speaker === "others"))) && (
            <TellVoices workspace={{ act: workspace.act, blobs: recordingBlobs }} meeting={m} lines={segments} />
          )}
          {filterSpeakers.length > 1 && <SpeakerFilter speakers={filterSpeakers} who={who} onChange={setWho} />}
          {findWords.length > 0 && shownSegments.length === 0 && !loadingMore && (
            <p className="empty">No line contains &ldquo;{find.trim()}&rdquo;.</p>
          )}
          {segments.length === 0 && loadingMore && <TranscriptSkeleton />}
          {segments.length === 0 && !loadingMore && (
            <p className="empty">{m.live ? "Listening… the first lines appear here in a few seconds." : "No transcript was saved for this meeting."}</p>
          )}
          <ol className="transcript" ref={transcriptList} aria-live={m.live ? "polite" : undefined}>
            {shownSegments.map((s) => (
              <SegmentRow
                key={s.seq}
                ref={s.seq === focusSeq || s.seq === playingSeq ? rowRef(s.seq) : undefined}
                focused={s.seq === focusSeq}
                playing={s.seq === playingSeq}
                onSeek={canSeek ? seekTo : undefined}
                color={colorOf(labelOf(s))}
                mark={mark}
                segment={s}
                speaker={nameOf(labelOf(s))}
                editable={recorder}
                onSave={saveLine}
                onMakeAction={makeAction}
                people={actionPeople}
                selecting={selecting}
                selected={selecting && selection.selected.has(s.seq)}
                onSelect={toggleLine}
              />
            ))}
          </ol>
          {textPick && !sharing && (
            <button
              type="button"
              className="btn small primary text-pick"
              style={{ top: textPick.top, left: textPick.left }}
              // Keep the highlight: a mousedown here would clear it before the click.
              onMouseDown={(e) => e.preventDefault()}
              onClick={shareTextPick}
              data-testid="share-highlighted"
            >
              <Icon name="link" size={14} /> Share {textPick.seqs.length.toLocaleString()} {textPick.seqs.length === 1 ? "line" : "lines"}
            </button>
          )}
          {shareWorkspace && (
            <ShareDialog
              open={sharing}
              meeting={m}
              lines={shared}
              nameOf={nameOf}
              // "You" is how the page reads to its own recorder, not to a reader of the share.
              youName={recorderName === "You" ? "" : recorderName}
              workspace={shareWorkspace}
              appId={shareWorkspace.appId}
              me={me}
              isOwner={isOwner}
              onClose={() => setSharing(false)}
            />
          )}
          {transcriptError && <p className="err">{transcriptError}</p>}
          {more && (
            <button type="button" className="btn ghost load-more" onClick={onLoadMore} disabled={loadingMore}>
              {loadingMore ? "Loading…" : "Load more"}
            </button>
          )}
        </section>
      </div>
    </div>
  );
}

/** The people who spoke, as overlapping discs in their speaker colour; past five, "+N". */
function SpeakerFaces({ speakers }: { speakers: { label: string; name: string; color: string }[] }) {
  const shown = speakers.slice(0, 5);
  const rest = speakers.length - shown.length;
  return (
    <ul className="speaker-faces" aria-label={`Spoke: ${speakers.map((s) => s.name).join(", ")}`}>
      {shown.map((s) => (
        <li key={s.label} className="speaker-face" style={{ "--spk": s.color } as CSSProperties} title={s.name} aria-hidden="true">
          {faceInitials(s.name)}
        </li>
      ))}
      {rest > 0 && (
        <li className="speaker-face more" aria-hidden="true">
          +{rest}
        </li>
      )}
    </ul>
  );
}

function BackButton({ onBack }: { onBack: () => void }) {
  return (
    <button type="button" className="btn ghost back" onClick={onBack}>
      <Icon name="left" /> All meetings
    </button>
  );
}

function Title({
  meeting,
  editable,
  onRename,
}: {
  meeting: MeetingView;
  editable: boolean;
  onRename: (title: string) => Promise<unknown>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  if (draft !== null) {
    return (
      <form
        className="title-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!draft.trim()) return;
          void onRename(draft.trim()).then(() => setDraft(null));
        }}
      >
        <input
          aria-label="Meeting title"
          autoFocus
          maxLength={200}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && setDraft(null)}
        />
        <button type="submit" className="btn small primary">
          Save
        </button>
      </form>
    );
  }
  return (
    <h1 className="meeting-h1">
      {meeting.title}
      {editable && (
        <button type="button" className="icon-btn" aria-label="Rename meeting" onClick={() => setDraft(meeting.title)}>
          <Icon name="pen" size={14} />
        </button>
      )}
    </h1>
  );
}

function Summary({
  summary,
  editable,
  onSave,
  regenerate,
}: {
  summary: string;
  editable: boolean;
  onSave: (s: string) => Promise<unknown>;
  /** The "Generate summary" / "Regenerate" control, for those who may have it written. */
  regenerate?: ReactNode;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  if (!summary && !editable && !regenerate) return null;
  return (
    <section className="card summary-card" aria-labelledby="summary-title">
      <div className="card-head">
        <span className="section-icon coral" aria-hidden="true">
          <Icon name="form" size={14} />
        </span>
        <h2 id="summary-title">Summary</h2>
        {editable && draft === null && (
          <button type="button" className="btn small ghost" onClick={() => setDraft(summary)}>
            <Icon name="pen" size={14} /> {summary ? "Edit" : "Write one"}
          </button>
        )}
        {draft === null && regenerate}
      </div>
      {draft !== null ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void onSave(draft).then(() => setDraft(null));
          }}
        >
          <textarea
            aria-label="Summary"
            autoFocus
            rows={5}
            maxLength={20_000}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className="row end">
            <button type="button" className="btn ghost" onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button type="submit" className="btn primary">
              Save summary
            </button>
          </div>
        </form>
      ) : summary ? (
        <p className="summary-text">{summary}</p>
      ) : (
        <p className="empty">{editable ? "No summary yet. Write a few lines for the people who missed the call." : "No summary yet."}</p>
      )}
    </section>
  );
}

const SegmentRow = memo(function SegmentRow({
  ref,
  focused = false,
  playing = false,
  onSeek,
  color,
  mark,
  segment,
  speaker,
  editable,
  onSave,
  onMakeAction,
  people = [],
  selecting = false,
  selected = false,
  onSelect,
}: {
  ref?: React.Ref<HTMLLIElement>;
  focused?: boolean;
  /** The line being said in the recording now. */
  playing?: boolean;
  /** Play the recording from a time (this line's start). */
  onSeek?: (ms: number) => void;
  color?: string;
  /** Cuts the text into plain and found parts. */
  mark: Highlighter;
  segment: SegmentView;
  speaker: string;
  editable: boolean;
  onSave: (seq: number, text: string) => Promise<unknown>;
  onMakeAction: (segment: SegmentView, assignee: string) => Promise<unknown>;
  /** Who the action item can be given to; the line's speaker comes first. */
  people?: readonly Assignable[];
  /** Select mode: a checkbox per line, the row's tools hidden. */
  selecting?: boolean;
  selected?: boolean;
  /** Toggles the line; `shift` selects the range from the last line clicked. */
  onSelect?: (seq: number, shift: boolean) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [made, setMade] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const picker = usePresence(assigning);
  const toolsRef = useRef<HTMLSpanElement>(null);
  const makeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!assigning) return;
    const close = (e: MouseEvent) => {
      if (toolsRef.current && !toolsRef.current.contains(e.target as Node) && !inPopover(e.target)) setAssigning(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setAssigning(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [assigning]);
  useEffect(() => {
    if (!made) return;
    const t = setTimeout(() => setMade(false), 1_600);
    return () => clearTimeout(t);
  }, [made]);
  return (
    <li
      ref={ref}
      id={`line-${segment.seq}`}
      className={`segment speaker-${segment.speaker === "you" ? "you" : "others"}${focused ? " focused" : ""}${playing ? " playing" : ""}${selecting ? " selectable" : ""}${selected ? " selected" : ""}`}
      data-testid="segment"
      aria-current={playing ? "true" : undefined}
      onClick={
        selecting && onSelect
          ? (e) => {
              // The row is a big target for the checkbox (touch); the checkbox and buttons handle their own clicks.
              if ((e.target as HTMLElement).closest("input, button, a, textarea")) return;
              if (e.shiftKey) e.preventDefault();
              onSelect(segment.seq, e.shiftKey);
            }
          : undefined
      }
    >
      {selecting && (
        <input
          type="checkbox"
          className="segment-check"
          checked={selected}
          aria-label={`Select line at ${formatClock(segment.startMs)}, ${speaker}`}
          onChange={() => undefined}
          onClick={(e) => onSelect?.(segment.seq, e.shiftKey)}
          data-testid="segment-check"
        />
      )}
      {onSeek ? (
        <button type="button" className="segment-time seekable mono" onClick={() => onSeek(segment.startMs)} aria-label={`Play from ${formatClock(segment.startMs)}`}>
          <Icon name="play" size={10} />
          {formatClock(segment.startMs)}
        </button>
      ) : (
        <span className="segment-time mono">{formatClock(segment.startMs)}</span>
      )}
      <span className={`speaker-chip ${segment.speaker === "you" ? "you" : "others"}`} title={speaker}>
        {color && <span className="spk-dot" style={{ background: color }} aria-hidden="true" />}
        {speaker}
      </span>
      {draft !== null ? (
        <form
          className="segment-edit"
          onSubmit={(e) => {
            e.preventDefault();
            if (!draft.trim()) return;
            void onSave(segment.seq, draft.trim()).then(() => setDraft(null));
          }}
        >
          <textarea
            aria-label="Segment text"
            autoFocus
            rows={2}
            maxLength={4_000}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setDraft(null)}
          />
          <div className="row end">
            <button type="button" className="btn small ghost" onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button type="submit" className="btn small primary">
              Save
            </button>
          </div>
        </form>
      ) : (
        <p className="segment-text">
          {mark(segment.text).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
          {segment.edited && <span className="edited"> (edited)</span>}
        </p>
      )}
      {draft === null && !selecting && (
        <span className={`row-tools${assigning ? " pinned" : ""}`} ref={toolsRef}>
          <span className="who-wrap">
            <button
              ref={makeRef}
              type="button"
              className="icon-btn"
              aria-label="Make action item"
              aria-expanded={assigning}
              title="Make action item, and say who does it"
              onClick={() => setAssigning((o) => !o)}
            >
              <Icon name={made ? "check" : "plus"} size={14} />
            </button>
            {picker.mounted && (
              <Popover anchor={makeRef.current} closing={picker.closing} width={248} label="Who does it">
                <AssigneePicker
                  current=""
                  people={people}
                  first={speaker}
                  noneLabel="Add without assigning"
                  onPick={(who) => {
                    setAssigning(false);
                    void onMakeAction(segment, who).then(() => setMade(true));
                  }}
                />
              </Popover>
            )}
          </span>
          {editable && (
            <button
              type="button"
              className="icon-btn"
              aria-label="Edit line"
              title="Correct this line"
              onClick={() => setDraft(segment.text)}
            >
              <Icon name="pen" size={14} />
            </button>
          )}
        </span>
      )}
    </li>
  );
});

function DeleteMeeting({
  workspace,
  meetingId,
  onDeleted,
}: {
  workspace: Pick<Workspace, "act">;
  meetingId: string;
  onDeleted: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!asking) {
    return (
      <button type="button" className="btn danger-ghost" onClick={() => setAsking(true)}>
        <Trash size={16} aria-hidden="true" /> Delete
      </button>
    );
  }
  const deleting = remaining !== null;
  return (
    <div className="confirm" role="group" aria-label="Delete this meeting">
      <span>{deleting ? (remaining ? `Deleting… ${remaining.toLocaleString()} lines left` : "Deleting…") : "Delete the meeting, its transcript and action items?"}</span>
      <button type="button" className="btn ghost" disabled={deleting} onClick={() => setAsking(false)}>
        Cancel
      </button>
      <button
        type="button"
        className="btn danger"
        disabled={deleting}
        onClick={() => {
          setRemaining(0);
          setError(null);
          workspace
            .act((c) => deleteMeetingFully(c, meetingId, setRemaining))
            .then(onDeleted)
            .catch((e: unknown) => {
              setRemaining(null);
              setError(e instanceof Error ? e.message : String(e));
            });
        }}
      >
        Delete for everyone
      </button>
      {error && <span className="err">{error}</span>}
    </div>
  );
}

/** "Export": copy the meeting as Markdown, download it as .md, or download its recording. */
function ExportMenu({
  copied,
  busy,
  hasAudio,
  onCopy,
  onDownloadMarkdown,
  onDownloadRecording,
  onDevLogs,
}: {
  copied: boolean;
  busy: boolean;
  hasAudio: boolean;
  onCopy: () => void;
  onDownloadMarkdown: () => void;
  onDownloadRecording: () => void;
  onDevLogs: () => void;
}) {
  const [open, setOpen] = useState(false);
  const presence = usePresence(open);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!button.current?.contains(e.target as Node) && !inPopover(e.target)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  const pick = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className={`btn export-button${busy ? " is-busy" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-busy={busy}
        onClick={() => setOpen((o) => !o)}
        data-testid="export-menu"
      >
        {busy ? <span className="btn-spinner" aria-hidden="true" /> : copied ? <Icon name="check" /> : <Download size={16} aria-hidden="true" />}
        {busy ? "Preparing…" : copied ? "Copied" : "Export"}
        <Icon name="down" size={14} />
      </button>
      {presence.mounted && (
        <Popover anchor={button.current} closing={presence.closing} width={220} role="menu" label="Export">
          <div className="menu-panel-in">
            <button type="button" role="menuitem" className="menu-item" onClick={pick(onCopy)}>
              <Icon name="copy" /> Copy as Markdown
            </button>
            <button type="button" role="menuitem" className="menu-item" onClick={pick(onDownloadMarkdown)}>
              <Icon name="form" /> Download .md
            </button>
            {hasAudio && (
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                disabled={busy}
                onClick={pick(onDownloadRecording)}
                data-testid="download-recording"
              >
                <Icon name="wave" /> Download recording
              </button>
            )}
            <button type="button" role="menuitem" className="menu-item" onClick={pick(onDevLogs)} data-testid="get-dev-logs">
              <Icon name="list" /> Get developer logs
            </button>
          </div>
        </Popover>
      )}
    </>
  );
}
