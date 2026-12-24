import { appUrl, FEED_PACKAGE } from "@calimero-apps/connect";

/** Where Hyperfeed opens: its sign-in, or your feed. `VITE_HYPERFEED_APP_URL`, else where Calimero Cloud serves it. */
export const APP_URL: string = import.meta.env.VITE_HYPERFEED_APP_URL || appUrl(FEED_PACKAGE);
