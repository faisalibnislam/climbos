import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@climbos/engine", "@climbos/cloud", "@climbos/scenes"],
  poweredByHeader: false,
  devIndicators: false,
  // pdf.js reads customer notes in PDFs; it loads its own worker file, so it stays a package of its own.
  serverExternalPackages: ["sharp", "pdfjs-dist"],
  rewrites: async () => [{ source: "/sample", destination: "/sample.html" }],
  turbopack: { rules: { "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" } } },
};
export default config;
