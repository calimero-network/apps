/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Development only: where the other apps' pages are, `{ "<package>": "<origin>" }`. A cluster serves each on its own. */
  readonly VITE_CALIMERO_APP_ORIGINS?: string;
}
