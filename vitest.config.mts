import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
    // Creating a PGlite test database in `beforeAll` can take well over the default 10 s
    // when several workers do it at once; the timeouts leave room for that.
    hookTimeout: 60_000,
    testTimeout: 20_000,
  },
});
