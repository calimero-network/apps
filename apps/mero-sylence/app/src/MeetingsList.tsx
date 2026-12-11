import { useEffect, useMemo, useState } from "react";
import { CheckSquare, Clock, FileText } from "@calimero-network/mero-icons";
import type { MeetingView } from "./sylenceApi";
import type { SearchFrom, SearchHit, SearchResult } from "./generated/client";
import { formatClock, formatDuration, formatWhen, highlightParts, platformName, queryWords, searchMeetings, speakerLabel } from "./lib/transcript";
import { PlatformMark } from "./PlatformMark";
import { PersonName } from "./names";
import { Icon } from "./ui";
import "./playback.css";
import { MeetingsSkeleton } from "./Skeletons";
import { LoadError } from "./LoadError";
import { plainError } from "./lib/errors";

/** How long typing pauses before the transcripts are searched. */
export const SEARCH_DELAY_MS = 250;
/** Title matches shown before "Show all". */
export const TITLE_HITS_SHOWN = 20;
/** Matching lines shown per meeting before "+N more in this meeting". */
export const LINES_PER_MEETING = 3;

/**
 * Every meeting in the workspace, newest first. The search box filters the
 * titles at once and, given `searchTranscripts` (the contract's `search`),
 * lists the transcript lines that match too; a line opens its meeting there.
 */
export function MeetingsList({
  meetings,
  error,
  onRetry,
  onOpen,
  searchTranscripts,
  onUpload,
}: {
  meetings: MeetingView[] | null;
  error?: Error | null;
  /** Reads the list again after a failed read. */
  onRetry?: () => void;
  onOpen: (id: string, seq?: number) => void;
  searchTranscripts?: (query: string, from?: SearchFrom | null) => Promise<SearchResult>;
  /** Opens the upload dialog: a recording becomes a meeting. */
  onUpload?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [allTitles, setAllTitles] = useState(false);
  const matched = useMemo(() => (meetings ? searchMeetings(meetings, query) : null), [meetings, query]);
  const lines = useTranscriptSearch(query, searchTranscripts);
  const searching = queryWords(query).length > 0;
  // A common word matches many titles: show the first few until asked for all.
  const capped = searching && !allTitles && !!matched && matched.length > TITLE_HITS_SHOWN;
  const shown = capped ? matched.slice(0, TITLE_HITS_SHOWN) : matched;

  if (error && !meetings) return <LoadError error={error} onRetry={onRetry} />;
  if (!meetings) return <MeetingsSkeleton />;
  if (meetings.length === 0) return <GetTheExtension onUpload={onUpload} />;

  return (
    <section className="meetings" aria-label="Meetings">
      {error && <LoadError stale error={error} onRetry={onRetry} />}
      <div className="meetings-toolbar">
        <div className="search">
          <Icon name="search" />
          <input
            type="search"
            aria-label="Search meetings"
            placeholder="Search meetings"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setAllTitles(false);
            }}
          />
        </div>
        {onUpload && (
          <button type="button" className="btn" onClick={onUpload}>
            <Icon name="upload" /> Upload recording
          </button>
        )}
      </div>
      {searching && shown && shown.length === 0 && (!lines.hits || lines.hits.length === 0) && !lines.loading && !lines.next && (
        <p className="empty" data-testid="no-match">
          Nothing matches &ldquo;{query.trim()}&rdquo;{searchTranscripts ? " in titles or transcripts" : ""}.
        </p>
      )}
      {searching && shown && shown.length > 0 && <h3 className="list-label">Meetings</h3>}
      {shown && shown.length > 0 && (
        <ul className="meeting-list">
          {shown.map((m) => (
            <li key={m.id}>
              <button className="meeting-row" onClick={() => onOpen(m.id)} data-testid="meeting-row">
                <PlatformMark platform={m.platform} />
                <span className="meeting-main">
                  <span className="meeting-title">
                    {m.title}
                    {m.live && <LiveBadge />}
                  </span>
                  <span className="meeting-meta">
                    <span>{formatWhen(m.startedAt)}</span>
                    <span className="dot" aria-hidden="true" />
                    <span>{platformName(m.platform)}</span>
                    <span className="dot" aria-hidden="true" />
                    <span>
                      by <PersonName account={m.recorder} />
                    </span>
                  </span>
                </span>
                <span className="meeting-stats">
                  <span title="Length">
                    <Clock size={14} aria-hidden="true" /> {m.durationMs ? formatDuration(m.durationMs) : "—"}
                  </span>
                  <span title="Words">
                    <FileText size={14} aria-hidden="true" /> {m.words.toLocaleString()}
                  </span>
                  <span title="Open action items" className={m.openActions ? "has-open" : undefined}>
                    <CheckSquare size={14} aria-hidden="true" /> {m.openActions}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {capped && (
        <p className="dim list-more">
          Showing {TITLE_HITS_SHOWN} of {matched.length.toLocaleString()} meetings.{" "}
          <button type="button" className="link" onClick={() => setAllTitles(true)}>
            Show all {matched.length.toLocaleString()}
          </button>
        </p>
      )}
      {searching && searchTranscripts && (
        <TranscriptHits key={query.trim()} query={query} state={lines} onOpen={onOpen} onOlder={lines.older} />
      )}
    </section>
  );
}

interface SearchState {
  hits: SearchHit[] | null;
  /** The search stopped at its limit: `next` reads on past its last hit. */
  more: boolean;
  /** Where to search on from (at the limit, or short of the oldest line), and the lines it read so far. */
  next: SearchFrom | null;
  scanned: number;
  loading: boolean;
  error: string | null;
}

const NO_SEARCH: SearchState = { hits: null, more: false, next: null, scanned: 0, loading: false, error: null };

/** The contract's search for `query`, after a pause in typing; the last answer wins. `older` reads on from where it stopped. */
function useTranscriptSearch(
  query: string,
  search?: (q: string, from?: SearchFrom | null) => Promise<SearchResult>,
): SearchState & { older: () => void } {
  const [state, setState] = useState<SearchState>(NO_SEARCH);
  const [from, setFrom] = useState<SearchFrom | null>(null);
  useEffect(() => setFrom(null), [query, search]);
  useEffect(() => {
    const q = query.trim();
    if (!search || queryWords(q).length === 0) {
      setState(NO_SEARCH);
      return;
    }
    let live = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    const t = setTimeout(
      () => {
        (from ? search(q, from) : search(q))
          .then(
            (r) =>
              live &&
              setState((s) => ({
                hits: [...(from ? (s.hits ?? []) : []), ...r.hits.filter((h) => h.seq !== null && h.seq !== undefined)],
                more: r.more,
                next: r.next,
                scanned: (from ? s.scanned : 0) + r.scanned,
                loading: false,
                error: null,
              })),
          )
          .catch((e: unknown) => live && setState({ ...NO_SEARCH, error: plainError(e) }));
      },
      from ? 0 : SEARCH_DELAY_MS,
    );
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, search, from]);
  return { ...state, older: () => setFrom(state.next) };
}

/** Hits by meeting, in the order each meeting first appears; a later page's lines join their meeting. */
function groupByMeeting(hits: readonly SearchHit[]): { meeting: SearchHit; hits: SearchHit[] }[] {
  const groups = new Map<string, { meeting: SearchHit; hits: SearchHit[] }>();
  for (const h of hits) {
    const group = groups.get(h.meetingId);
    if (group) group.hits.push(h);
    else groups.set(h.meetingId, { meeting: h, hits: [h] });
  }
  return [...groups.values()];
}

function TranscriptHits({
  query,
  state,
  onOpen,
  onOlder,
}: {
  query: string;
  state: SearchState;
  onOpen: (id: string, seq?: number) => void;
  onOlder: () => void;
}) {
  const words = queryWords(query);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const groups = useMemo(() => groupByMeeting(state.hits ?? []), [state.hits]);
  return (
    <section className="hits" aria-label="Matching lines" aria-busy={state.loading}>
      <h3 className="list-label">
        In transcripts
        {state.loading && <span className="dim"> · searching…</span>}
      </h3>
      {state.error && <p className="err">{state.error}</p>}
      {state.hits && state.hits.length === 0 && !state.loading && !state.next && <p className="empty">No transcript line matches.</p>}
      {groups.length > 0 && (
        <ul className="meeting-list">
          {groups.map(({ meeting, hits }) => {
            const all = open.has(meeting.meetingId);
            const hidden = all ? 0 : Math.max(0, hits.length - LINES_PER_MEETING);
            return (
              <li key={meeting.meetingId} className="hit-group" data-testid="hit-group">
                <div className="hit-group-head meeting-meta">
                  <span className="strong-meta">{meeting.title}</span>
                  <span className="dot" aria-hidden="true" />
                  <span>{formatWhen(meeting.startedAt)}</span>
                </div>
                <ul className="hit-lines">
                  {(hidden ? hits.slice(0, LINES_PER_MEETING) : hits).map((h) => (
                    <li key={h.seq}>
                      <button className="meeting-row hit-row" data-testid="search-hit" onClick={() => onOpen(h.meetingId, h.seq ?? undefined)}>
                        <span className="meeting-main">
                          <span className="hit-text">
                            {highlightParts(h.text ?? "", words).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
                          </span>
                          <span className="meeting-meta">
                            <span className="mono">{formatClock(h.startMs ?? 0)}</span>
                            <span className="dot" aria-hidden="true" />
                            <span>{speakerLabel(h.speaker ?? "", "Recorder", h.name ?? "")}</span>
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                {hidden > 0 && (
                  <button type="button" className="link quiet hit-group-more" onClick={() => setOpen((s) => new Set(s).add(meeting.meetingId))}>
                    +{hidden.toLocaleString()} more in this meeting
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {state.more && state.next && (
        <div className="hits-more">
          <button type="button" className="btn small" onClick={onOlder} disabled={state.loading}>
            {state.loading ? "Loading…" : "Load more results"}
          </button>
        </div>
      )}
      {state.next && !state.more && !state.loading && (
        <p className="dim">
          <span data-testid="search-stopped">Searched the newest {state.scanned.toLocaleString()} lines.</span>{" "}
          <button type="button" className="link" onClick={onOlder}>
            Search older lines
          </button>
        </p>
      )}
    </section>
  );
}

export function LiveBadge() {
  return (
    <span className="live-badge" data-testid="live-badge">
      <span className="live-dot" aria-hidden="true" />
      Live
    </span>
  );
}

/** The empty workspace: what the extension does, and how to start. */
export function GetTheExtension({ onUpload }: { onUpload?: () => void } = {}) {
  return (
    <section className="card get-extension" data-testid="empty-meetings">
      <div className="get-extension-mark" aria-hidden="true">
        <Icon name="mic" size={26} />
      </div>
      <h2>Record your first meeting</h2>
      <p className="empty">
        The Sylence extension listens to a call in your browser and turns speech into text on your
        own laptop. The recording and transcript are saved here, in a secure enclave only your team can read.
      </p>
      <ol className="steps">
        <li>
          <span className="step-n">1</span>
          <span>
            <strong>Add the extension</strong> to Chrome or Brave.
          </span>
        </li>
        <li>
          <span className="step-n">2</span>
          <span>
            <strong>Sign in</strong> from the extension with this account and pick this workspace.
          </span>
        </li>
        <li>
          <span className="step-n">3</span>
          <span>
            <strong>Join a call</strong> on Google Meet, Zoom or Teams and press Record.
          </span>
        </li>
      </ol>
      <div className="get-extension-actions">
        <a className="btn primary" href="#/install">
          <Icon name="puzzle" /> Get the extension
        </a>
        {onUpload && (
          <button type="button" className="btn" onClick={onUpload}>
            <Icon name="upload" /> Upload a recording
          </button>
        )}
      </div>
    </section>
  );
}
