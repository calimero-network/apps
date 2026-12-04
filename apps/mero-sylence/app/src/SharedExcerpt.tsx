import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { CALIMERO_DOCS, CALIMERO_URL } from "./Landing";
import { PlatformMark } from "./PlatformMark";
import { speakerColor } from "./lib/playback";
import {
  faceInitials,
  filterLines,
  loadExcerpt,
  markParts,
  readerRefusal,
  RETRY_AFTER_MS,
  speakerOf,
  visitorSeed,
  type Excerpt,
  type ReaderRefusal,
  type ShareTarget,
} from "./lib/share";
import { asPlatform, formatClock, formatWhen, platformName } from "./lib/transcript";
import { PRODUCT } from "./session";
import { useSessionApi } from "./sessionContext";
import { sylenceClient } from "./sylenceApi";
import { Icon, type Theme } from "./ui";
import "./playback.css";
import "./polish.css";
import "./landing.css";
import "./share.css";

/** Lines that fade in one after another when the page opens; the rest just appear. */
const STAGGERED = 8;
/** The opening intro shows at least this long, so it reads as a moment rather than a flicker. */
const INTRO_MS = 1_500;
const INTRO_EXIT_MS = 450;

/** Sylence's mark: five thin rounded bars, the middle one coral. Follows `currentColor`. */
export function WaveMark({ size = 22, className }: { size?: number; className?: string }) {
  const bars = [
    { x: 2, h: 8, o: 0.45 },
    { x: 7, h: 14, o: 1 },
    { x: 12, h: 20, o: 1, coral: true },
    { x: 17, h: 14, o: 1 },
    { x: 22, h: 8, o: 0.45 },
  ];
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 26 24" aria-hidden="true">
      {bars.map((b, i) => (
        <rect
          key={i}
          className="wave-bar"
          x={b.x}
          y={12 - b.h / 2}
          width="2.2"
          height={b.h}
          rx="1.1"
          fill={b.coral ? "#ff5b35" : "currentColor"}
          opacity={b.o}
        />
      ))}
    </svg>
  );
}

/**
 * The excerpt itself: title, platform and date, then each line with its
 * speaker's colour disc and name, its minute and its text. Text is rendered
 * as text only. The share dialog's preview shows it as is; the public page
 * adds the search toolbar and a box that scrolls (`searchable`).
 */
export function ExcerptCard({
  excerpt,
  headingLevel = 1,
  searchable = false,
}: {
  excerpt: Excerpt;
  headingLevel?: 1 | 2;
  searchable?: boolean;
}) {
  const Heading = headingLevel === 1 ? "h1" : "h3";
  const at = Number(excerpt.startedAt);
  const [query, setQuery] = useState("");
  const [hidden, setHidden] = useState<ReadonlySet<number>>(() => new Set());
  const shown = useMemo(() => (searchable ? filterLines(excerpt, query, hidden) : excerpt.lines.map((_, i) => i)), [excerpt, query, hidden, searchable]);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const toggle = (voice: number) =>
    setHidden((h) => {
      const next = new Set(h);
      if (next.has(voice)) next.delete(voice);
      else next.add(voice);
      return next;
    });
  const total = excerpt.lines.length;
  const filtered = query.trim() !== "" || hidden.size > 0;

  const lines = (
    <ol className="excerpt-lines">
      {shown.map((i, k) => {
        const line = excerpt.lines[i]!;
        const name = speakerOf(excerpt, line.voice);
        // Consecutive lines by the same speaker read as one turn: the disc and name once.
        const prev = k > 0 ? excerpt.lines[shown[k - 1]!] : undefined;
        const same = prev?.voice === line.voice && shown[k - 1] === i - 1;
        return (
          <li
            key={i}
            className={`excerpt-line${same ? " cont" : ""}${searchable && k < STAGGERED ? " rise" : ""}`}
            style={{ "--spk": speakerColor(line.voice), "--i": k } as CSSProperties}
            data-testid="excerpt-line"
          >
            <span className="excerpt-face" aria-hidden="true">
              {same ? "" : faceInitials(name)}
            </span>
            <div className="excerpt-body">
              <p className={`excerpt-who${same ? " visually-hidden-text" : ""}`}>
                <span className="excerpt-name">{searchable ? <Marked text={name} query={query} /> : name}</span>
                {line.startMs !== null && <span className="excerpt-time mono">{formatClock(line.startMs)}</span>}
              </p>
              <p className="excerpt-text">{searchable ? <Marked text={line.text} query={query} /> : line.text}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );

  return (
    <article className="excerpt" aria-label={excerpt.title ? `Excerpt from ${excerpt.title}` : "Shared excerpt"}>
      <header className="excerpt-head">
        <PlatformMark platform={asPlatform(excerpt.platform)} size={36} />
        <div className="excerpt-head-text">
          <Heading className="excerpt-title">{excerpt.title || "Call excerpt"}</Heading>
          <p className="excerpt-meta">
            {at > 0 ? <span>{formatWhen(at)}</span> : null}
            {at > 0 ? <span className="dot" aria-hidden="true" /> : null}
            <span>{platformName(excerpt.platform)}</span>
            {excerpt.sharedBy ? (
              <>
                <span className="dot" aria-hidden="true" />
                <span>Shared by {excerpt.sharedBy}</span>
              </>
            ) : null}
          </p>
        </div>
      </header>
      {searchable ? (
        <div className="excerpt-scroll" role="region" aria-label="Transcript" tabIndex={0} data-testid="excerpt-scroll">
          <div className="excerpt-tools" role="search">
            <div className="excerpt-search">
              <Icon name="search" size={14} />
              <input
                ref={searchRef}
                type="search"
                value={query}
                placeholder="Search the lines"
                aria-label="Search the lines"
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && query) {
                    e.preventDefault();
                    setQuery("");
                  }
                }}
              />
              {query && (
                <button
                  type="button"
                  className="excerpt-clear"
                  aria-label="Clear search"
                  onClick={() => {
                    setQuery("");
                    searchRef.current?.focus();
                  }}
                >
                  <Icon name="x" size={12} />
                </button>
              )}
              <span className="excerpt-count" aria-live="polite" data-testid="excerpt-count">
                {filtered ? `${shown.length.toLocaleString()} of ${total.toLocaleString()}` : `${total.toLocaleString()} ${total === 1 ? "line" : "lines"}`}
              </span>
            </div>
            {excerpt.speakers.length > 1 && (
              <div className="excerpt-chips" role="group" aria-label="Speakers">
                {excerpt.speakers.map((name, voice) => (
                  <button
                    key={voice}
                    type="button"
                    className="excerpt-chip"
                    aria-pressed={!hidden.has(voice)}
                    style={{ "--spk": speakerColor(voice) } as CSSProperties}
                    onClick={() => toggle(voice)}
                  >
                    <span className="excerpt-dot" aria-hidden="true" />
                    {name}
                  </button>
                ))}
              </div>
            )}
          </div>
          {shown.length ? (
            lines
          ) : (
            <p className="excerpt-empty" data-testid="excerpt-empty">
              No lines match{query.trim() ? ` "${query.trim()}"` : ""}.{" "}
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setQuery("");
                  setHidden(new Set());
                }}
              >
                Show all lines
              </button>
            </p>
          )}
        </div>
      ) : (
        lines
      )}
    </article>
  );
}

function Marked({ text, query }: { text: string; query: string }) {
  return (
    <>
      {markParts(text, query).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
    </>
  );
}

const TRUST: { title: string; text: string }[] = [
  {
    title: "Transcribed on the laptop",
    text: "Speech was turned into text on the recorder's own device. No bot joined the call and no audio left it to be transcribed.",
  },
  {
    title: "Private on Calimero",
    text: "The meeting is kept in a private Calimero workspace that runs in confidential (TEE) nodes, readable only by its team.",
  },
  {
    title: "Only what was shared",
    text: "These are the lines the recorder picked, nothing more. Whoever shared them can stop the link at any time.",
  },
];

function prefersReducedMotion(): boolean {
  try {
    return typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return true;
  }
}

type Load = { kind: "loading" } | { kind: "ready"; excerpt: Excerpt } | { kind: "failed"; refusal: ReaderRefusal; at: number };

/**
 * `#/s/<appId>/<token>/<shareId>`: a shared excerpt, for anyone with the
 * link, signed in or not. The page makes a client of its own (never the
 * signed-in one) that calls the workspace as the share link's anonymous
 * visitor, with this browser's own key, and reads the share's heading and
 * then its lines a page at a time. It never retries on its own: core counts
 * each visitor's calls a minute, and a refusal for too many asks the reader to
 * wait a minute before Try again.
 */
export function SharedExcerptPage({
  target,
  theme,
  setTheme,
}: {
  target: ShareTarget | null;
  theme?: Theme;
  setTheme?: (t: Theme) => void;
}) {
  const { api, deps } = useSessionApi();
  const session = api.session;
  const where = session.status === "signed-out" || session.status === "signed-in" ? session.target : null;
  const unconfigured =
    session.status === "unconfigured" || session.status === "listing" ? (session as { message?: string }).message ?? "This copy of Sylence is not connected to a Calimero cluster." : null;
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  // By value: a re-render with an equal session or address reads nothing again.
  const shareKey = target ? `${target.app}/${target.token}/${target.shareId}` : null;
  const whereKey = where ? JSON.stringify(where) : null;
  const latest = useRef({ target, where, deps });
  latest.current = { target, where, deps };
  useEffect(() => {
    const { target, where, deps } = latest.current;
    if (!shareKey || !whereKey || !target || !where) return;
    let live = true;
    setLoad({ kind: "loading" });
    (async () => {
      const client = await deps.makeClient(where);
      // mero-js signs a fresh visitor credential on every request.
      await client.useVisitor({ link: target.token, seed: visitorSeed() });
      const excerpt = await loadExcerpt(sylenceClient(client, target.app), target.shareId);
      if (live) setLoad({ kind: "ready", excerpt });
    })().catch((e: unknown) => live && setLoad({ kind: "failed", refusal: readerRefusal(e), at: Date.now() }));
    return () => {
      live = false;
    };
  }, [shareKey, whereKey, attempt]);

  // Try again after a rate refusal waits a minute; a clock ticks it down.
  const waiting = load.kind === "failed" && load.refusal.kind === "rate" ? Math.max(0, load.at + RETRY_AFTER_MS - now) : 0;
  useEffect(() => {
    if (load.kind !== "failed" || load.refusal.kind !== "rate") return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(t);
  }, [load]);

  const title = load.kind === "ready" ? load.excerpt.title : undefined;
  useEffect(() => {
    const before = document.title;
    document.title = title ? `${title} · ${PRODUCT}` : `Shared excerpt · ${PRODUCT}`;
    return () => {
      document.title = before;
    };
  }, [title]);

  // The fleet's node badge floats on every page; a reader here has no node.
  useEffect(() => {
    document.body.classList.add("on-landing");
    return () => document.body.classList.remove("on-landing");
  }, []);

  // The opening intro: at least INTRO_MS, then it lifts away and the page rises in.
  const [reduced] = useState(prefersReducedMotion);
  const [intro, setIntro] = useState<"on" | "leaving" | "off">(() => (reduced || !target ? "off" : "on"));
  const [minPassed, setMinPassed] = useState(reduced);
  useEffect(() => {
    if (intro === "off") return;
    const t = setTimeout(() => setMinPassed(true), INTRO_MS);
    return () => clearTimeout(t);
  }, [intro]);
  const settled = load.kind !== "loading" || !!unconfigured;
  useEffect(() => {
    if (intro === "on" && minPassed && settled) setIntro("leaving");
  }, [intro, minPassed, settled]);
  // Its own effect: setting "leaving" re-runs the one above, whose cleanup would cancel this timer.
  useEffect(() => {
    if (intro !== "leaving") return;
    const t = setTimeout(() => setIntro("off"), INTRO_EXIT_MS);
    return () => clearTimeout(t);
  }, [intro]);

  const dark = theme === "dark" || (theme === "system" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  let body: ReactNode;
  if (!target) {
    body = (
      <Problem title="This link is incomplete">
        <p>Part of the address is missing or was changed. Copy the whole link again from whoever shared it.</p>
      </Problem>
    );
  } else if (unconfigured) {
    body = (
      <Problem title="This excerpt could not be opened">
        <p>{unconfigured}</p>
      </Problem>
    );
  } else if (load.kind === "loading") {
    body = (
      <div className="excerpt excerpt-loading" role="status" aria-label="Opening the excerpt">
        <span className="excerpt-skel wide" />
        <span className="excerpt-skel" />
        <span className="excerpt-skel" />
      </div>
    );
  } else if (load.kind === "failed") {
    const r = load.refusal;
    body = (
      <Problem title={r.kind === "gone" ? "This link no longer works" : r.kind === "rate" ? "Too many tries" : "This excerpt could not be opened"}>
        <p>{r.message}</p>
        {r.kind === "gone" ? (
          <p className="dim">The share may have been stopped or expired, or public sharing was turned off for its workspace.</p>
        ) : (
          <button type="button" className="btn share-retry" onClick={retry} disabled={waiting > 0} data-testid="share-retry">
            {waiting > 0 ? `Try again in ${Math.ceil(waiting / 1_000)}s` : "Try again"}
          </button>
        )}
      </Problem>
    );
  } else {
    body = <ExcerptCard excerpt={load.excerpt} searchable />;
  }

  return (
    <div className={`landing share-page${intro === "off" && !reduced ? " risen" : ""}${reduced ? " still" : ""}`} data-testid="shared-excerpt">
      {intro !== "off" && (
        <div className={`share-intro${intro === "leaving" ? " leaving" : ""}`} aria-hidden="true" data-testid="share-intro">
          <WaveMark size={56} className="share-intro-mark" />
          <span className="share-intro-word">{PRODUCT}</span>
          <span className="share-intro-tag">Built on Calimero for maximum privacy</span>
          <span className="share-intro-bar" />
        </div>
      )}
      <header className="share-top rise-block" style={{ "--i": 0 } as CSSProperties}>
        <div className="share-inner share-top-inner">
          <a className="brand" href="#/home" aria-label={`${PRODUCT} home`}>
            <WaveMark size={22} />
            <span className="brand-name">{PRODUCT}</span>
          </a>
          <span className="share-byline">Recorded and transcribed with {PRODUCT}</span>
          {setTheme && (
            <button
              type="button"
              className="share-theme"
              onClick={() => setTheme(dark ? "light" : "dark")}
              aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
              data-testid="share-theme"
            >
              <Icon name={dark ? "sun" : "moon"} size={16} />
            </button>
          )}
        </div>
      </header>
      <main className="share-inner share-main">
        <div className="rise-block" style={{ "--i": 1 } as CSSProperties}>
          {body}
        </div>
        <section className="share-trust rise-block" style={{ "--i": 2 } as CSSProperties} aria-label={`How ${PRODUCT} keeps this private`}>
          {TRUST.map((t) => (
            <div key={t.title} className="share-trust-item">
              <h2>{t.title}</h2>
              <p>{t.text}</p>
            </div>
          ))}
        </section>
        <aside className="share-cta rise-block" style={{ "--i": 3 } as CSSProperties} aria-labelledby="share-cta-title">
          <div>
            <h2 id="share-cta-title">Meeting notes that write themselves, privately</h2>
            <p>
              {PRODUCT} transcribes Google Meet, Zoom and Teams on your own laptop, names who said what and pulls out the
              action items, kept in a workspace only your team can read.
            </p>
          </div>
          <div className="share-cta-actions">
            <a className="btn primary share-cta-btn" href="#/">
              Start using {PRODUCT} <Icon name="right" size={14} />
            </a>
            <a className="btn share-cta-alt" href="#/install">
              Get the Chrome extension
            </a>
          </div>
        </aside>
      </main>
      <footer className="share-foot rise-block" style={{ "--i": 4 } as CSSProperties}>
        <div className="share-inner share-foot-inner">
          <span className="share-foot-brand">
            <WaveMark size={16} /> {PRODUCT}, built on Calimero
          </span>
          <nav aria-label="Links">
            <a href={CALIMERO_URL} target="_blank" rel="noreferrer">
              Calimero
            </a>
            <a href={CALIMERO_DOCS} target="_blank" rel="noreferrer">
              Docs
            </a>
            <a href="#/home">{PRODUCT} site</a>
          </nav>
        </div>
      </footer>
    </div>
  );
}

function Problem({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="excerpt share-error" role="alert" aria-labelledby="share-error-title">
      <span className="share-error-icon" aria-hidden="true">
        <Icon name="alert" size={20} />
      </span>
      <h1 id="share-error-title">{title}</h1>
      {children}
    </section>
  );
}
