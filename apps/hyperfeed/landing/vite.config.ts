// `defineConfig` from `vitest/config`: the `test` block below.
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { join } from "node:path";
import { pageHeads } from "./pageHeads";

export default defineConfig({
  // The app's icons: one set.
  publicDir: join(import.meta.dirname, "../app/public"),
  plugins: [react(), pageHeads(import.meta.dirname)],
  // The demo's screens are the app's, on this page's React.
  resolve: { dedupe: ["react", "react-dom", "react-router-dom"] },
  server: { port: 5174, strictPort: true },
  test: {
    environment: "jsdom",
    setupFiles: ["@calimero-apps/test-setup"],
    exclude: ["**/node_modules/**", "**/dist/**"],
  },
});
