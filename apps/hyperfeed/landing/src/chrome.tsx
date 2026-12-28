import { type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useTheme } from "../../app/src/theme";
import { APP_URL } from "./appUrl";
import { appLook } from "../../app/src/apps";
import { BrandLockup } from "../../app/src/brand";

export const GITHUB = "https://github.com/calimero-network/apps/tree/main/apps/hyperfeed";

/** An app's own icon, as the feed shows it. */
export function Icon({ app, children }: { app: string; children?: ReactNode }) {
  const look = appLook(app);
  return (
    <span className="hl-ic" aria-hidden="true">
      {look.icon ? <img src={look.icon} alt="" /> : null}
      {children}
    </span>
  );
}

/** The connect dialog every "Open your feed" button opens. */
function ThemeButton() {
  const [theme, toggle] = useTheme();
  return (
    <button type="button" className="hl-icon" aria-label={theme === "dark" ? "Use light theme" : "Use dark theme"} onClick={toggle}>
      {theme === "dark" ? (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
        </svg>
      ) : (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
        </svg>
      )}
    </button>
  );
}

/** A page of the site: the header, the content and the footer. */
export function LandingShell({ page, children }: { page: "home" | "apps" | "docs"; children: ReactNode }) {
  return (
    <div className="hl">
      <header className="hl-header">
        <div className="hl-wrap">
          <nav className="hl-nav hl-glass" aria-label="Main">
            <Link to="/" className="hl-brand" aria-label="Hyperfeed, powered by Calimero">
              <BrandLockup size={26} />
            </Link>
            <div className="hl-links">
              <a className="hl-link" href={page === "home" ? "#why" : `/#why`}>
                Why
              </a>
              <a className="hl-link" href={page === "home" ? "#features" : `/#features`}>
                Features
              </a>
              <a className="hl-link" href={page === "home" ? "#private" : `/#private`}>
                Privacy
              </a>
              <Link className="hl-link" to="/apps" aria-current={page === "apps" ? "page" : undefined}>
                Apps
              </Link>
              <Link className="hl-link" to="/docs" aria-current={page === "docs" ? "page" : undefined}>
                Docs
              </Link>
            </div>
            <div className="hl-nav-end">
              <ThemeButton />
              <Link className="hl-btn hl-btn-ghost hl-btn-sm" to="/demo">
                Try the demo
              </Link>
              <a className="hl-btn hl-btn-primary hl-btn-sm" href={APP_URL}>
                Open your feed
              </a>
            </div>
          </nav>
        </div>
      </header>
      <main>{children}</main>
      <footer className="hl-footer">
        <div className="hl-wrap hl-footer-row">
          <span className="hl-footer-name">
            <BrandLockup size={22} />
          </span>
          <span className="hl-muted">Open source, Apache-2.0</span>
          <span className="hl-footer-links">
            <Link to="/apps">Apps</Link>
            <Link to="/docs">Docs</Link>
            <Link to="/demo">Demo</Link>
            <a href={GITHUB} target="_blank" rel="noreferrer">
              GitHub
            </a>
            <a href="https://calimero.network" target="_blank" rel="noreferrer">
              calimero.network
            </a>
          </span>
        </div>
      </footer>
    </div>
  );
}
