// Builds the web app (apps/web) for the Mac app: a self-contained Next.js
// server with NEXT_PUBLIC_CLIMBOS_LOCAL=1, copied with its static files to
// dist-web/, and the database migrations copied to migrations/. The Tauri
// bundle ships both as resources; the engine runs dist-web's server.js.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sentryDsn, sentryEnvironment, sentryRelease } from "./error-tracking-config.mjs";

const mac = join(dirname(fileURLToPath(import.meta.url)), "..");
const web = join(mac, "..", "web");
const repo = join(mac, "..", "..");

console.log("Building the web app for the Mac app (this takes a few minutes)…");
const r = spawnSync("npx", ["next", "build"], {
  cwd: web,
  stdio: "inherit",
  env: {
    ...process.env,
    NEXT_PUBLIC_CLIMBOS_LOCAL: "1",
    // The engine's local server key (src/engine/main.ts PUBLISHABLE_KEY). Set here so the build never takes
    // apps/web/.env.local's key, and builds from a clean checkout.
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_climbos_local",
    // Only so prerendering has an address; the engine passes the real one at run time.
    CLIMBOS_LOCAL_SUPABASE_URL: "http://127.0.0.1:9",
    NEXT_TELEMETRY_DISABLED: "1",
    // Error tracking in the app window (src/instrumentation-client.ts); the engine passes SENTRY_DSN to the server at run time.
    NEXT_PUBLIC_SENTRY_DSN: sentryDsn(),
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: sentryEnvironment(),
    NEXT_PUBLIC_SENTRY_RELEASE: sentryRelease(),
  },
});
if (r.status !== 0) process.exit(r.status ?? 1);

const out = join(mac, "dist-web");
rmSync(out, { recursive: true, force: true });
// Real files, not pnpm's symlinks: the app bundle drops symlinks (cp -L follows them; Node's cpSync doesn't for nested links).
const copied = spawnSync("cp", ["-RL", join(web, ".next-local", "standalone"), out], { stdio: "inherit" });
if (copied.status !== 0) process.exit(copied.status ?? 1);
cpSync(join(web, ".next-local", "static"), join(out, "apps", "web", ".next-local", "static"), { recursive: true });
if (existsSync(join(web, "public"))) cpSync(join(web, "public"), join(out, "apps", "web", "public"), { recursive: true });

const migrations = join(mac, "migrations");
rmSync(migrations, { recursive: true, force: true });
cpSync(join(repo, "supabase", "migrations"), migrations, { recursive: true });
console.log(`Web app ready in ${out}`);
