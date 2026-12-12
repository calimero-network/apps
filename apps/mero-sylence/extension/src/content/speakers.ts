/**
 * Runs in the call tab while Sylence records it (injected by the service
 * worker on Record, through the popup's activeTab grant): reads who is talking
 * a few times a second (`lib/speakers.ts`) and tells the service worker when
 * it changes. It reads names only; no audio, video or chat leaves the page.
 */
import { detectPlatform } from "../lib/platform";
import { EndWatch, callEnded } from "../lib/callEnded";
import { hideEndedBanner, showEndedBanner } from "./endedBanner";
import { meetSelfProbe, newReaderState, readSpeakers, type SpeakerSample } from "../lib/speakers";

declare global {
  interface Window {
    __sylenceSpeakers?: { stop: () => void };
  }
}

const SAMPLE_MS = 250;
const HEARTBEAT_MS = 10_000;
/** How long the reader looks for the recorder's name before logging what it saw instead. */
const PROBE_AFTER_MS = 8_000;

/** Starts reading; `href` is the call's address (tests pass one, the page uses its own). */
export function start(href: string = location.href): { stop: () => void } {
  const platform = detectPlatform(href);
  const state = newReaderState();

  let last = "";
  let lastSent = 0;
  let lastRead = 0;
  const send = (s: SpeakerSample, now: number) =>
    chrome.runtime
      .sendMessage({ source: "speakers", type: "speakers", at: now, platform, hidden: document.hidden, ...s })
      .catch(() => stop());

  // Said once per ended screen: the service worker then asks whether to stop,
  // and this page asks too (a banner), as the system's notifications may be off.
  let ended = false;
  let lastEndCheck = 0;
  const watch = new EndWatch();
  const answer = (stopIt: boolean) =>
    void chrome.runtime.sendMessage({ source: "speakers", type: stopIt ? "stopAsked" : "keepAsked", at: Date.now(), platform }).catch(() => undefined);
  const checkEnded = (now: number) => {
    if (now - lastEndCheck < 1_000) return;
    lastEndCheck = now;
    let over = false;
    try {
      const tiles = platform === "meet" ? document.querySelectorAll("[data-participant-id]").length : 1;
      over = watch.update(now, tiles, callEnded(document, location.href));
    } catch {
      return;
    }
    if (over && !ended) {
      void chrome.runtime.sendMessage({ source: "speakers", type: "ended", at: now, platform }).catch(() => undefined);
      showEndedBanner(document, answer);
    }
    if (!over && ended) hideEndedBanner(document);
    ended = over;
  };

  const startedAt = Date.now();
  let probed = false;
  const tick = () => {
    const now = Date.now();
    lastRead = now;
    checkEnded(now);
    let sample: SpeakerSample;
    try {
      sample = readSpeakers(document, platform, state, now);
    } catch {
      return;
    }
    const key = JSON.stringify([sample.speaking, sample.participants, sample.self, sample.account ?? null, sample.selfVia ?? null, document.hidden]);
    if (key !== last || now - lastSent >= HEARTBEAT_MS) {
      last = key;
      lastSent = now;
      void send(sample, now);
    }
    // Nothing on the page names the recorder: say once what the reader saw,
    // for the developer log (names and markers only, never what is said).
    if (platform === "meet" && window === window.top && !sample.self && !sample.account && !probed && now - startedAt >= PROBE_AFTER_MS) {
      probed = true;
      let probe: string;
      try {
        probe = meetSelfProbe(document);
      } catch (e) {
        probe = `probe failed: ${String(e).slice(0, 100)}`;
      }
      void chrome.runtime.sendMessage({ source: "speakers", type: "selfProbe", at: now, platform, probe }).catch(() => undefined);
    }
  };

  // Chrome slows a background tab's timers to once a second or less, and the
  // Meet tab is in the background whenever the person presents another tab or
  // window. The page still changes as people talk, so its changes read it too.
  const observer = new MutationObserver((records) => {
    const now = Date.now();
    if (platform === "meet") for (const r of records) state.activity.record(r.target, now);
    if (now - lastRead >= SAMPLE_MS) tick();
  });
  observer.observe(document.documentElement, {
    subtree: true,
    attributes: true,
    attributeFilter: ["class", "style", "aria-label", "data-is-speaking"],
    childList: true,
    characterData: true,
  });

  const timer = window.setInterval(tick, SAMPLE_MS);
  // Read at once: on the "Ready to join?" screen, Google's account button is
  // there now and gone when the call starts.
  tick();
  const onVisibility = () => tick();
  document.addEventListener("visibilitychange", onVisibility);

  const onMessage = (m: unknown) => {
    if ((m as { target?: string; type?: string })?.target === "speakers" && (m as { type?: string }).type === "stop") stop();
  };
  chrome.runtime.onMessage.addListener(onMessage);

  function stop() {
    hideEndedBanner(document);
    window.clearInterval(timer);
    observer.disconnect();
    document.removeEventListener("visibilitychange", onVisibility);
    try {
      chrome.runtime.onMessage.removeListener(onMessage);
    } catch {
      // The extension was reloaded: nothing to remove.
    }
    delete window.__sylenceSpeakers;
  }
  return { stop };
}

window.__sylenceSpeakers?.stop();
window.__sylenceSpeakers = start();
