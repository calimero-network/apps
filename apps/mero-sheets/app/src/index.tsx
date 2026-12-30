// The fleet's shared light-glass look. First, so this app's own stylesheet
// (index.css maps its tokens onto these) overrides it, never the reverse.
import '@calimero-apps/glass/hyperfeed.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import '@calimero-network/mero-design/styles.css';
import './index.css';
import { ConsentPopupReturn } from '@calimero-network/mero-react';
import { captureEmbed, captureFeedConnect, captureOpenAt, dropTicket } from '@calimero-apps/connect';
import App from './App';
import { THEME } from './config';
import { captureInvite } from './lib/workspaces';
import { setupConsent } from './lib/orgConsent';
import { applyTheme, getStoredTheme } from './theme';
import { registerServiceWorker } from "@calimero-apps/install";

// Installable as an app (Chrome, Edge); not in dev and not on a node.
registerServiceWorker();

// Apply the saved light/dark theme before first paint (avoids a flash).
applyTheme(getStoredTheme());

// Before React mounts: a person opening an invitation link (`?invite=`) is
// usually not signed in yet, and the token has to survive the passkey sign-up.
// `InvitationPrompt` asks before joining.
captureInvite();
// Opened by Hyperfeed to connect a feed (`#connect-feed`), kept through a sign-in too.
captureFeedConnect();
// Opened by a Hyperfeed Docs document to pick a range (`#show-in-docs`), likewise.
captureEmbed();
// A copied link that a document shows (`#show-ticket=`): only the place matters here.
dropTicket();
// Opened by Hyperfeed at a cell (`?open=`), kept through a sign-in too.
captureOpenAt();

// Organization-wide changes from this frontend go through the node's consent
// page: the shared handoff dialog first, and back to the app page after.
setupConsent();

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
