import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import { PRODUCT } from "./session";
import { BILLING_ENABLED, CALLS_PER_PACK, PACK_PRICE_CENTS, dollars } from "./lib/billing";
import "./landing.css";

export const REPO_URL =
  "https://github.com/calimero-network/apps/tree/main/apps/mero-sylence";
export const CALIMERO_URL = "https://calimero.network";
export const CALIMERO_GITHUB = "https://github.com/calimero-network";
export const CALIMERO_DOCS = "https://docs.calimero.network";

// ── marks ───────────────────────────────────────────────────────────────────
// One-colour marks that follow `currentColor`.

export function ChromeMark({ size = 20 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="10" />
      <circle cx="12" cy="12" r="4" />
      <path
        d="M12 8h9.3M8.54 14 3.9 5.95M15.46 14l-4.65 8"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function BraveMark({ size = 20 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M7.2 2.5h9.6l1.6 2 2.1-.4-.6 2.4.9 1.6-3.6 10.2L12 21.5l-5.2-3.2L3.2 8.1l.9-1.6-.6-2.4 2.1.4 1.6-2Z" />
      <path d="M9 10.5 10.6 13M15 10.5 13.4 13M10.4 16.2 12 17.4l1.6-1.2M12 14.2v3.2" />
    </svg>
  );
}

function GitHubMark({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.33c-2.23.48-2.7-1.07-2.7-1.07-.36-.92-.89-1.17-.89-1.17-.73-.5.06-.49.06-.49.8.06 1.23.83 1.23.83.71 1.22 1.87.87 2.33.66.07-.52.28-.87.5-1.07-1.78-.2-3.65-.89-3.65-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.22 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.28.82 2.15 0 3.07-1.87 3.75-3.66 3.95.29.25.54.73.54 1.48v2.2c0 .21.15.46.55.38A8 8 0 0 0 8 0Z" />
    </svg>
  );
}

function CalimeroMark({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      aria-hidden="true"
    >
      <circle cx="8" cy="3" r="1.8" />
      <circle cx="3.2" cy="12" r="1.8" />
      <circle cx="12.8" cy="12" r="1.8" />
      <path d="M7.1 4.6 4.1 10.4M8.9 4.6l3 5.8M5 12h6" strokeLinecap="round" />
    </svg>
  );
}

function Arrow({
  dir = "right",
  size = 16,
}: {
  dir?: "right" | "down";
  size?: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ transform: dir === "down" ? "rotate(90deg)" : undefined }}
    >
      <path d="M3 8h10M9 4l4 4-4 4" />
    </svg>
  );
}

// ── motion helpers ──────────────────────────────────────────────────────────

function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** True once the element has scrolled into view (always true without IntersectionObserver). */
function useSeen<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(
    () => typeof IntersectionObserver === "undefined" || prefersReducedMotion(),
  );
  useEffect(() => {
    if (seen || !ref.current) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setSeen(true);
          io.disconnect();
        }
      },
      { threshold: 0.2 },
    );
    io.observe(ref.current);
    return () => io.disconnect();
  }, [seen]);
  return [ref, seen];
}

function Reveal({
  children,
  className = "",
  delay = 0,
  as = "div",
}: {
  children: ReactNode;
  className?: string;
  delay?: number;
  as?: "div" | "li";
}) {
  const [ref, seen] = useSeen<HTMLElement>();
  const props = {
    className: `reveal ${seen ? "in" : ""} ${className}`,
    style: { transitionDelay: `${delay}ms` },
  };
  return as === "li" ? (
    <li ref={ref as React.RefObject<HTMLLIElement>} {...props}>
      {children}
    </li>
  ) : (
    <div ref={ref as React.RefObject<HTMLDivElement>} {...props}>
      {children}
    </div>
  );
}

/** In-page links: the hash is the app's router, so scroll instead of setting it. */
function scrollTo(id: string) {
  document.getElementById(id)?.scrollIntoView?.({
    behavior: prefersReducedMotion() ? "auto" : "smooth",
    block: "start",
  });
}
function jump(id: string) {
  return (e: React.MouseEvent) => {
    e.preventDefault();
    scrollTo(id);
  };
}

// ── people ──────────────────────────────────────────────────────────────────

type Person = { name: string; hue: string };
const JOHN: Person = { name: "John", hue: "var(--p-blue)" };
const EVE: Person = { name: "Eve", hue: "var(--p-amber)" };
const SAM: Person = { name: "Sam", hue: "var(--p-green)" };
const YOU: Person = { name: "You", hue: "var(--p-coral)" };

const hue = (p: Person) => ({ "--hue": p.hue }) as CSSProperties;

function Name({ p }: { p: Person }) {
  return (
    <span className="who" style={hue(p)}>
      {p.name}
    </span>
  );
}

// ── the hero: a call you are in ─────────────────────────────────────────────

const DEMO: { p: Person; text: string }[] = [
  { p: EVE, text: "Morning everyone, let's go through the launch plan." },
  { p: JOHN, text: "The store listing is ready. We still need screenshots." },
  { p: YOU, text: "I can take the screenshots this afternoon." },
  { p: SAM, text: "Speaker names looked right on Zoom yesterday." },
  { p: EVE, text: "John, can you send the deck to design by Friday?" },
  { p: JOHN, text: "Yes, I'll send it Thursday evening." },
  { p: SAM, text: "I'll check Teams before then, just to be sure." },
  { p: EVE, text: "Great. Let's meet again on Monday." },
];
const STEP_MS = 2_400;
// steps: 0 ready · 1..N lines · N+1 cleaning up · N+2 saved (holds, then loops)
const CLEAN = DEMO.length + 1;
const SAVED = DEMO.length + 2;

const ACTIONS: { text: string; p: Person }[] = [
  { text: "Take the screenshots", p: YOU },
  { text: "Send the deck by Friday", p: JOHN },
  { text: "Check speaker names on Teams", p: SAM },
];

function clock(s: number) {
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** The time of day, like the call bar shows it. */
function useTimeOfDay() {
  const fmt = () =>
    new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const [now, setNow] = useState(fmt);
  useEffect(() => {
    const t = setInterval(() => setNow(fmt()), 15_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** The visitor's own camera, opened only when they turn it on. */
function useCamera() {
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const live = useRef<MediaStream | null>(null);
  const alive = useRef(true);

  const stop = () => {
    live.current?.getTracks().forEach((t) => t.stop());
    live.current = null;
    setStream(null);
  };

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      live.current?.getTracks().forEach((t) => t.stop());
      live.current = null;
    };
  }, []);

  const start = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("This browser can't open a camera here.");
      return;
    }
    setOpening(true);
    setError(null);
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: "user",
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      if (!alive.current) {
        s.getTracks().forEach((t) => t.stop());
        return;
      }
      live.current = s;
      setStream(s);
    } catch (e) {
      if (!alive.current) return;
      const name = e instanceof DOMException ? e.name : "";
      setError(
        name === "NotAllowedError"
          ? "Camera blocked. Allow it in the address bar."
          : name === "NotFoundError"
            ? "No camera found."
            : "The camera couldn't start.",
      );
    } finally {
      if (alive.current) setOpening(false);
    }
  };

  return {
    stream,
    error,
    opening,
    toggle: () => (live.current ? stop() : void start()),
  };
}

// Call controls, drawn on a 24px grid.
function Icon({ d, size = 22 }: { d: ReactNode; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {d}
    </svg>
  );
}
const MIC = (
  <>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
  </>
);
const MIC_OFF = (
  <>
    <path d="M15 10V6a3 3 0 0 0-5.6-1.5M9 9v2a3 3 0 0 0 4.7 2.5" />
    <path d="M18.5 11a6.4 6.4 0 0 1-.8 3.1M5.5 11a6.5 6.5 0 0 0 10.4 5.2M12 17.5V21M4 4l16 16" />
  </>
);
const CAM = (
  <>
    <rect x="3" y="6.5" width="12.5" height="11" rx="2.5" />
    <path d="m15.5 10.5 5-3v9l-5-3" />
  </>
);
const CAM_OFF = (
  <>
    <path d="M9 6.5h4a2.5 2.5 0 0 1 2.5 2.5v4M15.5 15a2.5 2.5 0 0 1-2.5 2.5H5.5A2.5 2.5 0 0 1 3 15V9a2.5 2.5 0 0 1 2-2.45" />
    <path d="m15.5 10.5 5-3v9l-3.2-1.9M3 3l18 18" />
  </>
);
const CC = (
  <>
    <rect x="3" y="5" width="18" height="14" rx="3" />
    <path d="M10.5 10.2a2.2 2.2 0 1 0 0 3.6M17 10.2a2.2 2.2 0 1 0 0 3.6" />
  </>
);
const HAND = (
  <path d="M8 13V6.5a1.5 1.5 0 0 1 3 0V11m0-5.5v-1a1.5 1.5 0 0 1 3 0V11m0-5a1.5 1.5 0 0 1 3 0v6.5m0-3a1.5 1.5 0 0 1 3 0V14a7 7 0 0 1-7 7h-.5a7 7 0 0 1-5.6-2.8L4.6 14.6a1.6 1.6 0 0 1 2.4-2l1 1" />
);
const PRESENT = (
  <>
    <rect x="3" y="4.5" width="18" height="13" rx="2.5" />
    <path d="M12 14V8m-2.5 2.5L12 8l2.5 2.5M8 21h8" />
  </>
);
const MORE = (
  <>
    <circle cx="12" cy="5.5" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="12" cy="18.5" r="1.2" fill="currentColor" stroke="none" />
  </>
);
const HANG_UP = (
  <path d="M3.5 14.2c4.7-4.3 12.3-4.3 17 0l-1.6 2.3a1 1 0 0 1-1.3.3l-2.6-1.4a1 1 0 0 1-.5-1v-1.6a11 11 0 0 0-5 0v1.6a1 1 0 0 1-.5 1l-2.6 1.4a1 1 0 0 1-1.3-.3z" />
);
const INFO = (
  <>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 11v5M12 8h.01" />
  </>
);
const PEOPLE_ICON = (
  <>
    <circle cx="9" cy="8.5" r="3" />
    <path d="M3.5 19a5.5 5.5 0 0 1 11 0M15.5 5.8a3 3 0 0 1 0 5.4M17.5 14a5.5 5.5 0 0 1 3 5" />
  </>
);
const CHAT = (
  <path d="M5 5h14a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 17H9l-4.5 3.5V6.5A1.5 1.5 0 0 1 5 5z" />
);

function Tile({
  p,
  speaking,
  muted,
  children,
}: {
  p: Person;
  speaking: boolean;
  muted: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      className={`mt-tile ${speaking ? "speaking" : ""} ${children ? "has-video" : ""}`}
      style={hue(p)}
    >
      {children ?? <span className="mt-avatar">{p.name[0]}</span>}
      <span className="mt-name">{p.name}</span>
      {(muted || speaking) && (
        <span className="mt-badge" aria-hidden="true">
          {muted ? (
            <Icon d={MIC_OFF} size={14} />
          ) : (
            <span className="mt-wave">
              <i />
              <i />
              <i />
            </span>
          )}
        </span>
      )}
    </div>
  );
}

/**
 * The landing opens inside a call: John, Eve and Sam talk, Sylence writes
 * each line under the speaker's name in the side panel, then saves the
 * meeting and starts over. The microphone button is only for show; the
 * camera button opens the visitor's own camera in their tile.
 */
function MeetHero({ cta, next }: { cta: ReactNode; next: () => void }) {
  const reduced = prefersReducedMotion();
  const [step, setStep] = useState(reduced ? SAVED : 0);
  const [micOn, setMicOn] = useState(false);
  const [panel, setPanel] = useState(true);
  const camera = useCamera();
  const time = useTimeOfDay();
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (reduced) return;
    const wait = step === SAVED ? STEP_MS * 3 : step === 0 ? 1_200 : STEP_MS;
    const t = setTimeout(() => setStep((s) => (s >= SAVED ? 0 : s + 1)), wait);
    return () => clearTimeout(t);
  }, [step, reduced]);

  useEffect(() => {
    if (video.current) video.current.srcObject = camera.stream;
  }, [camera.stream]);

  const live = step >= 1 && step <= DEMO.length;
  const speaking = live ? DEMO[step - 1]!.p : null;
  const lines = reduced ? DEMO : DEMO.slice(0, Math.min(step, DEMO.length));

  return (
    <div className={`mt ${panel ? "" : "no-panel"}`}>
      <div className="mt-stage">
        <div className="mt-grid">
          {[EVE, JOHN, SAM].map((p) => (
            <Tile key={p.name} p={p} speaking={speaking === p} muted={false} />
          ))}
          <Tile p={YOU} speaking={false} muted={!micOn}>
            {camera.stream ? (
              <video
                ref={video}
                className="mt-video"
                autoPlay
                playsInline
                muted
              />
            ) : undefined}
          </Tile>
        </div>

        {panel && (
          <aside className="mt-panel" aria-label={`${PRODUCT} transcript`}>
            <div className="mt-panel-head">
              <img src="./favicon.svg" alt="" width={20} height={20} />
              <strong>{PRODUCT}</strong>
              <span className={`mt-state ${live ? "rec" : ""}`}>
                {step === 0 ? (
                  "Ready"
                ) : live ? (
                  <>
                    <span className="rec-dot" /> {clock(step * 9)}
                  </>
                ) : step === CLEAN ? (
                  "Cleaning up…"
                ) : (
                  "Saved"
                )}
              </span>
            </div>
            <div className="mt-progress" aria-hidden="true">
              <i
                className={
                  step === CLEAN ? "run" : step === SAVED ? "full" : ""
                }
              />
            </div>
            <ol className="mt-lines">
              {lines.map((l, i) => (
                <li key={`${i}-${l.p.name}`} className="mt-line">
                  <Name p={l.p} />
                  <span>{l.text}</span>
                </li>
              ))}
            </ol>
            <div className={`mt-actions ${step === SAVED ? "in" : ""}`}>
              <h4>
                Action items <span>{ACTIONS.length}</span>
              </h4>
              <ul>
                {ACTIONS.map((a) => (
                  <li key={a.text}>
                    <span className="mt-check" aria-hidden="true" />
                    <span className="mt-action">{a.text}</span>
                    <Name p={a.p} />
                  </li>
                ))}
              </ul>
            </div>
            <div className="mt-pitch">
              <h1>Meeting notes that write themselves, privately.</h1>
              <div className="mt-cta">{cta}</div>
            </div>
          </aside>
        )}
      </div>

      <div className="mt-bar">
        <div className="mt-bar-left">
          <span>{time}</span>
          <span className="mt-sep" aria-hidden="true" />
          <span className="mt-code">launch-plan</span>
        </div>
        <div className="mt-bar-mid">
          <button
            type="button"
            className={`mt-btn ${micOn ? "" : "off"}`}
            onClick={() => setMicOn((on) => !on)}
            aria-pressed={micOn}
            aria-label={micOn ? "Turn off microphone" : "Turn on microphone"}
            title={micOn ? "Turn off microphone" : "Turn on microphone"}
          >
            <Icon d={micOn ? MIC : MIC_OFF} />
          </button>
          <button
            type="button"
            className={`mt-btn ${camera.stream ? "" : "off"}`}
            onClick={camera.toggle}
            disabled={camera.opening}
            aria-pressed={camera.stream !== null}
            aria-label={camera.stream ? "Turn off camera" : "Turn on camera"}
            title={camera.stream ? "Turn off camera" : "Turn on camera"}
          >
            <Icon d={camera.stream ? CAM : CAM_OFF} />
          </button>
          <span className="mt-btn ghost wide-only" aria-hidden="true">
            <Icon d={CC} />
          </span>
          <span className="mt-btn ghost wide-only" aria-hidden="true">
            <Icon d={HAND} />
          </span>
          <span className="mt-btn ghost wide-only" aria-hidden="true">
            <Icon d={PRESENT} />
          </span>
          <span className="mt-btn ghost wide-only" aria-hidden="true">
            <Icon d={MORE} />
          </span>
          <button
            type="button"
            className="mt-btn end"
            onClick={next}
            aria-label="Leave the call"
            title="Leave the call"
          >
            <Icon d={HANG_UP} />
          </button>
        </div>
        <div className="mt-bar-right">
          <span className="mt-icon wide-only" aria-hidden="true">
            <Icon d={INFO} />
          </span>
          <span className="mt-icon wide-only" aria-hidden="true">
            <Icon d={PEOPLE_ICON} />
          </span>
          <span className="mt-icon wide-only" aria-hidden="true">
            <Icon d={CHAT} />
          </span>
          <button
            type="button"
            className={`mt-icon mt-sylence ${panel ? "on" : ""}`}
            onClick={() => setPanel((on) => !on)}
            aria-pressed={panel}
            aria-label={panel ? `Hide ${PRODUCT}` : `Show ${PRODUCT}`}
            title={PRODUCT}
          >
            <img src="./favicon.svg" alt="" width={20} height={20} />
          </button>
        </div>
      </div>

      {camera.error && (
        <p className="mt-toast" role="status">
          {camera.error}
        </p>
      )}

      <button
        type="button"
        className="mt-down"
        onClick={next}
        aria-label="See how it works"
      >
        <Arrow dir="down" size={18} />
      </button>
    </div>
  );
}

// ── how it works: three drawn scenes ────────────────────────────────────────

function SceneInstall() {
  return (
    <div className="scene scene-install" aria-hidden="true">
      <div className="toolbar">
        <span className="omni" />
        <span className="ext" />
        <span className="ext" />
        <span className="ext sylence">
          <img src="./favicon.svg" alt="" width={16} height={16} />
        </span>
      </div>
      <div className="popup">
        <b />
        <i />
        <i className="short" />
        <span className="go">Record meeting</span>
      </div>
    </div>
  );
}

function SceneRecord() {
  return (
    <div className="scene scene-record" aria-hidden="true">
      <span className="ring" />
      <span className="ring r2" />
      <span className="rec-btn" />
      <span className="rec-label">00:42</span>
    </div>
  );
}

function SceneRead() {
  return (
    <div className="scene scene-read" aria-hidden="true">
      <div className="doc">
        <p>
          <Name p={EVE} /> <i />
        </p>
        <p>
          <Name p={JOHN} /> <i className="short" />
        </p>
        <p>
          <Name p={SAM} /> <i />
        </p>
        <p className="todo">
          <span className="demo-check done" /> <i className="short" />
        </p>
      </div>
    </div>
  );
}

const STEPS: { scene: ReactNode; title: string; body: string }[] = [
  {
    scene: <SceneInstall />,
    title: "Add it to your browser",
    body: "Install Sylence in Chrome or Brave and sign in with a passkey. No password, no bot account.",
  },
  {
    scene: <SceneRecord />,
    title: "Press record on the call",
    body: "Open Meet, Zoom or Teams in the browser and click Record. Nobody new joins the call.",
  },
  {
    scene: <SceneRead />,
    title: "Read it, tick it off",
    body: "The transcript lands in your team's workspace with who said what, and the follow-ups to do.",
  },
];

// ── what you get: drawn tiles ───────────────────────────────────────────────

const SPOKEN: [Person, string][] = [
  [EVE, "Can we ship unlisted first?"],
  [JOHN, "Yes, then public next week."],
  [SAM, "I'll ask legal tomorrow morning."],
  [YOU, "Sounds good, thanks all."],
];

function TileSpeakers() {
  return (
    <div className="mini-transcript" aria-hidden="true">
      {SPOKEN.map(([p, t], i) => (
        <p key={i}>
          <Name p={p} /> <span>{t}</span>
        </p>
      ))}
      <div className="platforms">
        <span>Google Meet</span>
        <span>Zoom</span>
        <span>Microsoft Teams</span>
      </div>
    </div>
  );
}

function TileCleanup() {
  return (
    <div className="cleanup" aria-hidden="true">
      <p className="before">uh so the the deck by uh friday</p>
      <span className="cleanup-arrow">
        <Arrow dir="down" size={14} />
      </span>
      <p className="after">So, the deck by Friday.</p>
    </div>
  );
}

function TileActions() {
  return (
    <ul className="todos" aria-hidden="true">
      <li className="done">
        <span className="demo-check done" /> Screenshots for the listing
      </li>
      <li>
        <span className="demo-check" /> Send the deck to design
      </li>
      <li>
        <span className="demo-check" /> Ask legal about the policy
      </li>
    </ul>
  );
}

function TileSearch() {
  return (
    <div className="search-demo" aria-hidden="true">
      <div className="field">
        deck
        <span className="caret" />
      </div>
      <p>
        <Name p={EVE} /> …send the <mark>deck</mark> to design by Friday?
      </p>
      <p className="dim-line">Launch plan · Tuesday</p>
    </div>
  );
}

function TileExport() {
  return (
    <div className="files" aria-hidden="true">
      <span className="file">
        <b>.md</b>
        launch-plan
      </span>
      <span className="file">
        <b>.txt</b>
        launch-plan
      </span>
    </div>
  );
}

// ── replay and people: an uploaded recording, played back ─────────────────

/** An uploaded meeting: start and end (seconds) of each line, out of REPLAY_LEN. */
const REPLAY_LEN = 760;
const REPLAY: { p: Person; at: number; end: number; text: string }[] = [
  { p: EVE, at: 0, end: 150, text: "Let's lock the Q4 roadmap today." },
  {
    p: JOHN,
    at: 150,
    end: 250,
    text: "Pricing goes first, then the mobile app.",
  },
  {
    p: EVE,
    at: 250,
    end: 420,
    text: "Agreed. Sam, is the pricing page ready?",
  },
  { p: SAM, at: 420, end: 520, text: "Not yet, I'll update it tomorrow." },
  { p: EVE, at: 520, end: 640, text: "Great, John takes the mobile spec." },
  { p: JOHN, at: 640, end: 760, text: "On it. Draft by Friday." },
];
/** The people card under it: share of talk time, and how each came across. */
const TALK: { p: Person; share: number; tone: string }[] = [
  { p: EVE, share: 52, tone: "Enthusiastic" },
  { p: JOHN, share: 29, tone: "Positive" },
  { p: SAM, share: 19, tone: "Concerned" },
];

/**
 * A meeting page after an upload, playing itself: the playhead runs along a
 * timeline coloured by speaker, the line being said lights up, and talk time
 * and tone per person sit under it. Fixed size, like the hero demo.
 */
function ReplayDemo() {
  const reduced = prefersReducedMotion();
  const [line, setLine] = useState(reduced ? 2 : 0);

  useEffect(() => {
    if (reduced) return;
    const t = setTimeout(() => setLine((l) => (l + 1) % REPLAY.length), 1_800);
    return () => clearTimeout(t);
  }, [line, reduced]);

  const now = REPLAY[line]!;
  const pct = (s: number) => `${(s / REPLAY_LEN) * 100}%`;

  return (
    <div
      className="replay"
      role="img"
      aria-label="An uploaded meeting playing back: the line being said is highlighted as the audio plays, a timeline shows who spoke when, and a people card shows Eve talked 52% of the time and came across enthusiastic, John 29% and positive, Sam 19% and concerned."
    >
      <div className="replay-head">
        <img src="./favicon.svg" alt="" width={18} height={18} />
        <strong>Q4 roadmap</strong>
        <span className="replay-meta">Uploaded · 12:40 · 3 people</span>
      </div>

      <div className="replay-player">
        <span className="replay-btn" aria-hidden="true">
          <i />
          <i />
        </span>
        <div className="replay-track">
          <div className="replay-bar">
            <i
              className={line === 0 && !reduced ? "reset" : ""}
              style={{ width: pct(now.at + (now.end - now.at) / 2) }}
            />
          </div>
          <div className="replay-lanes">
            {REPLAY.map((l, i) => (
              <span
                key={i}
                style={{
                  ...hue(l.p),
                  left: pct(l.at),
                  width: pct(l.end - l.at),
                }}
              />
            ))}
          </div>
        </div>
        <span className="replay-time">
          {clock(Math.round((now.at + now.end) / 2))}
        </span>
        <span className="replay-speed">1.5×</span>
      </div>

      <ol className="replay-lines">
        {REPLAY.map((l, i) => (
          <li key={i} className={i === line ? "on" : ""}>
            <time>{clock(l.at)}</time>
            <Name p={l.p} />
            <span>{l.text}</span>
          </li>
        ))}
      </ol>

      <div className="replay-people">
        <div className="replay-share">
          {TALK.map((t) => (
            <span key={t.p.name} style={{ ...hue(t.p), flexGrow: t.share }} />
          ))}
        </div>
        <ul>
          {TALK.map((t) => (
            <li key={t.p.name}>
              <Name p={t.p} />
              <b>{t.share}%</b>
              <em>{t.tone}</em>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// ── page ────────────────────────────────────────────────────────────────────

function Available() {
  return (
    <div className="available">
      <span>Available for</span>
      <span className="browser">
        <ChromeMark /> Chrome
      </span>
      <span className="browser">
        <BraveMark /> Brave
      </span>
    </div>
  );
}

function Down({
  to,
  label,
  dark = false,
}: {
  to: string;
  label: string;
  dark?: boolean;
}) {
  return (
    <button
      type="button"
      className={`lp-down ${dark ? "on-dark" : ""}`}
      onClick={() => scrollTo(to)}
      aria-label={label}
    >
      <Arrow dir="down" size={18} />
    </button>
  );
}

const SECTIONS = [
  { id: "top", label: "Sylence" },
  { id: "how", label: "How it works" },
  { id: "private", label: "Privacy" },
  { id: "features", label: "Features" },
  { id: "replay", label: "Replay and people" },
  { id: "open", label: "Open source" },
  { id: "pricing", label: "Pricing" },
  { id: "get", label: "Get Sylence" },
];

type Section = (typeof SECTIONS)[number];

/** The section in the middle of the screen. */
function useActiveSection(sections: readonly Section[]): string {
  const [active, setActive] = useState(sections[0]!.id);
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setActive(e.target.id);
      },
      { rootMargin: "-45% 0px -50% 0px" },
    );
    for (const s of sections) {
      const el = document.getElementById(s.id);
      if (el) io.observe(el);
    }
    return () => io.disconnect();
  }, [sections]);
  return active;
}

const NAV_H = 60;

/**
 * A wheel step moves one whole section. A section taller than the screen
 * scrolls normally until its edge. A trackpad's momentum keeps
 * extending the pause, so one swipe is one section.
 */
function useSectionWheel(sections: readonly Section[]) {
  useEffect(() => {
    let lock = 0;
    const onWheel = (e: WheelEvent) => {
      if (
        e.ctrlKey ||
        Math.abs(e.deltaY) < 4 ||
        Math.abs(e.deltaY) < Math.abs(e.deltaX)
      )
        return;
      const now = performance.now();
      if (now < lock) {
        e.preventDefault();
        lock = Math.max(lock, now + 150);
        return;
      }
      const els = sections.map((s) => document.getElementById(s.id)).filter(
        (el): el is HTMLElement => el !== null,
      );
      if (els.length === 0) return;
      const tops = els.map(
        (el) => el.getBoundingClientRect().top + window.scrollY,
      );
      const view = window.scrollY + NAV_H;
      let i = 0;
      tops.forEach((t, k) => {
        if (t <= view + 8) i = k;
      });
      const bottom = tops[i]! + els[i]!.offsetHeight;
      const down = e.deltaY > 0;
      if (down && bottom > window.scrollY + window.innerHeight + 8) return;
      if (!down && tops[i]! < view - 8) return;
      const next = down ? i + 1 : i - 1;
      if (next < 0 || next >= els.length) return;
      e.preventDefault();
      lock = now + 900;
      window.scrollTo({
        top: next === 0 ? 0 : tops[next]! - NAV_H,
        behavior: prefersReducedMotion() ? "auto" : "smooth",
      });
    };
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => window.removeEventListener("wheel", onWheel);
  }, [sections]);
}

/** Dots on the right edge, one per section; the current one is lit. */
function SectionDots() {
  const sections = SECTIONS;
  const active = useActiveSection(sections);
  useSectionWheel(sections);
  return (
    <nav
      className={`lp-dots ${active === "top" ? "hidden" : ""}`}
      aria-label="Page sections"
    >
      {sections.map((s) => (
        <button
          key={s.id}
          type="button"
          className={s.id === active ? "on" : ""}
          aria-label={s.label}
          aria-current={s.id === active ? "true" : undefined}
          onClick={() => scrollTo(s.id)}
        >
          <span className="lp-dot-label">{s.label}</span>
        </button>
      ))}
    </nav>
  );
}

/** What the Pricing section answers, in order. */
const PRICING_FAQ: readonly { q: string; a: string }[] = [
  {
    q: "Is it a subscription?",
    a: `No. You pay ${dollars(PACK_PRICE_CENTS)} once for ${CALLS_PER_PACK} calls, and nothing renews. Buy another ${CALLS_PER_PACK} whenever you need them.`,
  },
  {
    q: "What happens when my calls run out?",
    a: "Cloud AI pauses until you buy more. Your meetings stay in your workspace, and the free plan keeps working on your own computer.",
  },
  {
    q: "Can I analyze the same call again?",
    a: "Yes. Analyzing a call again, or regenerating its notes, doesn't use another call.",
  },
  {
    q: "Can I get a refund?",
    a: "No. Purchases are final, so start on the free plan and buy calls when you know you want them.",
  },
];

/** Free on your own computer, or calls analyzed by Cloud AI. Near the end of the landing. */
function Pricing({ cta, onStart }: { cta: string; onStart?: () => void }) {
  return (
    <section id="pricing" className="lp-sect lp-band soft" aria-labelledby="pricing-title">
      <div className="lp-inner">
        <Reveal className="lp-head">
          <span className="lp-eyebrow">Pricing</span>
          <h2 id="pricing-title" className="lp-h2">
            Want to try it out?
          </h2>
          <p className="lp-p">
            Start free on your own computer. When you'd rather not download anything, let Cloud AI do the work, paid
            per call.
          </p>
        </Reveal>
        <div className="lp-plans">
          <Reveal className="lp-plan">
            <span className="lp-plan-name">Free</span>
            <p className="lp-plan-price">
              <strong>$0</strong>
              <span>always</span>
            </p>
            <p className="lp-plan-lead">
              Everything runs on your computer. The models download once, then work offline.
            </p>
            <ul className="lp-ticks">
              <li>Unlimited calls, transcribed and analyzed on your computer</li>
              <li>Nothing leaves your computer and your workspace</li>
              <li>Best on a recent laptop or desktop</li>
            </ul>
            {onStart && (
              <button type="button" className="btn lp-plan-cta" onClick={onStart}>
                {cta}
              </button>
            )}
          </Reveal>
          <Reveal className="lp-plan featured" delay={120}>
            <span className="lp-plan-name">
              Cloud AI{!BILLING_ENABLED && <span className="lp-soon">Coming soon</span>}
            </span>
            <p className="lp-plan-price">
              <strong>{dollars(PACK_PRICE_CENTS)}</strong>
              <span>for {CALLS_PER_PACK} calls</span>
            </p>
            <p className="lp-plan-lead">
              Every call transcribed, saved and analyzed by Cloud AI. Nothing to download, so it works on any laptop or
              desktop.
            </p>
            <ul className="lp-ticks">
              <li>Summaries, action items and people insights for every call</li>
              <li>Paid once, never renews. Buy {CALLS_PER_PACK} more when you need them</li>
              <li>Analyze a call again at no extra cost</li>
            </ul>
            <a className="btn lp-plan-cta lp-btn-line" href="#/pricing">
              What Cloud AI unlocks
            </a>
          </Reveal>
        </div>
        <dl className="lp-faq">
          {PRICING_FAQ.map((f) => (
            <div key={f.q}>
              <dt>{f.q}</dt>
              <dd>{f.a}</dd>
            </div>
          ))}
        </dl>
        <p className="lp-pricing-links">
          <a href="#/faq">FAQ</a> · <a href="#/refunds">Refund policy</a> · <a href="#/terms">Terms of service</a> ·{" "}
          <a href="#/privacy">Privacy policy</a>
        </p>
      </div>
    </section>
  );
}

/** The in-page sections the top bar links to on the landing. */
const NAV_SECTIONS = [
  { id: "how", label: "How it works" },
  { id: "private", label: "Privacy" },
  { id: "features", label: "Features" },
  { id: "pricing", label: "Pricing" },
] as const;

/** The pages the top bar links to everywhere else. */
const NAV_PAGES = [
  { href: "#/", label: "Home" },
  { href: "#/pricing", label: "Pricing" },
  { href: "#/faq", label: "FAQ" },
  { href: "#/install", label: "Install" },
] as const;

/**
 * The landing page's top bar. `sections`: the in-page links, only on the landing
 * itself; every other page links to the pages instead. Below 960px the links fold
 * into a menu.
 */
export function LandingNav({
  onSignIn,
  sections = true,
}: {
  /** Absent when signed in: the button opens the app instead. */
  onSignIn?: () => void;
  sections?: boolean;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open]);
  const links = sections
    ? NAV_SECTIONS.map((l) => (
        <a
          key={l.id}
          href={`#${l.id}`}
          onClick={(e) => {
            setOpen(false);
            jump(l.id)(e);
          }}
        >
          {l.label}
        </a>
      ))
    : NAV_PAGES.map((l) => (
        <a key={l.href} href={l.href} onClick={() => setOpen(false)}>
          {l.label}
        </a>
      ));
  return (
    <header className={`lp-nav${open ? " menu-open" : ""}`}>
      <div className="lp-inner lp-nav-inner">
        <a className="brand" href="#/" aria-label={`${PRODUCT} home`}>
          <img src="./favicon.svg" alt="" width={26} height={26} />
          <span className="brand-name">{PRODUCT}</span>
        </a>
        <nav className="lp-links" aria-label={sections ? "sections" : "pages"}>
          {links}
        </nav>
        <div className="lp-nav-right">
          <a className="lp-icon-link" href={REPO_URL} target="_blank" rel="noreferrer" aria-label="Sylence on GitHub">
            <GitHubMark size={18} />
          </a>
          {onSignIn ? (
            <button type="button" className="btn small" onClick={onSignIn}>
              Sign in
            </button>
          ) : (
            <a className="btn small primary" href="#/">
              Dashboard
            </a>
          )}
          <button
            type="button"
            className="lp-menu-btn"
            aria-label={open ? "Close menu" : "Open menu"}
            aria-expanded={open}
            aria-controls="lp-menu"
            onClick={() => setOpen((o) => !o)}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
              {open ? (
                <path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              ) : (
                <path d="M4 7h16M4 12h16M4 17h16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              )}
            </svg>
          </button>
        </div>
      </div>
      {open && (
        <nav id="lp-menu" className="lp-menu" aria-label="menu">
          {links}
        </nav>
      )}
    </header>
  );
}

export function LandingFooter() {
  return (
    <footer className="lp-footer">
      <div className="lp-inner lp-footer-inner">
        <div className="brand">
          <img src="./favicon.svg" alt="" width={20} height={20} />
          <span className="brand-name">{PRODUCT}</span>
          <a
            href={CALIMERO_URL}
            target="_blank"
            rel="noreferrer"
            className="lp-built"
          >
            <CalimeroMark size={13} /> Built on Calimero
          </a>
        </div>
        <nav aria-label="links">
          <a href="#/install">Install</a>
          <a href="#/pricing">Pricing</a>
          <a href="#/faq">FAQ</a>
          <a href="#/privacy">Privacy</a>
          <a href="#/terms">Terms</a>
          <a href="#/refunds">Refunds</a>
          <a href={REPO_URL} target="_blank" rel="noreferrer">
            Source
          </a>
          <a href={CALIMERO_URL} target="_blank" rel="noreferrer">
            calimero.network
          </a>
          <a href={CALIMERO_GITHUB} target="_blank" rel="noreferrer">
            GitHub
          </a>
          <a href={CALIMERO_DOCS} target="_blank" rel="noreferrer">
            Docs
          </a>
        </nav>
      </div>
    </footer>
  );
}

/** A signed-out page other than the landing (the install page), in the landing's frame. */
export function LandingPage({
  onSignIn,
  children,
}: {
  onSignIn?: () => void;
  children: ReactNode;
}) {
  return (
    <div className="landing lp-page">
      <LandingNav onSignIn={onSignIn} sections={false} />
      <main className="lp-page-main">{children}</main>
      <LandingFooter />
    </div>
  );
}

/**
 * The front door. Signed out it offers an account; signed in
 * (`onDashboard`) it leads back to the dashboard instead.
 */
export function Landing({
  onSignIn,
  onInstall,
  onDashboard,
}: {
  onSignIn?: () => void;
  onInstall?: () => void;
  onDashboard?: () => void;
}) {
  const install =
    onInstall ??
    (onDashboard ? () => (window.location.hash = "#/install") : undefined);
  // The fleet's node badge floats on every page; a visitor has no node to judge yet.
  useEffect(() => {
    document.body.classList.add("on-landing");
    // One section per screen: the page snaps from section to section.
    document.documentElement.classList.add("lp-snap");
    return () => {
      document.body.classList.remove("on-landing");
      document.documentElement.classList.remove("lp-snap");
    };
  }, []);
  return (
    <div className="landing">
      <section id="top" className="lp-meet lp-sect">
        <MeetHero
          next={() => scrollTo("how")}
          cta={
            <>
              {onDashboard ? (
                <button
                  type="button"
                  className="btn primary"
                  onClick={onDashboard}
                >
                  Open your dashboard
                </button>
              ) : (
                install && (
                  <button
                    type="button"
                    className="btn primary"
                    onClick={install}
                  >
                    Get the extension
                  </button>
                )
              )}
              {/* New visitors start here; "Sign in" stays in the top bar. Both open the
                  passkey panel, which signs in or makes the account. */}
              {onDashboard ? (
                <button type="button" className="btn" onClick={install}>
                  Get the extension
                </button>
              ) : (
                <button
                  type="button"
                  className={install ? "btn" : "btn primary"}
                  onClick={onSignIn}
                >
                  Create an account
                </button>
              )}
            </>
          }
        />
      </section>

      {/* The call is the whole first screen, as if you were already in it; the
          top bar joins below it and sticks from there on. */}
      <LandingNav onSignIn={onDashboard ? undefined : onSignIn} />

      <section id="how" className="lp-sect lp-band dark">
        <div className="lp-inner">
          <Reveal className="lp-head">
            <span className="lp-eyebrow">How it works</span>
            <h2 className="lp-h2">From call to notes in three clicks.</h2>
          </Reveal>
          <ol className="lp-steps">
            {STEPS.map((s, i) => (
              <Reveal key={s.title} as="li" className="lp-step" delay={i * 140}>
                {s.scene}
                <span className="lp-step-n">{i + 1}</span>
                <h3 className="lp-h3">{s.title}</h3>
                <p>{s.body}</p>
              </Reveal>
            ))}
          </ol>
          <Down to="private" label="Next: privacy" dark />
        </div>
      </section>

      <section id="private" className="lp-sect lp-band">
        <div className="lp-inner lp-split">
          <Reveal>
            <span className="lp-eyebrow">Private by design</span>
            <h2 className="lp-h2">Only your team can read it.</h2>
            <p className="lp-p">
              Recording, speech to text and naming all happen inside your
              browser. The audio and the transcript are then saved to your
              workspace, on a Calimero node that runs in a secure enclave:
              sealed hardware that keeps them encrypted, so only your
              workspace&apos;s members can open them. Nobody in between can, us
              and the cloud host included.
            </p>
            <ul className="lp-ticks">
              <li>No bot in the call, nothing to admit</li>
              <li>Audio and transcripts sealed in a secure enclave</li>
              <li>Passkey sign-in, no passwords</li>
            </ul>
          </Reveal>
          <Reveal delay={150}>
            <div
              className="flow"
              role="img"
              aria-label="The call's audio becomes text in your browser; both are sealed in your node's secure enclave."
            >
              <div className="station">
                <span className="station-art bars" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                  <i />
                  <i />
                </span>
                <strong>The call</strong>
                <span>audio</span>
              </div>
              <div className="pipe audio" aria-hidden="true">
                <i />
                <i />
                <i />
              </div>
              <div className="station hot">
                <span className="station-art" aria-hidden="true">
                  <img src="./favicon.svg" alt="" width={26} height={26} />
                </span>
                <strong>Your browser</strong>
                <span>speech → text</span>
              </div>
              <div className="pipe text" aria-hidden="true">
                <i>Aa</i>
                <i>Aa</i>
              </div>
              <div className="station">
                <span className="station-art" aria-hidden="true">
                  <CalimeroMark size={22} />
                </span>
                <strong>Your node</strong>
                <span>secure enclave</span>
              </div>
            </div>
          </Reveal>
        </div>
      </section>

      <section id="features" className="lp-sect lp-band soft">
        <div className="lp-inner">
          <Reveal className="lp-head">
            <span className="lp-eyebrow">What you get</span>
            <h2 className="lp-h2">Notes your team will actually read.</h2>
          </Reveal>
          <div className="bento">
            <Reveal className="tile wide">
              <TileSpeakers />
              <h3 className="lp-h3">Knows who said what</h3>
              <p>
                Names come from the call itself: the tiles, the captions,
                whoever is lit up.
              </p>
            </Reveal>
            <Reveal className="tile" delay={100}>
              <TileCleanup />
              <h3 className="lp-h3">Cleaned up after the call</h3>
              <p>
                A second, slower pass rewrites the transcript once everyone
                hangs up.
              </p>
            </Reveal>
            <Reveal className="tile">
              <TileActions />
              <h3 className="lp-h3">Action items</h3>
              <p>Pulled from what was said, then ticked off by the team.</p>
            </Reveal>
            <Reveal className="tile" delay={100}>
              <TileSearch />
              <h3 className="lp-h3">Search every meeting</h3>
              <p>Find the moment someone said it, across every call.</p>
            </Reveal>
            <Reveal className="tile" delay={200}>
              <TileExport />
              <h3 className="lp-h3">Take it anywhere</h3>
              <p>Download a meeting as Markdown or text.</p>
            </Reveal>
            <Reveal className="tile full ink">
              <div className="stat">
                <span className="stat-n">0</span>
                <span className="stat-unit">
                  people outside your team can read it
                </span>
              </div>
              <p>
                Whisper runs on your laptop&apos;s GPU through WebGPU, then the
                recording and transcript are sealed in your workspace&apos;s
                secure enclave.
              </p>
            </Reveal>
          </div>
        </div>
      </section>

      <section id="replay" className="lp-sect lp-band">
        <div className="lp-inner lp-split replay-split">
          <Reveal>
            <ReplayDemo />
          </Reveal>
          <Reveal delay={150}>
            <span className="lp-eyebrow">Replay and people</span>
            <h2 className="lp-h2">Play it back. See who drove it.</h2>
            <p className="lp-p">
              Upload a recording and {PRODUCT} tells the voices apart, writes
              the transcript and keeps the audio with it. Play it back and the
              line being said lights up; then see how each person talked and
              what they took on.
            </p>
            <ul className="lp-ticks">
              <li>Upload an mp3, m4a, wav or mp4 recording</li>
              <li>Click any line or search hit to hear it</li>
              <li>Talk time, turns and questions per person</li>
              <li>Tone, key points and to-dos for each person</li>
              <li>Rename &ldquo;Speaker 2&rdquo; to John for the whole team</li>
            </ul>
          </Reveal>
        </div>
      </section>

      <section id="open" className="lp-sect lp-band dark">
        <div className="lp-inner lp-split">
          <Reveal>
            <span className="lp-eyebrow">Built on Calimero</span>
            <h2 className="lp-h2">Open source, on infrastructure you own.</h2>
            <p className="lp-p">
              The extension, the page and the workspace logic are open on
              GitHub. {PRODUCT} runs on Calimero, a framework for private,
              peer-to-peer apps where your data lives on nodes you control.
            </p>
          </Reveal>
          <Reveal delay={120}>
            <ul className="lp-rows">
              <li>
                <a href={REPO_URL} target="_blank" rel="noreferrer">
                  <GitHubMark size={20} />
                  <span>
                    <strong>Sylence source</strong>
                    <em>calimero-network/apps</em>
                  </span>
                  <Arrow />
                </a>
              </li>
              <li>
                <a href={CALIMERO_URL} target="_blank" rel="noreferrer">
                  <CalimeroMark size={20} />
                  <span>
                    <strong>Calimero</strong>
                    <em>calimero.network</em>
                  </span>
                  <Arrow />
                </a>
              </li>
              <li>
                <a href={CALIMERO_GITHUB} target="_blank" rel="noreferrer">
                  <GitHubMark size={20} />
                  <span>
                    <strong>Calimero on GitHub</strong>
                    <em>github.com/calimero-network</em>
                  </span>
                  <Arrow />
                </a>
              </li>
            </ul>
          </Reveal>
        </div>
      </section>

      <Pricing cta={onDashboard ? "Open your dashboard" : "Start free"} onStart={onDashboard ?? onSignIn} />

      <section id="get" className="lp-sect lp-last">
        <div className="lp-band coral lp-final-band">
          <div className="lp-inner lp-final">
            <h2 className="lp-h2">Record your next call with {PRODUCT}.</h2>
            <div className="lp-cta">
              {install && (
                <button
                  type="button"
                  className="btn large lp-btn-ink"
                  onClick={install}
                >
                  Get the extension
                </button>
              )}
              <button
                type="button"
                className="btn large lp-btn-line"
                onClick={onDashboard ?? onSignIn}
              >
                {onDashboard ? "Open your dashboard" : "Create an account"}
              </button>
            </div>
            <Available />
          </div>
        </div>

        <LandingFooter />
      </section>

      <SectionDots />
    </div>
  );
}
