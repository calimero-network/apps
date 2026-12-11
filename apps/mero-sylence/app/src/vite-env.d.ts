/// <reference types="vite/client" />

/** The browser extension's version (extensionDownload.ts). */
declare const __EXTENSION_VERSION__: string;
declare const __EXTENSION_ZIP__: string;

interface ImportMetaEnv {
  /** Cloud AI credits on ("1"/"true"); off by default (lib/billing.ts). */
  readonly VITE_SYLENCE_BILLING?: string;
  /** MOCK: billing kept in this browser, for tests and pages without a node (lib/billing.ts). */
  readonly VITE_SYLENCE_BILLING_MOCK?: string;
}
