import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";
import { securityHeaderRoutes } from "./src/lib/security-headers";
import { legacySettingsRedirects } from "./src/lib/settings-routes";

// The climbOS Mac app's build: a self-contained Node server in its own
// folder, so it never mixes with the website's build (apps/mac runs it).
const local = process.env.NEXT_PUBLIC_CLIMBOS_LOCAL === "1";

const nextConfig: NextConfig = {
  ...(local ? { output: "standalone" as const, distDir: ".next-local", outputFileTracingRoot: fileURLToPath(new URL("../..", import.meta.url)) } : {}),
  // The Mac app's server runs from inside the signed app bundle, which must stay read-only: writing the page
  // cache there broke the code signature (and /Applications may not be writable). Keep that cache in memory.
  ...(local ? { experimental: { isrFlushToDisk: false } } : {}),
  // The API docs route reads Scalar's bundle from disk at runtime; make sure Vercel ships it.
  outputFileTracingIncludes: { "/docs/api/scalar.js": ["./node_modules/@scalar/api-reference/dist/browser/standalone.js"] },
  transpilePackages: ["@climbos/ads", "@climbos/seo", "@climbos/plan", "@climbos/leads", "@climbos/commerce", "@climbos/metrics", "@climbos/forecast", "@climbos/messaging", "@climbos/experiments", "@climbos/journeys", "@climbos/social", "@climbos/insights", "@climbos/webhooks", "@climbos/runs", "@climbos/outreach"],
  /* config options here */
  cacheComponents: true,
  // Security headers (CSP, HSTS, framing, referrer); see src/lib/security-headers.ts.
  async headers() {
    return securityHeaderRoutes(process.env);
  },
  // Billing, Team, Business profile and Connected accounts moved under Settings.
  // The Strategist's weekly brief is now "This week" on the Overview.
  // Outreach opens on Campaigns before rendering, so the nav link doesn't wait on a page that only redirects.
  async redirects() {
    return [
      ...legacySettingsRedirects(),
      { source: "/app/:slug/strategist", destination: "/app/:slug#this-week", permanent: false },
      { source: "/app/:slug/outreach", destination: "/app/:slug/outreach/campaigns", permanent: false },
    ];
  },
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
