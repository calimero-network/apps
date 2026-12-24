// `defineConfig` from `vitest/config`, not from `vite`: vite's own type has no
// `test` key, so a `test` block under the vite import fails `tsc -b`.
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Relative, so the same build runs at / and under the node's /{version}/, where the cluster
  // serves the bundle's frontend.
  base: "./",
  build: {
    // Three pages: the entry (to the console), the agent console, and the widget's frame. The
    // widget's loader, `public/widget/widget.js`, is copied as it is: websites name it.
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, "index.html"),
        console: resolve(import.meta.dirname, "console/index.html"),
        frame: resolve(import.meta.dirname, "widget/frame.html"),
      },
    },
  },
  test: {
    environment: "node",
    // `tsc -b` writes declarations under dist-types/; without this vitest also runs the
    // compiled copies of the tests.
    exclude: ["**/node_modules/**", "**/dist/**", "**/dist-*/**"],
  },
});
