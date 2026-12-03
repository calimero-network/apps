import { useEffect, useState, type CSSProperties } from "react";
import { PlatformMark } from "./PlatformMark";
import { speakerColor } from "./lib/playback";
import { decodeExcerpt, ExcerptError, excerptName, faceInitials, type Excerpt } from "./lib/share";
import { formatClock, formatWhen, platformName } from "./lib/transcript";
import { PRODUCT } from "./session";
import { Icon } from "./ui";
import "./playback.css";
import "./polish.css";
import "./landing.css";
import "./share.css";

/**
 * The excerpt itself: title, platform and date (when shared), then each line
 * with its speaker's colour disc and name, its minute and its text. Text is
 * rendered as text only. Used by the public page and the share dialog's
 * preview, so the preview is exactly what the link shows.
 */
export function ExcerptCard({ excerpt, headingLevel = 1 }: { excerpt: Excerpt; headingLevel?: 1 | 2 }) {
  const Heading = headingLevel === 1 ? "h1" : "h3";
  const hasHead = excerpt.title || excerpt.at || excerpt.platform;
  const names = excerpt.speakers.map((_, i) => excerptName(excerpt, i));
  return (
    <article className="excerpt" aria-label={excerpt.title ? `Excerpt from ${excerpt.title}` : "Shared excerpt"}>
      {hasHead && (
        <header className="excerpt-head">
          {excerpt.platform && <PlatformMark platform={excerpt.platform} size={40} />}
          <div className="excerpt-head-text">
            <Heading className="excerpt-title">{excerpt.title ?? "Call excerpt"}</Heading>
            <p className="excerpt-meta">
              {excerpt.at ? <span>{formatWhen(excerpt.at)}</span> : null}
              {excerpt.at && excerpt.platform ? <span className="dot" aria-hidden="true" /> : null}
              {excerpt.platform ? <span>{platformName(excerpt.platform)}</span> : null}
            </p>
          </div>
        </header>
      )}
      <ol className="excerpt-lines">
        {excerpt.lines.map((line, i) => {
          const name = names[line.s] ?? `Speaker ${line.s + 1}`;
          // Consecutive lines by the same speaker read as one turn: the disc and name once.
          const same = i > 0 && excerpt.lines[i - 1]!.s === line.s;
          return (
            <li
              key={i}
              className={`excerpt-line${same ? " cont" : ""}`}
              style={{ "--spk": speakerColor(excerpt.speakers[line.s]?.color ?? 7) } as CSSProperties}
              data-testid="excerpt-line"
            >
              <span className="excerpt-face" aria-hidden="true">
                {same ? "" : faceInitials(name)}
              </span>
              <div className="excerpt-body">
                <p className={`excerpt-who${same ? " visually-hidden-text" : ""}`}>
                  <span className="excerpt-name">{name}</span>
                  {line.t !== undefined && <span className="excerpt-time mono">{formatClock(line.t)}</span>}
                </p>
                <p className="excerpt-text">{line.x}</p>
              </div>
            </li>
          );
        })}
      </ol>
    </article>
  );
}

/**
 * `#/s/<payload>`: a shared excerpt, for anyone with the link. Signed out, no
 * node: the lines come out of the link's fragment, which never reached a server.
 */
export function SharedExcerptPage({ payload }: { payload: string }) {
  const [state, setState] = useState<{ excerpt: Excerpt } | { error: ExcerptError } | null>(null);
  useEffect(() => {
    let live = true;
    setState(null);
    decodeExcerpt(payload)
      .then((excerpt) => live && setState({ excerpt }))
      .catch((e: unknown) =>
        live && setState({ error: e instanceof ExcerptError ? e : new ExcerptError("This link is incomplete or was changed.", "broken") }),
      );
    return () => {
      live = false;
    };
  }, [payload]);

  const title = state && "excerpt" in state ? state.excerpt.title : undefined;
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

  return (
    <div className="landing share-page" data-testid="shared-excerpt">
      <header className="share-top">
        <div className="share-inner share-top-inner">
          <a className="brand" href="#/" aria-label={`${PRODUCT} home`}>
            <img src="./favicon.svg" alt="" width={24} height={24} />
            <span className="brand-name">{PRODUCT}</span>
          </a>
          <span className="share-badge">
            <Icon name="link" size={12} /> Shared from {PRODUCT}
          </span>
        </div>
      </header>
      <main className="share-inner share-main">
        {state === null ? (
          <div className="excerpt excerpt-loading" role="status" aria-label="Opening the excerpt">
            <span className="excerpt-skel wide" />
            <span className="excerpt-skel" />
            <span className="excerpt-skel" />
          </div>
        ) : "excerpt" in state ? (
          <>
            <ExcerptCard excerpt={state.excerpt} />
            <p className="share-note">
              <Icon name="key" size={12} /> This excerpt lives only in its link. Nothing was stored on a server.
            </p>
          </>
        ) : (
          <section className="excerpt share-error" role="alert" aria-labelledby="share-error-title">
            <span className="share-error-icon" aria-hidden="true">
              <Icon name="alert" size={20} />
            </span>
            <h1 id="share-error-title">{state.error.kind === "newer" ? "Made with a newer Sylence" : "This link does not open"}</h1>
            <p>{state.error.message}</p>
            {state.error.kind !== "newer" && <p className="dim">Ask whoever sent it to copy the whole link again; chat apps sometimes cut long links short.</p>}
          </section>
        )}
        <aside className="share-cta" aria-labelledby="share-cta-title">
          <div>
            <h2 id="share-cta-title">Record your own calls with {PRODUCT}</h2>
            <p>Transcripts, speakers and action items from Meet, Zoom and Teams, kept in your own private workspace.</p>
          </div>
          <a className="btn primary share-cta-btn" href="#/">
            Get {PRODUCT} <Icon name="right" size={14} />
          </a>
        </aside>
      </main>
    </div>
  );
}
