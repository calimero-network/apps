import "./styles/normalize.css";
// The fleet's shared light-glass look. First, so this app's own stylesheets
// (styles/theme.css maps its tokens onto these) override it, never the reverse.
import "@calimero-apps/glass/hyperfeed.css";
import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { captureFeedConnect, captureOpenAt } from "@calimero-apps/connect";
import { nodeBasename } from "@calimero-apps/node-served";
import { ConsentPopupReturn } from "@calimero-network/mero-react";
import "@calimero-network/mero-design/styles.css";

import App from "./App";
import { SessionProvider } from "./api/sessionContext";
import { captureInvite } from "./api/teams";
import "./styles/theme.css";
import "./index.module.scss";
import { Provider as StoreProvider } from "react-redux";
import { store } from "./store/store";
import { ModalProvider } from "./providers/ModalProvider";
import { PopupProvider } from "./providers/PopupProvider";
import { ThemeProvider } from "./providers/ThemeProvider";
import { registerServiceWorker } from "@calimero-apps/install";

// Installable as an app (Chrome, Edge); not in dev and not on a node.
registerServiceWorker();

// Before React mounts: a person opening an invitation link (`?invite=`) is
// usually not signed in yet, and the token has to survive the passkey sign-up.
captureInvite();
// Opened by Hyperfeed to connect a feed (`#connect-feed`), kept through a sign-in too.
captureFeedConnect();
// Or at one row's place (`?open=&item=`), kept through a sign-in the same way.
captureOpenAt();

const root = ReactDOM.createRoot(document.getElementById("root") as HTMLElement);
root.render(
  <React.StrictMode>
    {/* Local nodes in dev (`pnpm dev:local mero-calendar`), the Calimero Cloud
        cluster in a production build; see @calimero-apps/connect. */}
    <SessionProvider>
      <ThemeProvider>
        <StoreProvider store={store}>
          <ModalProvider>
            <PopupProvider>
              {/* The cluster serves the bundled frontend under its own path. */}
              <ConsentPopupReturn>
                <BrowserRouter basename={nodeBasename(new URL(window.location.href), "/")}>
                  <App />
                </BrowserRouter>
              </ConsentPopupReturn>
            </PopupProvider>
          </ModalProvider>
        </StoreProvider>
      </ThemeProvider>
    </SessionProvider>
  </React.StrictMode>,
);
