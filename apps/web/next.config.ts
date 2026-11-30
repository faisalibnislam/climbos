import type { NextConfig } from "next";
import { securityHeaderRoutes } from "./src/lib/security-headers";
import { legacySettingsRedirects } from "./src/lib/settings-routes";

const nextConfig: NextConfig = {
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
  async redirects() {
    return [...legacySettingsRedirects(), { source: "/app/:slug/strategist", destination: "/app/:slug#this-week", permanent: false }];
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
