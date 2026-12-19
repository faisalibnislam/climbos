import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@climbos/engine", "@climbos/cloud"],
  poweredByHeader: false,
  devIndicators: false,
  serverExternalPackages: ["sharp"],
  turbopack: { rules: { "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" } } },
};
export default config;
