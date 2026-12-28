import { hyperfeedOrigin } from "@calimero-apps/connect";
import { Link, Navigate, useParams } from "react-router-dom";
import "./landing.css";
import { appBySlug, APPS, type AppCopy } from "./apps.data";
import { Icon, LandingShell } from "./chrome";
import { useHead } from "./heads";
import calendar from "./media/calendar.jpg";
import chatClip from "./media/chat.webm";
import chatPoster from "./media/chat-poster.jpg";
import crm from "./media/crm.jpg";
import designClip from "./media/design.webm";
import designPoster from "./media/design-poster.jpg";
import docs from "./media/docs.jpg";
import forms from "./media/forms.jpg";
import issues from "./media/issues.jpg";
import pass from "./media/pass.jpg";
import sheetsClip from "./media/sheets.webm";
import sheetsPoster from "./media/sheets-poster.jpg";
import sign from "./media/sign.jpg";
import support from "./media/support.jpg";

/** The real app, recorded or photographed (e2e/cross-app/landing-media.record.ts). */
const MEDIA: Record<string, { image: string; clip?: string }> = {
  chat: { image: chatPoster, clip: chatClip },
  sheets: { image: sheetsPoster, clip: sheetsClip },
  design: { image: designPoster, clip: designClip },
  crm: { image: crm },
  calendar: { image: calendar },
  docs: { image: docs },
  issues: { image: issues },
  sign: { image: sign },
  forms: { image: forms },
  pass: { image: pass },
  support: { image: support },
};

/** Where the app itself opens: its own address, which signs people in by way of Hyperfeed. */
const appUrl = (app: AppCopy) => `${hyperfeedOrigin(app.package)}/`;

/** Every app, each with the way to its own page. */
export function AppsPage() {
  useHead("/apps");
  return (
    <LandingShell page="apps">
      <section className="hl-wrap hl-section">
        <div className="hl-head">
          <h1 className="hl-h1">
            Every app your team needs, <span className="hl-grad">one account.</span>
          </h1>
          <p className="hl-lead">Use one or use them all. Sign in once, and what needs you comes to one feed.</p>
        </div>
        <AppCards />
      </section>
    </LandingShell>
  );
}

function AppCards({ except }: { except?: string }) {
  return (
    <ul className="hl-app-cards">
      {APPS.filter((a) => a.slug !== except).map((app) => (
        <li key={app.slug}>
          <Link className="hl-app-card hl-glass" to={`/apps/${app.slug}`}>
            <Icon app={app.slug} />
            <span>
              <strong>{app.name}</strong>
              <span className="hl-muted">{app.summary}</span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** One app's landing page. */
export function AppPage() {
  const app = appBySlug(useParams().slug);
  return app ? <AppLanding key={app.slug} app={app} /> : <Navigate to="/apps" replace />;
}

function AppLanding({ app }: { app: AppCopy }) {
  useHead(`/apps/${app.slug}`);
  const { image, clip } = MEDIA[app.slug]!;
  const open = (
    <a className="hl-btn hl-btn-primary" href={appUrl(app)}>
      Open {app.name}
    </a>
  );
  return (
    <LandingShell page="apps">
      <section className="hl-wrap" aria-labelledby="hl-title">
        <div className="hl-hero">
          <span className="hl-app-name">
            <Icon app={app.slug} />
            Hyperfeed {app.name}
          </span>
          <h1 id="hl-title" className="hl-h1">
            {app.headline}
          </h1>
          <p className="hl-lead">{app.lead}</p>
          <div className="hl-ctas">
            {open}
            <Link className="hl-btn hl-btn-ghost" to="/apps">
              See every app
            </Link>
          </div>
        </div>
        <div className="hl-shot hl-glass">
          {clip ? (
            <video src={clip} poster={image} controls muted loop playsInline preload="none" aria-label={app.picture} />
          ) : (
            <img src={image} alt={app.picture} width={1920} height={1200} />
          )}
        </div>
      </section>

      <section className="hl-wrap hl-section" aria-label={`What ${app.name} does`}>
        <div className="hl-app-features">
          {app.features.map((f) => (
            <div key={f.title} className="hl-ai-card hl-glass">
              <h2 className="hl-h3">{f.title}</h2>
              <p>{f.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="hl-wrap hl-section hl-section-tight">
        <div className="hl-app-two">
          <div>
            <h2 className="hl-h2 hl-h2-md">How to start</h2>
            <ol className="hl-doc-steps">
              {app.steps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
          </div>
          <div>
            <h2 className="hl-h2 hl-h2-md">{app.feed ? "Part of your feed, and private" : "Private to your team"}</h2>
            <ul className="hl-ticks">
              {app.feed && <li>{app.feed}</li>}
              <li>{app.privacy}</li>
              <li>Your data is sealed while it is stored and while it is used. Your browser checks what each server runs before it sends anything.</li>
            </ul>
          </div>
        </div>
      </section>

      <section className="hl-wrap hl-section hl-section-tight">
        <div className="hl-closing hl-glass">
          <Icon app={app.slug} />
          <h2 className="hl-h2">Start with {app.name}.</h2>
          <p className="hl-lead">The same account opens every other app.</p>
          <div className="hl-ctas">{open}</div>
        </div>
      </section>

      <section className="hl-wrap hl-section hl-section-tight">
        <div className="hl-head">
          <h2 className="hl-h2 hl-h2-md">Works with the rest</h2>
        </div>
        <AppCards except={app.slug} />
      </section>
    </LandingShell>
  );
}
