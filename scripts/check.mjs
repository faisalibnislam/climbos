// One check before every release: types, tests, the web build, its pages in WebKit, the packed Mac helper and connected accounts.
// The last step asks the production cloud one question, so it needs the internet and a signed-in Convex.
// Usage: pnpm check. Exit 0 when every step passed, 1 otherwise. Steps run one at a time. Only the runner’s browser tests run in four parts at once, which takes a third of the time.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { FILES, pretendOff, tableComplete } from "./connections-check.mjs";

const root = resolve(import.meta.dirname, "..");
const run = (cmd, args, { cwd = root, env = {}, clean = false } = {}) =>
  new Promise((done) => {
    const chunks = [];
    const p = spawn(cmd, args, { cwd, env: clean ? env : { ...process.env, ...env } });
    p.stdout.on("data", (d) => chunks.push(d));
    p.stderr.on("data", (d) => chunks.push(d));
    p.on("error", (e) => done({ ok: false, out: String(e) }));
    p.on("close", (code) => done({ ok: code === 0, out: Buffer.concat(chunks).toString() }));
  });

const tests = (dir) => ["npx", ["vitest", "run", "--exclude", "**/preview.harness*"], { cwd: join(root, dir) }];
/** Every browser test of the runner, in four parts at once: the guard's own file, the longest, and the rest in three. A page may take longer to answer then, so each test has more time. */
const browserTests = async () => {
  const part = (...args) => run("npx", ["vitest", "run", "--exclude", "**/preview.harness*", "--testTimeout=180000", ...args], { cwd: join(root, "apps/runner") });
  const all = await Promise.all([part("test/guard.test.ts"), ...[1, 2, 3].map((n) => part("--exclude", "test/guard.test.ts", `--shard=${n}/3`))]);
  // What failed comes last, since only the end of it is shown.
  return { ok: all.every((r) => r.ok), out: [...all.filter((r) => r.ok), ...all.filter((r) => !r.ok)].map((r) => r.out).join("\n") };
};
const steps = [
  ["connections table", async () => tableComplete(Object.fromEntries(await Promise.all(FILES.map(async (f) => [f, await readFile(join(root, `apps/cloud/convex/${f}.ts`), "utf8")]))), await readFile(join(root, "apps/cloud/table.ts"), "utf8"))],
  ["typecheck", async () => run("pnpm", ["-r", "--if-present", "typecheck"])],
  ...[["engine", "packages/engine"], ["scenes", "packages/scenes"], ["email", "packages/email"], ["errors", "packages/errors"], ["cloud", "apps/cloud"], ["web", "apps/web"]].map(
    ([name, dir]) => [`${name} tests`, async () => run(...tests(dir))],
  ),
  ["runner tests", browserTests],
  ["web build", async () => run("npx", ["next", "build"], {
    cwd: join(root, "apps/web"),
    env: { CLOUD_URL: "http://127.0.0.1:9", WEB_SECRET: "ci-placeholder", NEXT_DIST_DIR: ".next-check", SENTRY_AUTH_TOKEN: "" },
  })],
  // The header and the pages as a browser meets them: nothing before this step sees a refused upload.
  ["web pages in WebKit", async () => run("node", [join(root, "scripts/web-check.mjs"), ".next-check"])],
  ["Mac helper", async () => {
    const tmp = await mkdtemp(join(tmpdir(), "climbos-check-"));
    try {
      const player = join(tmp, "player");
      const packed = await run("node", [join(root, "apps/runner/helper.mjs"), player]);
      if (!packed.ok) return packed;
      // The same line as Scripts/release.sh: an empty environment, only the packed helper's own browser.
      const env = { HOME: homedir(), TMPDIR: process.env.TMPDIR ?? tmpdir(), PATH: "/usr/bin:/bin", CLIMBOS_HELPER: "1", PLAYWRIGHT_BROWSERS_PATH: join(player, "browsers") };
      const checked = await run(join(player, "node"), [join(player, "helper.mjs"), "--check"], { env, clean: true });
      // Each part the helper needs says so in a line of its own.
      const missing = ["WebKit ", "pdf.js: ", "email: ", "ad: ", "video: ", "feed: ", "office: ", "docs: slides paper board", "more: shelf series sheets"].filter((l) => !checked.out.split("\n").some((o) => o.startsWith(l)));
      return { ok: checked.ok && !missing.length, out: packed.out + checked.out + (missing.length ? `\nThe helper's check has no line for: ${missing.map((l) => l.trim()).join(", ")}` : "") };
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }],
  ["pretend accounts off in production", async () => pretendOff((cmd, args) => run(cmd, args, { cwd: join(root, "apps/cloud") }))],
];

const failed = [];
for (const [name, go] of steps) {
  const t = performance.now();
  const r = await go();
  const secs = ((performance.now() - t) / 1000).toFixed(1);
  if (r.ok) console.log(`✓ ${name}  ${secs} s`);
  else {
    console.log(`✗ ${name}  ${secs} s`);
    console.log(r.out.trimEnd().split("\n").slice(-40).join("\n"));
    failed.push(name);
  }
}
console.log(failed.length ? `Check failed: ${failed.join(", ")}` : "Check passed.");
process.exit(failed.length ? 1 : 0);
