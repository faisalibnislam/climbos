// add_companies (migration 20261129367000): businesses without a website aren't added twice.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";

let db: PGlite;
let owner: string;
let ws: string;
const one = async <T>(tx: Transaction, sql: string, params: unknown[] = []) => (await tx.query<T>(sql, params)).rows[0];
const add = (rows: unknown[]) =>
  as(db, { userId: owner }, async (tx) => (await one<{ n: number }>(tx, "select public.add_companies($1, $2::jsonb) as n", [ws, JSON.stringify(rows)])).n);

const cafe = { name: "Corner Cafe", address: "1 High St", source: { kind: "openstreetmap", id: "node/1", url: "https://www.openstreetmap.org/node/1" } };

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@shop.example");
  ws = await as(db, { userId: owner }, async (tx) => (await one<{ id: string }>(tx, "select public.create_workspace('Shop', 'shop') as id")).id);
});

describe("add_companies", () => {
  it("adds a business without a website once, however often it's picked", async () => {
    expect(await add([cafe, cafe])).toBe(1);
    expect(await add([cafe])).toBe(0);
    expect(await add([{ ...cafe, source: { kind: "openstreetmap", id: "node/9" } }])).toBe(0); // same name and address
  });

  it("still adds a different branch with the same name", async () => {
    expect(await add([{ name: "Corner Cafe", address: "99 Low St", source: { kind: "openstreetmap", id: "node/2" } }])).toBe(1);
  });

  it("still skips companies already saved by domain", async () => {
    expect(await add([{ name: "Acme", domain: "acme.co.uk", website: "https://acme.co.uk" }])).toBe(1);
    expect(await add([{ name: "Acme Ltd", domain: "acme.co.uk" }])).toBe(0);
  });
});
