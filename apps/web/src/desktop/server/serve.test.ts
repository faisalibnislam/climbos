import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The interface server the Mac app's engine starts for the desktop bundle (CLIMBOS_UI=vite).
const dir = mkdtempSync(join(tmpdir(), "climbos-serve-"));
let child: ChildProcess;
let base = "";

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
  });
}

beforeAll(async () => {
  mkdirSync(join(dir, "desktop", "assets"), { recursive: true });
  writeFileSync(join(dir, "desktop", "index.html"), "<!doctype html><div id=root></div>");
  writeFileSync(join(dir, "desktop", "routes.json"), JSON.stringify({ patterns: ["/app/:slug"] }));
  writeFileSync(join(dir, "desktop", "assets", "main-abc.js"), "console.log(1)");
  writeFileSync(join(dir, "secret.txt"), "not served");
  copyFileSync(fileURLToPath(new URL("./serve.mjs", import.meta.url)), join(dir, "desktop-server.mjs"));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [join(dir, "desktop-server.mjs")], { env: { ...process.env, PORT: String(port), HOSTNAME: "127.0.0.1" }, stdio: "ignore" });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${base}/api/health`).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("the server didn't start");
});

afterAll(() => {
  child?.kill();
  rmSync(dir, { recursive: true, force: true });
});

describe("desktop interface server", () => {
  it("answers the engine's health check", async () => {
    const r = await fetch(`${base}/api/health`);
    expect(await r.json()).toEqual({ ok: true, ui: "vite" });
  });

  it("serves bundle files, hashed assets for good", async () => {
    const r = await fetch(`${base}/assets/main-abc.js`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("javascript");
    expect(r.headers.get("cache-control")).toContain("immutable");
  });

  it("serves the app page for any page address, never cached", async () => {
    for (const path of ["/app/acme", "/app/acme/outreach/campaigns", "/admin"]) {
      const r = await fetch(`${base}${path}`);
      expect(r.status).toBe(200);
      expect(r.headers.get("cache-control")).toBe("no-store");
      expect(await r.text()).toContain("id=root");
    }
  });

  it("never serves files outside the bundle", async () => {
    const r = await fetch(`${base}/%2e%2e/secret.txt`);
    expect(await r.text()).not.toContain("not served");
  });

  it("has no Next.js routes without Next.js", async () => {
    expect((await fetch(`${base}/api/anything`)).status).toBe(404);
    expect((await fetch(`${base}/auth/sign-out`, { method: "POST" })).status).toBe(404);
  });
});
