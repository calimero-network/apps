// The fleet's shared light-glass look; first, so the app's own CSS maps onto it.
import '@calimero-apps/glass/hyperfeed.css';
import React, { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { captureFeedConnect } from '@calimero-apps/connect';
import { ConsentPopupReturn } from '@calimero-network/mero-react';
import App from './App';
import { captureInvite } from './lib/invites';
import { registerServiceWorker } from "@calimero-apps/install";
import { themeChoice } from './theme';

// index.html already applied this before the first paint; again here in case
// that script could not run.
themeChoice.apply(themeChoice.stored());

// Installable as an app (Chrome, Edge); not in dev and not on a node.
registerServiceWorker();

const AppWrapper = import.meta.env.DEV ? StrictMode : React.Fragment;

// Before React mounts: a person opening an invitation link is usually not
// signed in yet, and the token has to survive the passkey sign-up.
captureInvite();
// Opened by Hyperfeed to connect a feed (`#connect-feed`), kept through a sign-in too.
captureFeedConnect();

// The session (merod local in dev, the Calimero Cloud cluster in production,
// see `@calimero-apps/connect`) is set up by `SessionProvider` inside `App`.
createRoot(document.getElementById('root')!).render(
  <AppWrapper>
    <ConsentPopupReturn>
      <App />
    </ConsentPopupReturn>
  </AppWrapper>,
);
