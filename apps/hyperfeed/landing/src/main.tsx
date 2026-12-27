import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@calimero-apps/glass/fonts.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "../../app/src/index.css";
import { Site } from "./Site";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Site />
  </StrictMode>,
);
