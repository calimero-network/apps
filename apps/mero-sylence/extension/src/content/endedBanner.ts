/**
 * The question Sylence asks in the call tab once the call looks over: still
 * recording, stop and save, or keep recording. It shows even where the
 * system's notifications are off. Built with DOM calls only (no HTML strings),
 * in a shadow root so the page's styles leave it alone.
 */
const HOST_ID = "sylence-call-ended";

export function showEndedBanner(doc: Document, answer: (stop: boolean) => void): void {
  if (doc.getElementById(HOST_ID)) return;
  const host = doc.createElement("div");
  host.id = HOST_ID;
  const root = host.attachShadow({ mode: "open" });
  const style = doc.createElement("style");
  style.textContent = `
    .bar { position: fixed; z-index: 2147483647; left: 50%; top: 16px; transform: translateX(-50%);
      display: flex; align-items: center; gap: 12px; padding: 12px 14px 12px 16px; border-radius: 12px;
      background: #111113; color: #fff; font: 500 14px/1.4 system-ui, -apple-system, sans-serif;
      box-shadow: 0 8px 28px rgba(0,0,0,.28); max-width: calc(100vw - 32px); }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #ef4444; flex: none; }
    button { font: inherit; border-radius: 8px; padding: 6px 12px; cursor: pointer; border: 1px solid transparent; }
    .stop { background: #fff; color: #111113; }
    .keep { background: transparent; color: #fff; border-color: rgba(255,255,255,.35); }
  `;
  const bar = doc.createElement("div");
  bar.className = "bar";
  bar.setAttribute("role", "alert");
  const dot = doc.createElement("span");
  dot.className = "dot";
  const text = doc.createElement("span");
  text.textContent = "The call seems to have ended. Sylence is still recording.";
  const stop = doc.createElement("button");
  stop.className = "stop";
  stop.textContent = "Stop and save";
  const keep = doc.createElement("button");
  keep.className = "keep";
  keep.textContent = "Keep recording";
  stop.addEventListener("click", () => {
    hideEndedBanner(doc);
    answer(true);
  });
  keep.addEventListener("click", () => {
    hideEndedBanner(doc);
    answer(false);
  });
  bar.append(dot, text, stop, keep);
  root.append(style, bar);
  (doc.body ?? doc.documentElement).append(host);
}

export function hideEndedBanner(doc: Document): void {
  doc.getElementById(HOST_ID)?.remove();
}
