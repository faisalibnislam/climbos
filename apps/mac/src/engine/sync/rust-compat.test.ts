import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyChanges, changesSince, installSync, type Change } from "./store";
import { fromBase64, hex, hkdf32, normaliseCode, open, relayToken, seal, syncKey, teamTag, type Team } from "./team-core";
import { emptyDatabase } from "../../../../../tests/db";
import { DDL, WRITES } from "./compat-fixture";

// 1.5's sync is Rust (src-tauri/src/sync/); 1.2.x Macs run this TypeScript. They must read each other's sealed
// values, LAN answers, relay blobs and captured changes. Fixtures in src-tauri/src/sync/compat/:
// - ts-fixture.json: written here (CLIMBOS_WRITE_COMPAT=1), checked by the Rust tests (sync/compat.rs);
// - rust-fixture.json: written by the Rust tests (CLIMBOS_WRITE_COMPAT=1 cargo test sync::compat), checked here.
// To refresh both: CLIMBOS_WRITE_COMPAT=1 pnpm vitest run apps/mac/src/engine/sync/rust-compat.test.ts, then the cargo
// test, then both without the variable.

const DIR = join(__dirname, "..", "..", "..", "src-tauri", "src", "sync", "compat");
const WRITE = process.env.CLIMBOS_WRITE_COMPAT === "1";

/** Each table's rows as Postgres's own JSON text, in key order (the same on both sides). */
async function state(db: Awaited<ReturnType<typeof emptyDatabase>>): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const t of ["compat_items", "compat_links"]) {
    const r = await db.query<{ s: string }>(`select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text), '[]')::text as s from public.${t} t`);
    out[t] = r.rows[0]!.s;
  }
  return out;
}

async function mac(device: string) {
  const db = await emptyDatabase();
  await db.exec(DDL);
  await installSync(db, device);
  return db;
}

type TsFixture = {
  team: Team;
  derived: { tag: string; relayToken: string; syncKeyHex: string; pairing: { code: string; nonce: string; keyHex: string } };
  sealed: { value: unknown; blob: string };
  lan: { request: string; response: string };
  relay: { origin: string; hlc: string; blob: string }[];
  ddl: string;
  writes: string;
  changes: Change[];
  state: Record<string, string>;
};

type RustFixture = {
  sealed: { value: unknown; blob: string };
  lan: { request: string; response: string };
  relay: { origin: string; hlc: string; blob: string }[];
  changes: Change[];
};

const strip = (cs: Change[]) => cs.map(({ tbl, pk, op, row }) => ({ tbl, pk, op, row }));

describe("sync compatibility with the Rust port (1.2.x ↔ 1.5)", () => {
  it("derives the same keys and opens what it sealed", async () => {
    if (WRITE) {
      const team: Team = {
        teamId: "8b1f3c2e-5d4a-4f6b-9c7d-0e1f2a3b4c5d",
        teamKey: "q83vEjRWeJCrze8SNFZ4kKvN7xI0VniQq83vEjRWeJA=",
        deviceId: "aaaa000000000001",
        connectionsKey: "Y29ubmVjdGlvbnMta2V5LTMyLWJ5dGVzLWxvbmctMTIzNA==",
        unsubscribeSecret: "u".repeat(40),
      };
      const key = await syncKey(team);
      const db = await mac(team.deviceId);
      await db.exec(WRITES);
      const { changes } = await changesSince(db, {});
      const value = { text: "Ünïcødé ✓", n: 1.5, list: [1, null, "x"], nested: { a: { b: [] } } };
      const fixture: TsFixture = {
        team,
        derived: {
          tag: await teamTag(team.teamId),
          relayToken: await relayToken(team),
          syncKeyHex: hex(await hkdf32(fromBase64(team.teamKey), team.teamId, "climbos-sync-v1")),
          pairing: { code: "ab12-CD34 ef", nonce: "climbos-relay-offer", keyHex: hex(await hkdf32(normaliseCode("ab12-CD34 ef"), "climbos-relay-offer", "climbos-pair-v1")) },
        },
        sealed: { value, blob: await seal(key, value) },
        lan: {
          request: await seal(key, { from: team.deviceId, vector: { bbbb000000000002: "001764720000000-000001-bbbb000000000002" } }),
          response: await seal(key, { changes, more: false }),
        },
        relay: await Promise.all(changes.map(async (c) => ({ origin: c.origin, hlc: c.hlc, blob: await seal(key, { tbl: c.tbl, pk: c.pk, op: c.op, row: c.row }) }))),
        ddl: DDL,
        writes: WRITES,
        changes,
        state: await state(db),
      };
      mkdirSync(DIR, { recursive: true });
      writeFileSync(join(DIR, "ts-fixture.json"), `${JSON.stringify(fixture, null, 1)}\n`);
    }
    const f = JSON.parse(readFileSync(join(DIR, "ts-fixture.json"), "utf8")) as TsFixture;
    expect(await teamTag(f.team.teamId)).toBe(f.derived.tag);
    expect(await relayToken(f.team)).toBe(f.derived.relayToken);
    expect(await open(await syncKey(f.team), f.sealed.blob)).toEqual(f.sealed.value);
    // The fixture's changes still come out of today's capture the same way.
    const db = await mac("aaaa000000000001");
    await db.exec(f.writes);
    expect(strip((await changesSince(db, {})).changes)).toEqual(strip(f.changes));
    expect(await state(db)).toEqual(f.state);
  });

  it("opens what the Rust port sealed and applies the changes it captured", async () => {
    const f = JSON.parse(readFileSync(join(DIR, "ts-fixture.json"), "utf8")) as TsFixture;
    const r = JSON.parse(readFileSync(join(DIR, "rust-fixture.json"), "utf8")) as RustFixture;
    const key = await syncKey(f.team);
    expect(await open(key, r.sealed.blob)).toEqual(r.sealed.value);
    // A 1.5 Mac's LAN pull and its answer, as a 1.2.x Mac reads them.
    const ask = await open<{ from: string; vector: Record<string, string> }>(key, r.lan.request);
    expect(ask.from).toBe("bbbb000000000002");
    const answer = await open<{ changes: Change[]; more: boolean }>(key, r.lan.response);
    expect(answer.more).toBe(false);
    expect(strip(answer.changes)).toEqual(strip(f.changes));
    // The relay's blobs a 1.5 Mac pushed.
    const fromRelay = await Promise.all(r.relay.map(async (s) => ({ origin: s.origin, hlc: s.hlc, ...(await open<Pick<Change, "tbl" | "pk" | "op" | "row">>(key, s.blob)) })));
    expect(strip(fromRelay)).toEqual(strip(f.changes));
    // Applied here (a 1.2.x Mac), Rust's changes give the same rows.
    const db = await mac("cccc000000000003");
    await applyChanges(db, r.changes);
    expect(await state(db)).toEqual(f.state);
    const viaRelay = await mac("dddd000000000004");
    await applyChanges(viaRelay, fromRelay);
    expect(await state(viaRelay)).toEqual(f.state);
  });
});
