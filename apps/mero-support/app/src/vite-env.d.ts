/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** The host websites load the widget from, when the node serves the console (src/desk/embed.ts). */
  readonly VITE_SUPPORT_WIDGET_ORIGIN?: string;
}
