import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The web app's "@/..." imports, for component tests (they opt into jsdom per file).
  resolve: { alias: { "@/": fileURLToPath(new URL("./apps/web/src/", import.meta.url)) } },
  test: {
    include: ["tests/**/*.test.ts", "apps/*/src/**/*.test.ts", "apps/*/src/**/*.test.tsx", "packages/*/src/**/*.test.ts", "packages/*/bench/**/*.test.ts", "packages/*/quality/**/*.test.ts"],
    // One native PostgreSQL cluster per run for the database tests (tests/pg-cluster.ts); CLIMBOS_TEST_PG=pglite skips it.
    globalSetup: ["tests/pg-global-setup.ts"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
