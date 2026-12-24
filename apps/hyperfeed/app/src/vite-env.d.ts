/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Development only: where the other apps' pages are, `{ "<package>": "<origin>" }`. A cluster serves each on its own. */
  readonly VITE_CALIMERO_APP_ORIGINS?: string;
  /** Hyperfeed's site, linked from the sign-in. Default `https://hyperfeed.me/`. */
  readonly VITE_HYPERFEED_SITE_URL?: string;
  /** Read by the site (`../landing`): where the app opens. */
  readonly VITE_HYPERFEED_APP_URL?: string;
}
