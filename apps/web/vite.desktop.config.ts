// The climbOS desktop bundle (docs/mac-architecture-plan.md, stage 4): the web
// app's React pages and components as a plain client app, routed in the
// window instead of by the Next.js server. See docs/stage4-conversion.md.
//
//   pnpm --filter @climbos/web desktop:build   → apps/web/dist-desktop/
//   pnpm --filter @climbos/web desktop:dev     → http://127.0.0.1:1430 (proxies the engine; see desktop/README in the guide)
//
// The components are shared with the Next.js build unchanged. Next's modules
// (next/link, next/navigation, next/headers, next/cache, next/server…) resolve
// to small shims in src/desktop/next/, server-only data helpers resolve to the
// browser data layer in src/desktop/data/, and server actions ("use server"
// files) resolve to their converted `*.desktop.ts` twin when one exists, else
// to stubs that say the action hasn't moved yet.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { actionsModule, isUseServer, swapReactCache } from "./src/desktop/build-helpers";

const web = dirname(fileURLToPath(import.meta.url));
const src = join(web, "src");
const desktop = join(src, "desktop");
const require = createRequire(import.meta.url);

/** Public settings baked into the bundle, as the Mac app's Next.js build sets them (apps/mac/scripts/build-web.mjs). */
const PUBLIC_ENV: Record<string, string> = {
  NODE_ENV: process.env.NODE_ENV === "development" ? "development" : "production",
  NEXT_PUBLIC_CLIMBOS_LOCAL: "1",
  NEXT_PUBLIC_CLIMBOS_DESKTOP: "1",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_climbos_local",
  NEXT_PUBLIC_SENTRY_DSN: process.env.NEXT_PUBLIC_SENTRY_DSN ?? "",
  NEXT_PUBLIC_SENTRY_ENVIRONMENT: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT ?? "",
  NEXT_PUBLIC_SENTRY_RELEASE: process.env.NEXT_PUBLIC_SENTRY_RELEASE ?? "",
};

/** Bare module → shim. Exact specifiers only (a regex anchors each). */
const SHIMS: Record<string, string> = {
  "next/link": join(desktop, "next/link.tsx"),
  "next/navigation": join(desktop, "next/navigation.ts"),
  "next/headers": join(desktop, "next/headers.ts"),
  "next/cache": join(desktop, "next/cache.ts"),
  "next/server": join(desktop, "next/server.ts"),
  "next/dynamic": join(desktop, "next/dynamic.tsx"),
  "next/form": join(desktop, "next/form.tsx"),
  next: join(desktop, "next/index.ts"),
  "server-only": join(desktop, "shims/empty.ts"),
  "client-only": join(desktop, "shims/empty.ts"),
  "@sentry/nextjs": join(desktop, "shims/sentry.ts"),
  undici: join(desktop, "shims/undici.ts"),
  // Server-side data access becomes the browser data layer.
  "@/lib/supabase/server": join(desktop, "data/server-shim.ts"),
  "@/lib/supabase/admin": join(desktop, "data/admin-shim.ts"),
  "@/lib/supabase/client": join(desktop, "data/browser-shim.ts"),
  // AI status and runs come from the engine (POST /__climbos/ai/status, /ai/run), so AI buttons show with platform keys only.
  "@/lib/ai": join(src, "lib/ai.desktop.ts"),
  // Site vitals: link ranks from the engine's rank file (POST /__climbos/site-metrics/*), no service role or Node.
  "@/lib/site-metrics": join(src, "lib/site-metrics.desktop.ts"),
  // Async server components render in the window (src/desktop/runtime/async-server.ts).
  "react/jsx-runtime": join(desktop, "runtime/jsx-runtime.ts"),
  "react/jsx-dev-runtime": join(desktop, "runtime/jsx-dev-runtime.ts"),
  "climbos-real-jsx-runtime": require.resolve("react/jsx-runtime"),
  "climbos-real-jsx-dev-runtime": require.resolve("react/jsx-dev-runtime"),
};

/**
 * Server actions in the desktop bundle. A "use server" module is replaced by
 * its twin `<name>.desktop.ts` (same folder): the actions the twin exports
 * come from the twin, the ones it lists in DESKTOP_AS_IS run the original
 * code in the window (only for code that uses nothing but the signed-in
 * person's client), and every other action becomes a stub that throws "not
 * converted yet", so a page can move before every action it touches has.
 */
function desktopActions(): Plugin {
  return {
    name: "climbos-desktop-actions",
    enforce: "pre",
    transform(code, id) {
      const [file, query = ""] = id.split("?") as [string, string?];
      if (query.includes("climbos-original")) {
        // The original code, minus its "use server" marker (the other plugins still apply).
        return { code: code.replace(/["']use server["'];?/, ""), map: null };
      }
      if (!file.startsWith(src) || file.startsWith(desktop) || !/\.(ts|tsx)$/.test(file) || /\.desktop\.tsx?$/.test(file)) return null;
      if (!isUseServer(code)) return null;
      const twin = file.replace(/\.(ts|tsx)$/, ".desktop.ts");
      const twinCode = existsSync(twin) ? readFileSync(twin, "utf8") : "";
      if (twinCode) this.addWatchFile(twin);
      return { code: actionsModule({ file, rel: relative(src, file), code, twin, twinCode }), map: null };
    },
  };
}

/**
 * React's `cache()` only remembers within one server request. In the window
 * it becomes the desktop cache (src/desktop/data/cache.ts), cleared on every
 * navigation and refresh, so the sidebar, layout and page still share one
 * workspaces query per navigation, as they do per request on the server.
 */
function desktopReactCache(): Plugin {
  return {
    name: "climbos-desktop-react-cache",
    enforce: "pre",
    transform(code, id) {
      const file = id.split("?")[0]!;
      if (!file.startsWith(src) || file.startsWith(desktop) || !/\.(ts|tsx)$/.test(file)) return null;
      const swapped = swapReactCache(code);
      return swapped === null ? null : { code: swapped, map: null };
    },
  };
}

/** index.html gets the same before-paint script as the Next.js root layout (src/lib/before-paint.ts). */
function beforePaint(): Plugin {
  return {
    name: "climbos-desktop-before-paint",
    async transformIndexHtml(html) {
      const { beforePaintScript } = await import("./src/lib/before-paint");
      return html.replace("<!-- before-paint -->", `<script>${beforePaintScript(true)}</script>`);
    },
  };
}

/** Every page.desktop.tsx under src/app, as "../app/<folders>/page.desktop.tsx". */
function desktopPages(dir = join(src, "app"), rel = ""): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...desktopPages(join(dir, e.name), `${rel}${e.name}/`));
    else if (e.name === "page.desktop.tsx") out.push(`../app/${rel}${e.name}`);
  }
  return out;
}

/** routes.json: the converted pages' URL patterns, for the local server's hybrid mode (src/desktop/server/serve.mjs). */
function routeManifest(): Plugin {
  return {
    name: "climbos-desktop-routes",
    async generateBundle() {
      const { foldersOf, patternOf } = await import("./src/desktop/route-paths");
      const patterns = desktopPages()
        .map((f) => patternOf(foldersOf(f, "page.desktop.tsx")))
        .filter((p): p is string => Boolean(p))
        .sort();
      this.emitFile({ type: "asset", fileName: "routes.json", source: `${JSON.stringify({ patterns }, null, 2)}\n` });
    },
  };
}

export default defineConfig({
  root: desktop,
  publicDir: join(web, "public"),
  plugins: [desktopActions(), desktopReactCache(), beforePaint(), routeManifest(), react(), tailwindcss()],
  resolve: {
    alias: [
      ...Object.entries(SHIMS).map(([find, replacement]) => ({ find: new RegExp(`^${find.replace(/[/.]/g, "\\$&")}$`), replacement })),
      { find: /^@\//, replacement: `${src}/` },
    ],
  },
  define: {
    ...Object.fromEntries(Object.entries(PUBLIC_ENV).map(([k, v]) => [`process.env.${k}`, JSON.stringify(v)])),
    // Anything else server code reads from the environment is absent in the window (secrets never reach it).
    "process.env": "{}",
  },
  clearScreen: false,
  server: {
    port: 1430,
    strictPort: true,
    host: "127.0.0.1",
    // Development against a running engine: CLIMBOS_ENGINE_URL=http://127.0.0.1:<port> (its local server).
    ...(process.env.CLIMBOS_ENGINE_URL
      ? { proxy: Object.fromEntries(["/rest/v1", "/auth/v1", "/storage/v1", "/__climbos", "/api"].map((p) => [p, { target: process.env.CLIMBOS_ENGINE_URL, changeOrigin: false }])) }
      : {}),
  },
  build: {
    outDir: join(web, "dist-desktop"),
    emptyOutDir: true,
    target: "safari18",
    sourcemap: true,
    chunkSizeWarningLimit: 2_000,
    rollupOptions: {
      onwarn(warning, warn) {
        // "use client" / "use server" directives are meaningless in a plain client bundle.
        if (warning.code === "MODULE_LEVEL_DIRECTIVE") return;
        warn(warning);
      },
    },
  },
});
