import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Compiled tests land next to the sources in dist/; never run them twice.
    exclude: ["**/node_modules/**", "**/dist/**"],
  },
});
