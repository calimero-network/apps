// `defineConfig` from `vitest/config`, not from `vite`: vite's own type has no
// `test` key, so a `test` block under the vite import fails `tsc -b`.
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { servedAssetsFallback } from "@calimero-apps/node-served/vite";

export default defineConfig({
  // Relative, so the same build runs at / and under the node's /{version}/, where the cluster
  // serves the bundle's frontend.
  base: "./",
  plugins: [react(), servedAssetsFallback()],
  // `vite` opens exactly http://localhost:5173/: the origin `merod local` trusts passkey
  // ceremonies from.
  server: { port: 5173, strictPort: true },
  build: {
    // Two pages: the entry (landing and the agent console, a React app) and the widget's
    // frame. The widget's loader, `public/widget/widget.js`, is copied as it is: websites name
    // it; so is `public/console/`, which sends the old console's links to the new one.
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, "index.html"),
        frame: resolve(import.meta.dirname, "widget/frame.html"),
      },
    },
  },
  test: {
    environment: "jsdom",
    // First, so it runs before anything imports Testing Library: CI's longer
    // findBy*/waitFor wait (packages/test-setup).
    setupFiles: ["@calimero-apps/test-setup"],
    testTimeout: 20_000,
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    // `tsc -b` writes declarations under dist-types/; without this vitest also runs the
    // compiled copies of the tests.
    exclude: ["**/node_modules/**", "**/dist/**", "**/dist-*/**"],
  },
});
