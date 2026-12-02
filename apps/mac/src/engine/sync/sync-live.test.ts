import { existsSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CloudRelay } from "./cloud";
import { LanCore } from "./lan-core";
import { installSync } from "./store";
import { teamTag, type Team } from "./team-core";
import { emptyDatabase } from "../../../../../tests/db";
import { DDL } from "./compat-fixture";

// A 1.2.x Mac (this TypeScript, as the background window runs it) live against a 1.5 Mac (the Rust port): real HTTP
// on 127.0.0.1 for the local network and a local fake relay that follows apps/relay's rules. Driven by the Rust test
// sync::compat::live_with_a_typescript_mac (cargo test --lib sync::compat::live -- --ignored), which starts the Rust
// Mac and the relay and sets CLIMBOS_LIVE_*. Skipped otherwise.

const LIVE = process.env.CLIMBOS_LIVE_DIR;

const until = async (what: string, check: () => boolean | Promise<boolean>, ms = 60_000) => {
  const t0 = Date.now();
  while (!(await check())) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};

describe.skipIf(!LIVE)("a 1.2.x Mac live with a 1.5 Mac", () => {
  it("syncs both ways over the local network and the relay", { timeout: 120_000 }, async () => {
    const dir = LIVE!;
    const team = JSON.parse(process.env.CLIMBOS_LIVE_TEAM!) as Team;
    const [rustHost, rustPort] = process.env.CLIMBOS_LIVE_RUST!.split(":");
    const rustDevice = process.env.CLIMBOS_LIVE_RUST_DEVICE!;
    const db = await emptyDatabase();
    await db.exec(DDL);
    await installSync(db, team.deviceId);
    const ids = async () => (await db.query<{ b: string }>("select b from public.compat_links order by b")).rows.map((r) => r.b);

    // The window's LAN: LanCore served over HTTP, pulling with fetch (window/lan.ts uses the same core).
    const core = new LanCore(db, team, "TS Mac", {
      mdns: null,
      post: async (peer, path, body) => {
        const r = await fetch(`http://${peer.host}:${peer.port}${path}`, { method: "POST", headers: { "content-type": "text/plain" }, body, signal: AbortSignal.timeout(15_000) });
        return { status: r.status, body: await r.text() };
      },
    });
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => {
        void core.handle(req.url ?? "", body).then(
          (out) => res.writeHead(out.status, { "content-type": "text/plain" }).end(out.body),
          () => res.writeHead(400).end(),
        );
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    core.peers.set(rustDevice, { deviceId: rustDevice, host: rustHost!, port: Number(rustPort), team: await teamTag(team.teamId) });

    // Rust → TypeScript over the network: R1.
    const pulled = await core.pullAll();
    expect(pulled.peers).toBe(1);
    expect(await ids()).toContain("rust-lan");

    // TypeScript → Rust through the relay: T1 (pushed before T2 exists).
    await db.exec("insert into public.compat_links values (7, 'ts-relay', '{\"from\": \"ts\"}')");
    const cloud = new CloudRelay(db, () => team, () => process.env.CLIMBOS_LIVE_RELAY!);
    await cloud.install();
    expect((await cloud.round()).pushed).toBeGreaterThan(0);
    // TypeScript → Rust over the network: T2 (never pushed to the relay before Rust pulls it here).
    await db.exec("insert into public.compat_links values (8, 'ts-lan', '[1, \"x\"]')");
    writeFileSync(join(dir, "ts-port"), String(port));

    // Rust pulls from here, then writes R2 and pushes it to the relay.
    await until("the Rust Mac", () => existsSync(join(dir, "rust-done")));
    // Rust → TypeScript through the relay: R2.
    expect((await cloud.round()).applied).toBeGreaterThan(0);
    expect(await ids()).toEqual(expect.arrayContaining(["rust-lan", "rust-relay", "ts-lan", "ts-relay"]));
    // What Rust wrote reads back exactly.
    const r2 = (await db.query<{ payload: unknown }>("select payload from public.compat_links where b = 'rust-relay'")).rows[0]!.payload;
    expect(r2).toEqual({ "from": "rust", "list": [1, 2.5, null], "text": "Ünïcødé ✓" });
    writeFileSync(join(dir, "ts-done"), "ok");
    server.close();
  });
});
