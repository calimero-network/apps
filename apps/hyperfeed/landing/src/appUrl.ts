import { FEED_PACKAGE, hyperfeedOrigin } from "@calimero-apps/connect";

/** Where Hyperfeed opens: its sign-in, or your feed. `VITE_HYPERFEED_APP_URL`, else its own address, `https://app.hyperfeed.me/`. */
export const APP_URL: string = import.meta.env.VITE_HYPERFEED_APP_URL || `${hyperfeedOrigin(FEED_PACKAGE)}/`;
