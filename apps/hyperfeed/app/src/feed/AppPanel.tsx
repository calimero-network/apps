

/**
 * What the panel lets the app inside it do. Above all, reach your node: the
 * app talks to it on localhost or your network, and Chrome blocks that from
 * a cross-origin frame unless the page around it passes its own permission
 * on (Local Network Access). Without it the app's login fails with "Failed to
 * connect", though the same app works in a tab of its own. Chrome named the
 * permission `local-network-access`, then split it into `local-network` and
 * `loopback-network`; a browser ignores the names it does not know.
 */
const APP_PANEL_ALLOW = "local-network-access; local-network; loopback-network; clipboard-read; clipboard-write";

/** An app, open beside the feed, at the row it was opened from. */
export function AppPanel({ url, title, onClose }: { url: string; title: string; onClose: () => void }) {
  return (
    <aside className="app-panel" aria-label={title}>
      <header className="app-panel-head">
        <strong>{title}</strong>
        <a className="link small" href={url} target="_blank" rel="noopener noreferrer" onClick={onClose}>
          Open in a tab
        </a>
        <button type="button" className="icon-button" aria-label="Close" onClick={onClose}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </header>
      <iframe title={title} src={url} className="app-panel-frame" allow={APP_PANEL_ALLOW} />
    </aside>
  );
}
