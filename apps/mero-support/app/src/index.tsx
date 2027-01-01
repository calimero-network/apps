// The fleet's shared light-glass look; first, so the app's own CSS maps onto it.
import '@calimero-apps/glass/hyperfeed.css';
import '@calimero-apps/workspace/workspace.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import '@calimero-network/mero-design/styles.css';
import './index.css';
import App from './App';
import { ConsentPopupReturn } from '@calimero-network/mero-react';
import { nodeBasename } from '@calimero-apps/node-served';
import { DEVSERVER } from './config';
import { invites } from './workspaces';
import { themeChoice } from './theme';
import { installConsentDefaults } from './orgConsent';

// index.html already put the saved theme on <html> before the first paint;
// this re-applies it in case that script could not run.
themeChoice.apply(themeChoice.stored());

if (!DEVSERVER) {
  // Organization-wide changes on a session bound to this frontend go to the
  // node's consent page, after the app's own "Approve on your node" dialog.
  installConsentDefaults();
  // Before React mounts: a person opening an invitation link is usually not
  // signed in yet, and the token has to survive the passkey sign-up.
  invites.capture(window.location, { basename: nodeBasename(new URL(window.location.href), '/') });
}

const root = ReactDOM.createRoot(document.getElementById('root') as HTMLElement);
root.render(
  <React.StrictMode>
    {DEVSERVER ? (
      <App />
    ) : (
      <ConsentPopupReturn>
        <App />
      </ConsentPopupReturn>
    )}
  </React.StrictMode>,
);
