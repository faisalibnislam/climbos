import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The web app's "@/..." imports, for component tests (they opt into jsdom per file).
  resolve: { alias: { "@/": fileURLToPath(new URL("./apps/web/src/", import.meta.url)) } },
  test: {
    include: ["tests/**/*.test.ts", "apps/*/src/**/*.test.ts", "apps/*/src/**/*.test.tsx", "packages/*/src/**/*.test.ts", "packages/*/bench/**/*.test.ts", "packages/*/quality/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
