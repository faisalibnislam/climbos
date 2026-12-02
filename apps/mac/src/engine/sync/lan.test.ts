import type { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it } from "vitest";
import { LanSync } from "./lan";
import { memoryMdns } from "./mdns";
import { installSync } from "./store";
import { newTeam, PairingCodes, type Team } from "./team";
import { emptyDatabase } from "../../../../../tests/db";

// Two "Macs" on this computer. They find each other through an in-process mDNS
// stand-in (the app's real mDNS is Rust, in the shell: src-tauri/src/mdns.rs), then
// sync over real HTTP on 127.0.0.1. A climbOS app running on the same network
// can't interfere any more, since nothing goes out on the network's mDNS.
const started: LanSync[] = [];
let network = memoryMdns();
afterEach(async () => {
  await Promise.all(started.splice(0).map((s) => s.stop()));
  network = memoryMdns();
});

async function mac(device: string, team: Team | null, codes = new PairingCodes()) {
  const db = await emptyDatabase();
  await db.exec("create table public.notes (id int primary key, body text)");
  await installSync(db, device);
  const lan = new LanSync(db, team, codes, device, { mdns: network.transport() });
  await lan.start();
  started.push(lan);
  return { db, lan, codes };
}

const until = async (check: () => boolean | Promise<boolean>, ms = 8000) => {
  const t0 = Date.now();
  while (!(await check())) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
};

describe("local network sync", () => {
  it("pairs with a one-time code, then syncs both ways, encrypted", async () => {
    const teamA = newTeam("aaaa000000000001", "Y29ubmVjdGlvbnMta2V5LTMyLWJ5dGVzLWxvbmctMTIzNA==", "u".repeat(40));
    const a = await mac("aaaa000000000001", teamA);
    await a.db.exec("insert into public.notes values (1, 'from A')");

    const b = await mac("bbbb000000000002", null);
    const { code } = a.codes.create();
    // A short wait: A is found at once, and a code allows only 5 wrong tries (one every 500 ms).
    await expect(b.lan.pair("WRNG-CODE", "bbbb000000000002", 900)).rejects.toThrow(/didn't work|No climbOS Mac/);
    const shared = await b.lan.pair(code, "bbbb000000000002");
    expect(shared.teamId).toBe(teamA.teamId);
    expect(shared.connectionsKey).toBe(teamA.connectionsKey);
    // The code works only once.
    await expect(b.lan.pair(code, "bbbb000000000002", 2000)).rejects.toThrow();

    b.lan.setTeam({ ...shared, deviceId: "bbbb000000000002" });
    await until(() => b.lan.teammates().length === 1 && a.lan.teammates().length === 1);
    await b.lan.pullAll();
    expect((await b.db.query("select body from public.notes")).rows).toEqual([{ body: "from A" }]);

    await b.db.exec("insert into public.notes values (2, 'from B')");
    await a.lan.pullAll();
    expect((await a.db.query("select body from public.notes order by id")).rows).toEqual([{ body: "from A" }, { body: "from B" }]);
    // A recorded the device B paired as.
    expect((await a.db.query("select device_id, is_sender from climbos_team.devices")).rows).toEqual([{ device_id: "bbbb000000000002", is_sender: false }]);
  }, 30_000);

  it("ignores Macs of other teams", async () => {
    const a = await mac("cccc000000000003", newTeam("cccc000000000003", "x", "u".repeat(40)));
    const b = await mac("dddd000000000004", newTeam("dddd000000000004", "x", "u".repeat(40)));
    await a.db.exec("insert into public.notes values (9, 'secret')");
    await until(() => b.lan.peers.size >= 1);
    expect(b.lan.teammates()).toEqual([]);
    await b.lan.pullAll();
    expect((await b.db.query("select * from public.notes")).rows).toEqual([]);
  }, 20_000);

  it("forgets a Mac that leaves the network, and finds it again when it comes back", async () => {
    const team = newTeam("eeee000000000005", "x", "u".repeat(40));
    const a = await mac("eeee000000000005", team);
    const b = await mac("ffff000000000006", { ...team, deviceId: "ffff000000000006" });
    await until(() => a.lan.teammates().length === 1 && b.lan.teammates().length === 1);
    expect(a.lan.teammates()[0]).toMatchObject({ deviceId: "ffff000000000006", host: "127.0.0.1", port: b.lan.port });
    // Joining a team announces again under a new name; the peer stays known throughout.
    b.lan.setTeam({ ...team, deviceId: "ffff000000000006" });
    await until(() => a.lan.teammates().length === 1);
    await b.lan.stop();
    started.splice(started.indexOf(b.lan), 1);
    await until(() => a.lan.teammates().length === 0);
  }, 20_000);

  it("works without mDNS (cloud sync only): nobody is found", async () => {
    const db = await emptyDatabase();
    await installSync(db, "abab000000000007");
    const logs: string[] = [];
    const lan = new LanSync(db, newTeam("abab000000000007", "x", "u".repeat(40)), new PairingCodes(), "solo", { log: (m) => logs.push(m) });
    await lan.start();
    started.push(lan);
    expect(lan.port).toBeGreaterThan(0);
    expect(lan.teammates()).toEqual([]);
    expect(logs.join("\n")).toMatch(/discovery is off/);
  });
});
