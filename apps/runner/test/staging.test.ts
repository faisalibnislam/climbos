// scripts/staging.sh refuses before it runs anything: missing names, or anything that names production.
// Only --dry-run gets past the checks here, so no test calls Convex, Fly or Vercel.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const root = fileURLToPath(new URL("../../..", import.meta.url)), script = join(root, "scripts/staging.sh"), dir = mkdtempSync(join(tmpdir(), "staging-test-"));
const TOKEN = "eyJ2MiI6InRoaXNpc2Zha2UifQ";
const good = { STAGING_HOST: "staging.climbos.app", CONVEX_DEPLOY_KEY: `prod:happy-otter-123|${TOKEN}`, STAGING_CLOUD_URL: "https://happy-otter-123.convex.site", STAGING_RUNNER_URL: "https://climbos-runner-staging.fly.dev" };
let n = 0;
function run(args: string[], values?: Record<string, string>) {
  const file = join(dir, `env-${++n}`);
  if (values) writeFileSync(file, Object.entries(values).map(([k, v]) => `${k}=${v}`).join("\n") + "\n");
  const r = spawnSync("zsh", [script, ...args], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME, STAGING_ENV_FILE: file } });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("staging.sh", () => {
  test("with no .env.staging it stops and lists every missing name", () => {
    const r = run(["deploy", "--dry-run"]);
    expect(r.code).toBe(1);
    for (const name of Object.keys(good)) expect(r.out).toContain(name);
  });
  test("lists only the names that are missing", () => {
    const r = run(["deploy", "--dry-run"], { STAGING_HOST: good.STAGING_HOST, STAGING_RUNNER_URL: good.STAGING_RUNNER_URL });
    expect(r.code).toBe(1);
    expect(r.out).toContain("CONVEX_DEPLOY_KEY");
    expect(r.out).toContain("STAGING_CLOUD_URL");
    expect(r.out).not.toMatch(/STAGING_HOST[^_]/);
  });
  test.each([
    ["the production backend's key", { CONVEX_DEPLOY_KEY: `prod:dynamic-jellyfish-88|${TOKEN}`, STAGING_CLOUD_URL: "https://dynamic-jellyfish-88.convex.site" }],
    ["the production backend's address", { STAGING_CLOUD_URL: "https://dynamic-jellyfish-88.convex.site" }],
    ["the production runner", { STAGING_RUNNER_URL: "https://climbos-runner.fly.dev" }],
    ["the production website", { STAGING_HOST: "climbos.app" }],
    ["the production website's www", { STAGING_HOST: "www.climbos.app" }],
  ])("refuses %s", (_, change) => {
    for (const command of ["deploy", "prepare-smoke"]) {
      const r = run([command, "--dry-run"], { ...good, ...change });
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/production/i);
      expect(r.out).not.toContain("npx convex");
    }
  });
  test("refuses a key that isn't a production deployment's key of the staging project", () => {
    expect(run(["deploy", "--dry-run"], { ...good, CONVEX_DEPLOY_KEY: `preview:someone:climbos|${TOKEN}` }).code).toBe(1);
    expect(run(["deploy", "--dry-run"], { ...good, CONVEX_DEPLOY_KEY: `prod:other-name-456|${TOKEN}` }).out).toContain("different deployments");
  });
  test("with every name set, the dry run prints each step and never the key", () => {
    const r = run(["deploy", "--dry-run"], good);
    expect(r.code).toBe(0);
    expect(r.out).toContain("happy-otter-123");
    expect(r.out).toContain("npx convex deploy");
    expect(r.out).toContain("fly deploy -c apps/runner/fly.staging.toml --ha=false");
    expect(r.out).toContain("vercel deploy");
    expect(r.out).toContain("vercel alias set");
    expect(r.out).toContain("https://staging.climbos.app");
    expect(r.out).not.toContain(TOKEN);
    expect(r.out).not.toContain("--prod");
  });
  test("prepare-smoke's dry run names the function and never prints the key", () => {
    const r = run(["prepare-smoke", "--dry-run"], good);
    expect(r.code).toBe(0);
    expect(r.out).toContain("smoke:prepare");
    expect(r.out).not.toContain(TOKEN);
  });
  test("an unknown command shows how to use it", () => {
    const r = run(["launch"], good);
    expect(r.code).toBe(2);
    expect(r.out).toContain("deploy");
  });
  test("the staging runner is its own Fly app with the same health check", () => {
    const staging = readFileSync(join(root, "apps/runner/fly.staging.toml"), "utf8"), live = readFileSync(join(root, "apps/runner/fly.toml"), "utf8");
    expect(staging).toMatch(/^app = "climbos-runner-staging"$/m);
    expect(staging).toMatch(/^primary_region = "iad"$/m);
    expect(staging).toMatch(/^RUNS_AT_ONCE = "1"$/m);
    expect(staging).toMatch(/^VISITORS_AT_ONCE = "3"$/m);
    expect(staging).toMatch(/^size = "shared-cpu-2x"$/m);
    expect(staging).toMatch(/^memory = "2gb"$/m);
    const check = (s: string) => s.slice(s.indexOf("[[http_service.checks]]")).split("\n").slice(0, 5).join("\n");
    expect(check(staging)).toBe(check(live));
  });
  test("the example env file lists names only", () => {
    const lines = readFileSync(join(root, "scripts/staging.env.example"), "utf8").split("\n").filter((l) => l && !l.startsWith("#"));
    expect(lines.map((l) => l.split("=")[0])).toEqual(["STAGING_HOST", "CONVEX_DEPLOY_KEY", "STAGING_CLOUD_URL", "STAGING_RUNNER_URL", "SMOKE_EMAIL", "SMOKE_PASSWORD", "SMOKE_TOTP", "STAGING_BYPASS"]);
    expect(lines.filter((l) => l.split("=")[1])).toEqual(["STAGING_HOST=staging.climbos.app"]);
  });
});
