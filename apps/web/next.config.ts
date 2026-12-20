import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@climbos/engine", "@climbos/cloud", "@climbos/email", "@climbos/crm"],
  poweredByHeader: false,
  devIndicators: false,
  serverExternalPackages: ["sharp"],
  rewrites: async () => [{ source: "/sample", destination: "/sample.html" }],
  turbopack: { rules: { "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" } } },
};
export default config;
