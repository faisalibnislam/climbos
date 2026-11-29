import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@climbos/seo", "@climbos/plan", "@climbos/leads", "@climbos/commerce", "@climbos/metrics", "@climbos/forecast", "@climbos/messaging", "@climbos/experiments", "@climbos/journeys", "@climbos/social", "@climbos/insights"],
  /* config options here */
  cacheComponents: true,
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
