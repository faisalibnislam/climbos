// scripts/staging.sh refuses before it runs anything: missing names, or anything that names production.
// Only --dry-run gets past the checks here, so no test calls Convex, Fly or Vercel.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { hostOf, refusal } from "./staging-names.ts";

const root = fileURLToPath(new URL("../../..", import.meta.url)), script = join(root, "scripts/staging.sh"), dir = mkdtempSync(join(tmpdir(), "staging-test-"));
const TOKEN = "eyJ2MiI6InRoaXNpc2Zha2UifQ";
const good = { STAGING_HOST: "staging.climbos.app", CONVEX_DEPLOY_KEY: `prod:happy-otter-123|${TOKEN}`, STAGING_CLOUD_URL: "https://happy-otter-123.convex.site", STAGING_RUNNER_URL: "https://climbos-runner-staging.fly.dev" };
const link = join(dir, "vercel-project.json"); // a fake link, so the tests never need this machine's .vercel folder
writeFileSync(link, '{"projectId":"prj_fake","orgId":"team_fake"}\n');
let n = 0;
function run(args: string[], values?: Record<string, string>, eol = "\n") {
  const file = join(dir, `env-${++n}`);
  if (values) writeFileSync(file, Object.entries(values).map(([k, v]) => `${k}=${v}`).join(eol) + eol);
  const r = spawnSync("zsh", [script, ...args], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME, STAGING_ENV_FILE: file, STAGING_VERCEL_PROJECT: link } });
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
    ["another runner", { STAGING_RUNNER_URL: "https://someone-else.fly.dev" }],
    ["the production website", { STAGING_HOST: "climbos.app" }],
    ["the production website's www", { STAGING_HOST: "www.climbos.app" }],
    ["the production website over http", { STAGING_HOST: "http://climbos.app" }],
    ["the production website in capitals", { STAGING_HOST: "HTTPS://CLIMBOS.APP" }],
    ["the production website with a trailing dot", { STAGING_HOST: "climbos.app." }],
    ["the production website with a stray CR", { STAGING_HOST: "climbos.app\r" }],
    ["a vercel.app address", { STAGING_HOST: "climbos.vercel.app" }],
    ["a look-alike", { STAGING_HOST: "staging.climbos.app.example.com" }],
    ["a port", { STAGING_HOST: "staging.climbos.app:8443" }],
  ])("refuses %s", (_, change) => {
    for (const command of ["deploy", "prepare-smoke"]) {
      const r = run([command, "--dry-run"], { ...good, ...change });
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/production|staging\.climbos\.app|climbos-runner-staging/i);
      expect(r.out).not.toContain("npx convex");
    }
  });
  test.each([["capitals", "Staging.Climbos.App"], ["a scheme and slash", "https://staging.climbos.app/"], ["a trailing dot", "staging.climbos.app."]])("takes staging's address with %s", (_, host) => {
    const r = run(["deploy", "--dry-run"], { ...good, STAGING_HOST: host });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/vercel alias set \S+ staging\.climbos\.app$/m);
  });
  test("reads a file with Windows line endings", () => {
    const r = run(["deploy", "--dry-run"], good, "\r\n");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/vercel alias set \S+ staging\.climbos\.app$/m);
    expect(r.out).not.toContain("\r");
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
  test("the Preview deployment is pinned to staging's backend, runner and address", () => {
    const r = run(["deploy", "--dry-run"], good), line = r.out.split("\n").find((l) => l.includes("vercel deploy"))!;
    for (const flag of ["-e", "-b"]) {
      expect(line).toContain(`${flag} CLOUD_URL=https://happy-otter-123.convex.site`);
      expect(line).toContain(`${flag} RUNNER_URL=https://climbos-runner-staging.fly.dev`);
      expect(line).toContain(`${flag} SITE_URL=https://staging.climbos.app`);
      expect(line).toContain(`${flag} CLIMBOS_ENV=staging`);
    }
    expect(line).toContain("--target=preview");
  });
  test("the website is deployed from a clean copy of HEAD, with no env files in it", () => {
    const planted = join(root, "apps/runner/.env.planted-by-staging-test");
    writeFileSync(planted, "SECRET=planted\n");
    try {
      const r = run(["deploy", "--dry-run"], good);
      expect(r.code).toBe(0);
      expect(r.out).toMatch(/Deploy source: a clean copy of HEAD at \S+, 0 env files/);
      expect(r.out).not.toContain("planted");
      const at = r.out.match(/clean copy of HEAD at (\S+),/)![1]!;
      expect(existsSync(at)).toBe(false); // removed afterwards
    } finally { rmSync(planted, { force: true }); }
  });
  test("the runner is checked and stopped once it is deployed", () => {
    const r = run(["deploy", "--dry-run"], good);
    const health = r.out.indexOf("https://climbos-runner-staging.fly.dev/health"), stop = r.out.indexOf("fly scale count 0 -a climbos-runner-staging");
    expect(health).toBeGreaterThan(r.out.indexOf("fly deploy"));
    expect(stop).toBeGreaterThan(health);
    expect(r.out).toContain("fly scale count 1 -a climbos-runner-staging");
  });
  test(".vercelignore keeps env files and private folders out of every upload", () => {
    const ignore = readFileSync(join(root, ".vercelignore"), "utf8").split("\n");
    for (const line of ["**/.env*", "!**/.env.example", ".claude", ".superpowers", "graphify-out", "apps/mac"]) expect(ignore).toContain(line);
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

describe("the smoke test's names", () => {
  test.each([
    ["staging.climbos.app", "staging.climbos.app"], ["HTTPS://Staging.Climbos.App/", "staging.climbos.app"], ["staging.climbos.app.\r", "staging.climbos.app"],
    ["http://climbos.app", "climbos.app"], ["https://climbos.app/app?x=1", "climbos.app"],
  ])("hostOf(%j) is %s", (given, host) => expect(hostOf(given)).toBe(host));
  const ok = { STAGING_HOST: "staging.climbos.app", STAGING_RUNNER_URL: "https://climbos-runner-staging.fly.dev" };
  test("staging passes", () => expect(refusal(ok)).toBeNull());
  test.each([
    { STAGING_HOST: "climbos.app" }, { STAGING_HOST: "HTTP://CLIMBOS.APP." }, { STAGING_HOST: "climbos.vercel.app" },
    { STAGING_RUNNER_URL: "https://climbos-runner.fly.dev" },
    { CONVEX_CLOUD_URL: "https://dynamic-jellyfish-88.convex.cloud" }, { STAGING_CLOUD_URL: "https://dynamic-jellyfish-88.convex.site" },
  ])("refuses %j", (change) => expect(refusal({ ...ok, ...change })).toMatch(/production|staging/i));
});
