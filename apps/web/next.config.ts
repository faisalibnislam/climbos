import type { NextConfig } from "next";

const config: NextConfig = {
  // The release check builds into its own folder, so a running dev server keeps its files.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  transpilePackages: ["@climbos/engine", "@climbos/cloud", "@climbos/scenes", "@climbos/errors", "@climbos/email"],
  // Which copy this is (production or staging), for error reports from the browser too.
  // CLIMBOS_COMING=1 shows the types of test that aren't open yet, on a developer's own computer. It is written into the browser's code, so it stays empty in every other build.
  env: { CLIMBOS_ENV: process.env.CLIMBOS_ENV ?? "", CLIMBOS_COMING: process.env.CLIMBOS_COMING ?? "" },
  // The fonts a team can choose travel inside its reports, so every route has the files at hand.
  outputFileTracingIncludes: { "/**": ["./public/fonts/*.woff2"] },
  poweredByHeader: false,
  devIndicators: false,
  // pdf.js reads customer notes in PDFs; it loads its own worker file, so it stays a package of its own.
  serverExternalPackages: ["sharp", "pdfjs-dist"],
  turbopack: { rules: { "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" } } },
};
// With a Sentry token the build sends its source maps to Sentry, so errors from the browser show the real code.
// Without one, Sentry's build tools aren't even loaded.
export default async function nextConfig(): Promise<NextConfig> {
  if (!process.env.SENTRY_AUTH_TOKEN) return config;
  const { withSentryConfig } = await import("@sentry/nextjs/config");
  return withSentryConfig(config, { org: "climbos", project: "climbos", authToken: process.env.SENTRY_AUTH_TOKEN, telemetry: false, silent: true, widenClientFileUpload: true, sourcemaps: { deleteSourcemapsAfterUpload: true } });
}
