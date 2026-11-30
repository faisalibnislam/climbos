import { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it } from "vitest";
import { LanSync } from "./lan";
import { installSync } from "./store";
import { newTeam, PairingCodes, type Team } from "./team";

// Two "Macs" on this computer, finding each other with Bonjour on the local network.
const started: LanSync[] = [];
afterEach(async () => {
  await Promise.all(started.splice(0).map((s) => s.stop()));
});

async function mac(device: string, team: Team | null, codes = new PairingCodes()) {
  const db = await PGlite.create();
  await db.exec("create table public.notes (id int primary key, body text)");
  await installSync(db, device);
  const lan = new LanSync(db, team, codes, device);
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
    await expect(b.lan.pair("WRNG-CODE", "bbbb000000000002", 3000)).rejects.toThrow(/didn't work|No climbOS Mac/);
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
});
