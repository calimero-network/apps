// The fleet's shared light-glass look; first, so the app's own CSS maps onto it.
import '@calimero-apps/glass/hyperfeed.css';
import '@calimero-apps/workspace/workspace.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import '@calimero-network/mero-design/styles.css';
import './index.css';
import App from './App';
import { captureFeedConnect, captureFormsConnect, captureOpenAt } from '@calimero-apps/connect';
import { ConsentPopupReturn } from '@calimero-network/mero-react';
import { THEME } from './config';
import { nodeBasename } from '@calimero-apps/node-served';
import { invites, migrateLegacyInvite } from './workspaces';
import { themeChoice } from './theme';
import { registerServiceWorker } from "@calimero-apps/install";
import { installConsentDefaults } from './orgConsent';

// Installable as an app (Chrome, Edge); not in dev and not on a node.
registerServiceWorker();

// Organization-wide changes on a session bound to this frontend go to the
// node's consent page, after the app's own "Approve on your node" dialog.
installConsentDefaults();

// index.html already put the saved theme on <html> before the first paint;
// this re-applies it in case that inline script could not run.
themeChoice.apply(themeChoice.stored());

// Before React mounts: a person opening an invitation link is usually not
// signed in yet, and the token has to survive the passkey sign-up.
// An invite an earlier build stored under its own keys moves over first, so a
// fresh link wins.
migrateLegacyInvite();
// Opened by Hyperfeed to connect a feed (`#connect-feed`), kept through a sign-in too.
captureFeedConnect();
// Or at one row's place (`?open=&item=`), kept through a sign-in the same way.
captureOpenAt();
// Or by Hyperfeed Forms, to turn a form's responses into deals (`#connect-forms`).
captureFormsConnect();
invites.capture(window.location, { basename: nodeBasename(new URL(window.location.href), '/') });

// Inject theme tokens as CSS vars so components can read them via
// `var(--color-primary)` / `var(--color-accent)` regardless of selector scope.
{
  const root = document.documentElement;
  root.style.setProperty('--color-primary', THEME.primaryColor);
  root.style.setProperty('--color-accent', THEME.accentColor);
  root.dataset.style = THEME.style;
}

const root = ReactDOM.createRoot(
  document.getElementById('root') as HTMLElement,
);
root.render(
  <React.StrictMode>
    <ConsentPopupReturn>
      <App />
    </ConsentPopupReturn>
  </React.StrictMode>,
);
