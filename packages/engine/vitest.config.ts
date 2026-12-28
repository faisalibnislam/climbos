import { defineConfig } from "vitest/config";
// Some tests go through a whole book, which takes over 5 seconds on GitHub's machines.
export default defineConfig({ test: { testTimeout: 30_000 } });
