import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { BraveMark, ChromeMark } from "./Landing";
import { Icon } from "./ui";
import { EXTENSION_ZIP_NAME } from "./extensionZip";
import {
  SCENE_MS,
  SPOT,
  browserLabel,
  clock,
  cursorAt,
  extensionsAddress,
  scenes,
  type Scene,
  type TutorialBrowser,
} from "./installTutorialScenes";
import "./installTutorial.css";

/** Whether the person asked for less motion; followed live. */
function usePrefersReducedMotion(): boolean {
  const query = "(prefers-reduced-motion: reduce)";
  const get = () => typeof window.matchMedia === "function" && window.matchMedia(query).matches;
  const [reduced, setReduced] = useState(get);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(query);
    const on = () => setReduced(mq.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return reduced;
}

/** The player's clock: elapsed ms, advanced by animation frames while playing. */
function usePlayhead(total: number) {
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const timeRef = useRef(0);

  const seek = useCallback(
    (ms: number) => {
      timeRef.current = Math.max(0, Math.min(total, ms));
      setTime(timeRef.current);
    },
    [total],
  );

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    let last: number | null = null;
    const tick = (now: number) => {
      if (last !== null) {
        // A background tab pauses frames: don't jump a whole scene on return.
        timeRef.current = Math.min(total, timeRef.current + Math.min(now - last, 100));
        setTime(timeRef.current);
        if (timeRef.current >= total) {
          setPlaying(false);
          return;
        }
      }
      last = now;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, total]);

  const toggle = useCallback(() => {
    setPlaying((was) => {
      if (!was && timeRef.current >= total) {
        timeRef.current = 0;
        setTime(0);
      }
      return !was;
    });
  }, [total]);

  return { time, playing, setPlaying, seek, toggle };
}

// ── the drawings ───────────────────────────────────────────────────────────

const at = (x: number, y: number): CSSProperties => ({ left: `${x}%`, top: `${y}%` });

function Toolbar({
  browser,
  address,
  focused = false,
  typing = false,
  pinned = false,
  downloading = false,
}: {
  browser: TutorialBrowser;
  address: string;
  focused?: boolean;
  typing?: boolean;
  pinned?: boolean;
  downloading?: boolean;
}) {
  return (
    <>
      <div className="itut-tabs">
        <span className="itut-dots">
          <i />
          <i />
          <i />
        </span>
        <span className="itut-tab">{address ? address.replace(/^https?:\/\//, "").split("/")[0] : "New Tab"}</span>
      </div>
      <div className="itut-toolbar">
        <span className="itut-nav">
          <Icon name="left" size={10} />
          <Icon name="right" size={10} />
          <Icon name="forward" size={10} />
        </span>
        <span className={`itut-omni${focused ? " on" : ""}`}>
          <span className="itut-omni-text">
            {address}
            {typing && <span className="itut-caret" />}
          </span>
          {browser === "brave" && (
            <span className="itut-shields" title="Brave Shields">
              <BraveMark size={12} />
            </span>
          )}
        </span>
        {downloading && (
          <span className="itut-tool itut-dl-tool" style={at(76, 50)}>
            <Icon name="download" size={10} />
          </span>
        )}
        {pinned && (
          <span className="itut-tool itut-pinned" style={at(SPOT.pinned.x, 50)}>
            <SylenceIcon size={12} />
          </span>
        )}
        <span className="itut-tool" style={at(SPOT.puzzle.x, 50)}>
          <Icon name="puzzle" size={11} />
        </span>
        <span className="itut-tool" style={at(94, 50)}>
          <Icon name="more" size={11} />
        </span>
      </div>
    </>
  );
}

function ExtensionsPage({ devMode, devBar, loaded }: { devMode: boolean; devBar: boolean; loaded: boolean }) {
  return (
    <>
      <div className="itut-ext-head">
        <Icon name="menu" size={11} />
        <strong>Extensions</strong>
        <span className="itut-search">
          <Icon name="search" size={9} /> Search extensions
        </span>
      </div>
      <span className="itut-a itut-devmode-label" style={at(80, SPOT.toggle.y)}>
        Developer mode
      </span>
      <span className={`itut-a itut-switch${devMode ? " on" : ""}`} style={at(SPOT.toggle.x, SPOT.toggle.y)} />
      {devBar && (
        <div className="itut-devbar">
          <span className="itut-chip-btn">Load unpacked</span>
          <span className="itut-chip-btn">Pack extension</span>
          <span className="itut-chip-btn">Update</span>
        </div>
      )}
      {loaded && (
        <div className="itut-card">
          <SylenceIcon size={18} />
          <span>
            <strong>Sylence — meeting transcripts</strong>
            <span className="itut-dim">Meeting transcripts and action items</span>
          </span>
          <span className="itut-switch on" />
        </div>
      )}
    </>
  );
}

function SceneDrawing({ scene, browser, p }: { scene: Scene; browser: TutorialBrowser; p: number }) {
  const address = extensionsAddress(browser);
  switch (scene.id) {
    case "download":
      return (
        <>
          <Toolbar browser={browser} address="sylence.calimero.network/install" downloading={p >= 0.42} />
          <span className="itut-a itut-line" style={{ ...at(50, 34), width: "12%" }} />
          <span className="itut-a itut-title" style={at(50, 43)}>
            Install Sylence for {browserLabel(browser)}
          </span>
          <span className={`itut-a itut-cta${p >= 0.38 && p < 0.46 ? " pressed" : ""}`} style={at(50, SPOT.download.y)}>
            <Icon name="download" size={10} /> Download the extension
          </span>
          {p >= 0.44 && (
            <div className="itut-pop itut-dl" style={at(80, 34)}>
              <span className="itut-file">ZIP</span>
              <span>
                <strong>{EXTENSION_ZIP_NAME}</strong>
                <span className="itut-bar">
                  <i style={{ width: `${Math.min(100, ((p - 0.44) / 0.16) * 100)}%` }} />
                </span>
              </span>
            </div>
          )}
        </>
      );
    case "unzip":
      return (
        <div className="itut-finder">
          <div className="itut-finder-bar">
            <span className="itut-dots">
              <i />
              <i />
              <i />
            </span>
            <strong>Downloads</strong>
          </div>
          <div className="itut-finder-side">
            <span>Recents</span>
            <span>Documents</span>
            <span className="on">Downloads</span>
          </div>
          <span className={`itut-a itut-icon${p >= 0.3 && p < 0.5 ? " sel" : ""}`} style={at(SPOT.zip.x, SPOT.zip.y)}>
            <span className="itut-file big">ZIP</span>
            {EXTENSION_ZIP_NAME}
          </span>
          {p >= 0.45 && (
            <span className="itut-a itut-icon itut-pop-in" style={at(64, SPOT.zip.y)}>
              <span className="itut-folder" />
              sylence
            </span>
          )}
          {p >= 0.55 && (
            <div className="itut-pop itut-win" style={at(78, 80)}>
              <span className="itut-dim">Windows</span>
              <span className="itut-menu-row on">Extract All…</span>
            </div>
          )}
        </div>
      );
    case "address": {
      const typed = Math.max(0, Math.min(address.length, Math.round(((p - 0.24) / 0.4) * address.length)));
      const entered = p >= 0.7;
      return (
        <>
          <Toolbar
            browser={browser}
            address={entered ? address : address.slice(0, typed)}
            focused={p >= 0.2 && !entered}
            typing={p >= 0.2 && !entered}
          />
          {entered ? (
            <ExtensionsPage devMode={false} devBar={false} loaded={false} />
          ) : (
            <span className="itut-a itut-ntp" style={at(50, 55)}>
              {browser === "brave" ? <BraveMark size={28} /> : <ChromeMark size={28} />}
            </span>
          )}
          {p >= 0.64 && p < 0.8 && (
            <span className="itut-a itut-key" style={at(50, 34)}>
              Enter
            </span>
          )}
        </>
      );
    }
    case "devmode":
      return (
        <>
          <Toolbar browser={browser} address={address} />
          <ExtensionsPage devMode={p >= 0.42} devBar={p >= 0.5} loaded={false} />
        </>
      );
    case "unpacked": {
      const picking = p >= 0.27 && p < 0.74;
      return (
        <>
          <Toolbar browser={browser} address={address} />
          <ExtensionsPage devMode devBar loaded={p >= 0.76} />
          {picking && (
            <div className="itut-dialog">
              <strong>Select the extension directory</strong>
              <span className={`itut-row${p >= 0.48 ? " sel" : ""}`} style={{ top: "38%" }}>
                <span className="itut-folder itut-sm" /> sylence
              </span>
              <span className="itut-row dim" style={{ top: "54%" }}>
                <span className="itut-file">ZIP</span> {EXTENSION_ZIP_NAME}
              </span>
              <span className="itut-dialog-btns">
                <span className="itut-chip-btn">Cancel</span>
                <span className={`itut-chip-btn primary${p >= 0.68 ? " pressed" : ""}`}>Select</span>
              </span>
            </div>
          )}
        </>
      );
    }
    case "pin": {
      const open = p >= 0.27 && p < 0.8;
      const pinned = p >= 0.57;
      return (
        <>
          <Toolbar browser={browser} address={address} pinned={pinned} />
          <ExtensionsPage devMode devBar loaded />
          {open && (
            <div className="itut-pop itut-menu">
              <strong>Extensions</strong>
              <span className="itut-menu-row" style={{ top: "47%" }}>
                <SylenceIcon size={12} />
                Sylence — meeting transcripts
                <span className={`itut-pin${pinned ? " on" : ""}`}>
                  <PinGlyph filled={pinned} />
                </span>
              </span>
              <span className="itut-menu-foot">Manage extensions</span>
            </div>
          )}
        </>
      );
    }
    case "meet": {
      const open = p >= 0.27;
      const recording = p >= 0.62;
      return (
        <>
          <Toolbar browser={browser} address="meet.google.com/abc-defg-hij" pinned />
          <div className="itut-meet">
            {["John", "Eve", "Sam", "Alex"].map((n) => (
              <span key={n} className="itut-tile">
                <span className="itut-avatar">{n[0]}</span>
                <span className="itut-name">{n}</span>
              </span>
            ))}
          </div>
          {open && (
            <div className="itut-pop itut-popup">
              <span className="itut-popup-head">
                <SylenceIcon size={14} />
                <strong>Sylence</strong>
              </span>
              <span className="itut-dim">Google Meet · 4 people</span>
              <span className={`itut-rec${recording ? " on" : ""}`}>
                {recording ? (
                  <>
                    <i /> Recording
                  </>
                ) : (
                  "Record meeting"
                )}
              </span>
            </div>
          )}
        </>
      );
    }
  }
}

/** The extension's icon (public/favicon.svg), inline so it draws on any page that serves the app. */
function SylenceIcon({ size }: { size: number }) {
  return (
    <svg className="itut-sylence" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <rect width="64" height="64" rx="16" fill="#18181b" />
      <rect x="13" y="26" width="5" height="12" rx="2.5" fill="#71717a" />
      <rect x="21.5" y="19" width="5" height="26" rx="2.5" fill="#fafafa" />
      <rect x="30" y="13" width="5" height="38" rx="2.5" fill="#fafafa" />
      <rect x="38.5" y="21" width="5" height="22" rx="2.5" fill="#fafafa" />
      <rect x="47" y="27" width="5" height="10" rx="2.5" fill="#71717a" />
    </svg>
  );
}

function PinGlyph({ filled }: { filled: boolean }) {
  return (
    <svg width="10" height="10" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M10.5 1.5 14.5 5.5 12 6.5 9.5 9l.5 3.5L8.5 14 2 7.5 3.5 6 7 6.5 9.5 4l1-2.5ZM5 11l-3.5 3.5"
        fill={filled ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Cursor({ x, y, clicking }: { x: number; y: number; clicking: boolean }) {
  return (
    <span className={`itut-cursor${clicking ? " down" : ""}`} style={at(x, y)} data-testid="tutorial-cursor">
      {clicking && <span className="itut-ripple" />}
      <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
        <path
          d="M2.5 1.5v11.2l3.1-2.9 2 4.6 2-.9-2-4.5h4.3L2.5 1.5Z"
          fill="#111113"
          stroke="#fff"
          strokeWidth="1.1"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

// ── the player ─────────────────────────────────────────────────────────────

function Player({ browser, reduced }: { browser: TutorialBrowser; reduced: boolean }) {
  const list = scenes(browser);
  const total = list.length * SCENE_MS;
  const { time, playing, setPlaying, seek, toggle } = usePlayhead(total);
  const [captions, setCaptions] = useState(true);
  const index = Math.min(list.length - 1, Math.floor(time / SCENE_MS));
  const scene = list[index]!;
  const p = reduced ? scene.still : (time - index * SCENE_MS) / SCENE_MS;
  const cursor = cursorAt(scene.cursor, p);
  const focused = p >= scene.focus.from && p < scene.focus.to;
  const ended = time >= total;
  const fresh = time === 0 && !playing;

  useEffect(() => {
    if (reduced) setPlaying(false);
  }, [reduced, setPlaying]);

  const go = (i: number) => seek(Math.max(0, Math.min(list.length - 1, i)) * SCENE_MS);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    if (t !== e.currentTarget && (t.tagName === "BUTTON" || t.tagName === "INPUT")) return;
    if ((e.key === " " || e.key === "k") && !reduced) {
      e.preventDefault();
      toggle();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      go(index + 1);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      go(index - 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      go(0);
    }
  };

  const zoom = !reduced && focused;
  return (
    <div
      className={`itut-player${reduced ? " still" : ""}`}
      tabIndex={0}
      role="group"
      aria-roledescription="video"
      aria-label={`How to install Sylence in ${browserLabel(browser)}`}
      onKeyDown={onKey}
      data-testid="tutorial-player"
    >
      <div className="itut-view">
        <div className="itut-stage" onClick={reduced ? undefined : toggle}>
          <div
            className="itut-screen"
            style={{
              transform: zoom ? "scale(1.3)" : "none",
              transformOrigin: `${scene.focus.x}% ${scene.focus.y}%`,
            }}
          >
            <div key={`${browser}-${scene.id}`} className="itut-scene" aria-hidden="true" data-scene={scene.id}>
              <SceneDrawing scene={scene} browser={browser} p={p} />
            </div>
            {(focused || reduced) && (
              <span className="itut-a itut-ring" style={at(scene.focus.x, scene.focus.y)} aria-hidden="true" />
            )}
            {!reduced && !fresh && <Cursor {...cursor} />}
          </div>
          {!reduced && (fresh || ended) && (
            <button
              type="button"
              className="itut-big-play"
              onClick={(e) => {
                e.stopPropagation();
                toggle();
              }}
            >
              <Icon name={ended ? "back" : "play"} size={18} />
              {ended ? "Watch again" : `Watch how to install · ${clock(total)}`}
            </button>
          )}
        </div>
        {captions && (
          <p className="itut-cc" aria-live="polite" data-testid="tutorial-caption">
            <span>{scene.caption}</span>
          </p>
        )}
      </div>

      <div className="itut-controls">
        {!reduced && (
          <div className="itut-track">
            <span className="itut-fill" style={{ width: `${(time / total) * 100}%` }} />
            {list.map((s, i) =>
              i === 0 ? null : (
                <span key={s.id} className="itut-mark" style={{ left: `${(i / list.length) * 100}%` }} />
              ),
            )}
            <input
              type="range"
              min={0}
              max={total}
              step={100}
              value={Math.round(time)}
              aria-label="Seek"
              aria-valuetext={`Step ${index + 1} of ${list.length}: ${scene.title}`}
              onChange={(e) => seek(Number(e.target.value))}
            />
          </div>
        )}
        <div className="itut-buttons">
          {reduced ? (
            <>
              <button type="button" className="btn small" onClick={() => go(index - 1)} disabled={index === 0}>
                <Icon name="left" size={14} /> Previous
              </button>
              <span className="itut-time" aria-live="polite">
                Step {index + 1} of {list.length}
              </span>
              <button
                type="button"
                className="btn small"
                onClick={() => go(index + 1)}
                disabled={index === list.length - 1}
              >
                Next <Icon name="right" size={14} />
              </button>
            </>
          ) : (
            <>
              <button type="button" className="itut-icon-btn" onClick={toggle} aria-label={playing ? "Pause" : "Play"}>
                <Icon name={playing ? "pause" : "play"} size={16} />
              </button>
              <button type="button" className="itut-icon-btn" onClick={() => go(0)} aria-label="Restart">
                <Icon name="back" size={16} />
              </button>
              <span className="itut-time">
                {clock(time)} / {clock(total)}
              </span>
              <span className="itut-step-name">
                {index + 1}. {scene.title}
              </span>
            </>
          )}
          <button
            type="button"
            className={`itut-cc-btn${captions ? " on" : ""}`}
            aria-pressed={captions}
            aria-label="Captions"
            onClick={() => setCaptions((c) => !c)}
          >
            CC
          </button>
        </div>
      </div>
    </div>
  );
}

// ── the tutorial: tabs, the player, and the steps as text ─────────────────

function Steps({ browser }: { browser: TutorialBrowser }) {
  const address = extensionsAddress(browser);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 1_600);
    } catch {
      /* the address is on screen to type */
    }
  };
  const steps: { title: ReactNode; body: ReactNode }[] = [
    {
      title: "Download the extension.",
      body: (
        <>
          You get <code>{EXTENSION_ZIP_NAME}</code>, usually in your Downloads folder.
        </>
      ),
    },
    {
      title: "Unzip it.",
      body: (
        <>
          On a Mac, double-click the zip. On Windows, right-click it and choose Extract All. You get a folder named{" "}
          <code>sylence</code>: keep it somewhere it can stay, such as Documents.
        </>
      ),
    },
    {
      title: `Open ${browserLabel(browser)}'s extensions page.`,
      body: (
        <>
          Browsers don't open this address from a link, so paste it into a new tab:
          <span className="copy-field">
            <code data-testid="extensions-address">{address}</code>
            <button type="button" className="btn small" onClick={() => void copy()}>
              <Icon name={copied ? "check" : "copy"} size={14} /> {copied ? "Copied" : "Copy"}
            </button>
          </span>
        </>
      ),
    },
    { title: "Turn on Developer mode.", body: "The switch is at the top right of the extensions page." },
    {
      title: (
        <>
          Click Load unpacked and choose the <code>sylence</code> folder.
        </>
      ),
      body: (
        <>
          Pick the folder that has <code>manifest.json</code> inside. Sylence — meeting transcripts appears in the list.
        </>
      ),
    },
    {
      title: "Pin Sylence.",
      body: "Click the puzzle-piece Extensions button in the toolbar, then the pin next to Sylence, so it is one click away.",
    },
    {
      title: "Open your call and click Sylence.",
      body:
        browser === "brave"
          ? "Sign in with your passkey, pick a workspace, and press Record meeting. Brave Shields can stay up: if they hide WebGPU, Sylence switches to a lighter speech model."
          : "Sign in with your passkey, pick a workspace, and press Record meeting.",
    },
  ];
  return (
    <ol className="install-steps" data-testid="tutorial-steps">
      {steps.map((s, i) => (
        <li key={i}>
          <span className="step-n">{i + 1}</span>
          <div>
            <strong>{s.title}</strong>
            <p className="dim">{s.body}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

const TABS: TutorialBrowser[] = ["chrome", "brave"];

/**
 * How to install the unpacked extension, as a short animated walkthrough in
 * Chrome or Brave (whichever this is opens first), with captions and the same
 * steps as text below. Drawn in the page: no video file.
 */
export function InstallTutorial({ detected }: { detected: "brave" | "edge" | "chrome" | "other" }) {
  const [tab, setTab] = useState<TutorialBrowser>(detected === "brave" ? "brave" : "chrome");
  const reduced = usePrefersReducedMotion();
  const tabRefs = useRef<Record<TutorialBrowser, HTMLButtonElement | null>>({ chrome: null, brave: null });

  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const next = TABS[(TABS.indexOf(tab) + 1) % TABS.length]!;
    setTab(next);
    tabRefs.current[next]?.focus();
  };

  return (
    <div className="itut" data-testid="install-tutorial">
      <div className="itut-tablist" role="tablist" aria-label="Browser" onKeyDown={onTabKey}>
        {TABS.map((b) => (
          <button
            key={b}
            ref={(el) => {
              tabRefs.current[b] = el;
            }}
            type="button"
            role="tab"
            id={`itut-tab-${b}`}
            aria-controls={`itut-panel-${b}`}
            aria-selected={tab === b}
            tabIndex={tab === b ? 0 : -1}
            className={`itut-tabbtn${tab === b ? " on" : ""}`}
            onClick={() => setTab(b)}
          >
            {b === "brave" ? <BraveMark size={16} /> : <ChromeMark size={16} />} {browserLabel(b)}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`itut-panel-${tab}`} aria-labelledby={`itut-tab-${tab}`} className="itut-panel">
        <Player key={tab} browser={tab} reduced={reduced} />
        <Steps key={`steps-${tab}`} browser={tab} />
      </div>
    </div>
  );
}
