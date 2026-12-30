import "@calimero-apps/glass/hyperfeed.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { captureEmbed, captureFeedConnect, dropTicket } from "@calimero-apps/connect";
import { ConsentPopupReturn } from "@calimero-network/mero-react";
import App from "./App";
import { captureInvite } from "./utils/inviteLink";
import { captureConsentReturn } from "./api/consent";
import "./index.css";
import { registerServiceWorker } from "@calimero-apps/install";

// Installable as an app (Chrome, Edge); not in dev and not on a node.
registerServiceWorker();

// Before React mounts: a person opening an invitation link is usually not
// signed in yet, and the token has to survive the passkey sign-up
// (`components/InvitationPrompt` asks before joining).
captureInvite();
// Likewise a return from the node's consent page (`api/consent.ts`): the root
// sends a signed-in visitor on, dropping the parameters it carries.
captureConsentReturn();
// Opened by Hyperfeed to connect a feed (`#connect-feed`), kept through a sign-in too.
captureFeedConnect();
// Opened by a Hyperfeed Docs document to pick a board (`#show-in-docs`), likewise.
captureEmbed();
// A copied link that a document shows (`#show-ticket=`): only the board matters here.
dropTicket();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ConsentPopupReturn>
      <App />
    </ConsentPopupReturn>
  </StrictMode>,
);
