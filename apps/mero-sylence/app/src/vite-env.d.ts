/// <reference types="vite/client" />

/** The browser extension's version (extensionDownload.ts). */
declare const __EXTENSION_VERSION__: string;
declare const __EXTENSION_ZIP__: string;

interface ImportMetaEnv {
  /** Cloud AI credits on ("1"/"true"); off by default (lib/billing.ts). */
  readonly VITE_SYLENCE_BILLING?: string;
  /** Calimero Cloud's app billing API; empty: the in-browser preview (mock). */
  readonly VITE_SYLENCE_BILLING_API?: string;
}
