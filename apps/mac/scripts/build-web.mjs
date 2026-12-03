// Builds the interface for the Mac app: the desktop bundle (apps/web/src/desktop, vite) at dist-web/apps/web/desktop,
// and the database migrations at migrations/. The Tauri bundle ships both as resources; the app serves the bundle on
// its own climbos:// scheme (src-tauri/src/app_scheme.rs) and runs the migrations on native PostgreSQL
// (src-tauri/src/postgres.rs). Since 1.5.00 there is no Node in the app, so the Next.js and hybrid interfaces of
// 1.0-1.2 are gone.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sentryDsn, sentryEnvironment, sentryRelease } from "./error-tracking-config.mjs";

const mac = join(dirname(fileURLToPath(import.meta.url)), "..");
const web = join(mac, "..", "web");
const repo = join(mac, "..", "..");
const out = join(mac, "dist-web");

if (process.env.CLIMBOS_UI && process.env.CLIMBOS_UI !== "vite") {
  console.error(`Only the desktop bundle builds for the Mac app since 1.5.00 (CLIMBOS_UI="${process.env.CLIMBOS_UI}")`);
  process.exit(1);
}

rmSync(out, { recursive: true, force: true });
console.log("Building the desktop bundle…");
const b = spawnSync("npx", ["vite", "build", "--config", "vite.desktop.config.ts"], {
  cwd: web,
  stdio: "inherit",
  env: {
    ...process.env,
    NODE_ENV: "production",
    NEXT_PUBLIC_SENTRY_DSN: sentryDsn(),
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: sentryEnvironment(),
    NEXT_PUBLIC_SENTRY_RELEASE: sentryRelease(),
  },
});
if (b.status !== 0) process.exit(b.status ?? 1);
const app = join(out, "apps", "web");
mkdirSync(app, { recursive: true });
cpSync(join(web, "dist-desktop"), join(app, "desktop"), { recursive: true });

const migrations = join(mac, "migrations");
rmSync(migrations, { recursive: true, force: true });
cpSync(join(repo, "supabase", "migrations"), migrations, { recursive: true });
console.log(`Desktop bundle ready in ${out}`);
