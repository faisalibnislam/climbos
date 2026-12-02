import type { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { CloudRelay, PUSH_BATCH_BYTES } from "./cloud";
import { installSync } from "./store";
import { newTeam } from "./team-core";
import { emptyDatabase } from "../../../../../tests/db";

// The relay client's pushes stay small, and a relay out of reach costs one cheap check per round (not a batch read and
// sealed each time, which is what filled the background window's memory at launch with the relay unreachable).

async function mac() {
  const db = await emptyDatabase();
  await db.exec("create table public.companies (id int primary key, name text not null, notes text)");
  await installSync(db, "mac-a");
  const cloud = new CloudRelay(db, () => null, () => "http://relay.test");
  await cloud.install();
  // 300 companies with ~20 KB of notes each: about 6 MB of changes waiting to go.
  await db.query("insert into public.companies select g, 'Company ' || g, repeat('x', 20000) from generate_series(1, 300) g");
  return db;
}

describe("cloud relay client", () => {
  it("pushes in batches of about a megabyte of rows", async () => {
    const db = await mac();
    const team = newTeam("mac-a", "connections-key", "unsubscribe-secret");
    const pushes: number[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/push")) {
        const body = JSON.parse(String(init?.body)) as { changes: unknown[] };
        pushes.push(String(init?.body).length);
        return new Response(JSON.stringify({ vector: {}, n: body.changes.length }));
      }
      return new Response(JSON.stringify({ changes: [], more: false }));
    }) as typeof fetch;
    const cloud = new CloudRelay(db, () => team, () => "http://relay.test", fetchImpl);
    const r = await cloud.round();
    expect(r.pushed).toBeGreaterThanOrEqual(300);
    expect(pushes.length).toBeGreaterThan(4);
    // Sealed (base64, encrypted) copies are about 4/3 of the row data, plus the batch's last row.
    for (const n of pushes) expect(n).toBeLessThan(PUSH_BATCH_BYTES * 1.6);
    const left = await db.query<{ n: number }>("select count(*)::int as n from climbos_sync.changes where seq > (select cloud_seq from climbos_sync.state where id = 1)");
    expect(left.rows[0]!.n).toBe(0);
  });

  it("after a failed round, checks the relay before reading or sealing anything", async () => {
    const db = await mac();
    const team = newTeam("mac-a", "connections-key", "unsubscribe-secret");
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(new URL(url).pathname.split("/").pop()!);
      throw new TypeError("Connection refused");
    }) as unknown as typeof fetch;
    const cloud = new CloudRelay(db, () => team, () => "http://relay.test", fetchImpl);
    await expect(cloud.round()).rejects.toThrow(/refused/);
    expect(calls).toEqual(["push"]);
    calls.length = 0;
    await expect(cloud.round()).rejects.toThrow(/refused/);
    await expect(cloud.round()).rejects.toThrow(/refused/);
    expect(calls).toEqual(["health", "health"]);
    expect(cloud.lastError).toMatch(/refused/);
  });
});
