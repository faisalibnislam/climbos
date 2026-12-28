import { defineConfig } from "vitest/config";
// A test that calls the backend fifty times takes over 5 seconds on GitHub's machines. One that ran out of time went on beside the next and broke that too.
export default defineConfig({ test: { testTimeout: 30_000, environment: "edge-runtime", server: { deps: { inline: ["convex-test"] } } } });
