// The fleet's shared light-glass look, first, so the app's own tokens map onto it.
import '@calimero-apps/glass/hyperfeed.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';

import './index.css';
import { ConsentPopupReturn } from '@calimero-network/mero-react';
import { captureFeedConnect, captureHashPath } from '@calimero-apps/connect';
import App from './App';
import { CalimeroProvider } from './calimero';
import { basename } from './lib/basename';
import { captureInvite, migrateLegacyInvite } from './lib/inviteLink';
import { registerServiceWorker } from '@calimero-apps/install';

// Installable as an app (Chrome, Edge); not in dev and not on a node.
registerServiceWorker();

// A secret the phone apps shared (`#/share?…`).
captureHashPath('/share', basename());
// Before React mounts: a person opening an invitation link is usually not
// signed in yet, and the token has to survive the passkey sign-up.
// An invite an earlier build stored under its own keys moves over first, so a
// fresh link wins.
migrateLegacyInvite();
captureInvite();
// Opened by Hyperfeed to connect a feed (`#connect-feed`), kept through a sign-in too.
captureFeedConnect();

const root = ReactDOM.createRoot(
  document.getElementById('root') as HTMLElement,
);
root.render(
  <React.StrictMode>
    <CalimeroProvider>
      <ConsentPopupReturn>
        <BrowserRouter basename={basename()}>
          <App />
        </BrowserRouter>
      </ConsentPopupReturn>
    </CalimeroProvider>
  </React.StrictMode>,
);
