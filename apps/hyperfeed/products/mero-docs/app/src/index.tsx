// The fleet's shared light-glass look; first, so the app's own CSS maps onto it.
import '@calimero-apps/glass/hyperfeed.css';
import React, { StrictMode } from 'react';
import ReactDOM from 'react-dom/client';
import '@calimero-network/mero-design/styles.css';
import './index.css';
import App from './App';
import { captureFeedConnect, captureHashPath, captureOpenAt } from '@calimero-apps/connect';
import { ConsentPopupReturn } from '@calimero-network/mero-react';
import { captureInvite } from '@/hooks/useNamespaceInvitation';
import { nodeBasename } from '@/lib/servedByNode';
import { registerServiceWorker } from "@calimero-apps/install";

// Installable as an app (Chrome, Edge); not in dev and not on a node.
registerServiceWorker();

// A document link the phone apps shared (`#/app/…`).
captureHashPath('/app/', nodeBasename());
// Before React mounts: a person opening an invitation link is usually not
// signed in yet, and the token has to survive the passkey sign-in.
// InvitationPrompt (App.tsx) asks before anything is redeemed.
captureInvite();
// Opened by Hyperfeed to connect a feed (`#connect-feed`), kept through a sign-in too.
captureFeedConnect();
// Opened by Hyperfeed at a document (`?open=`), kept through a sign-in too.
captureOpenAt();

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <ConsentPopupReturn>
      <App />
    </ConsentPopupReturn>
  </StrictMode>,
);
