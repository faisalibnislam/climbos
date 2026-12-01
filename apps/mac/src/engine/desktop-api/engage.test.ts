import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openLocalPg, type LocalPg } from "../local-supabase/pg";
import { engageApi, isEngagePath } from "./engage";

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");

let pg: LocalPg;
let ownerId: string;
let otherId: string;
let workspaceId: string;

const as = (sub: string) => ({ role: "authenticated", claims: { sub } });

beforeAll(async () => {
  pg = await openLocalPg(null, MIGRATIONS);
  const add = async (email: string) => (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ($1, '{}') returning id", [email])).rows[0]!.id;
  ownerId = await add("owner@example.com");
  otherId = await add("other@example.com");
  const ws = await pg.as("authenticated", { sub: ownerId }, (tx) => tx.query<{ id: string }>("select public.create_workspace('Bakery', 'bakery') as id"));
  workspaceId = ws.rows[0]!.id;
  await pg.db.query("insert into public.daily_facts (workspace_id, metric, date, dimension, source, value) values ($1, 'sessions', '2026-11-30', '', 'google', 12), ($1, 'orders', '2026-11-30', '', 'shopify', 3)", [workspaceId]);
}, 120_000);

afterAll(async () => {
  await pg.close();
});

describe("Engage and Understand engine endpoints", () => {
  it("answers only its own paths, signed in, with POST", async () => {
    expect(isEngagePath("/__climbos/engage/forget-google")).toBe(true);
    expect(isEngagePath("/__climbos/team")).toBe(false);
    expect((await engageApi("POST", "/__climbos/engage/forget-google", {}, { role: "anon", claims: {} }, pg)).status).toBe(401);
    expect((await engageApi("GET", "/__climbos/engage/forget-google", {}, as(ownerId), pg)).status).toBe(405);
    expect((await engageApi("POST", "/__climbos/engage/nope", {}, as(ownerId), pg)).status).toBe(404);
  });

  it("forgets Google's synced numbers for an editor only, and keeps other sources", async () => {
    const denied = await engageApi("POST", "/__climbos/engage/forget-google", { workspaceId }, as(otherId), pg);
    expect(denied.status).toBe(403);
    const ok = await engageApi("POST", "/__climbos/engage/forget-google", { workspaceId }, as(ownerId), pg);
    expect(ok).toEqual({ status: 200, body: { deleted: 1 } });
    const left = await pg.db.query<{ source: string }>("select source from public.daily_facts where workspace_id = $1", [workspaceId]);
    expect(left.rows.map((r) => r.source)).toEqual(["shopify"]);
  });

  it("submits a landing form through the database function, which refuses a page that isn't published", async () => {
    const r = await engageApi("POST", "/__climbos/engage/landing-form", { wsSlug: "bakery", page: "spring", block: "form-1", fields: { email: "a@b.example" }, enquiryConsent: true }, as(ownerId), pg);
    expect(r.status).toBe(400);
    expect((r.body as { message: string }).message).toMatch(/isn't published/);
    const empty = await engageApi("POST", "/__climbos/engage/landing-form", { wsSlug: "bakery", page: "spring" }, as(ownerId), pg);
    expect(empty.status).toBe(400);
  });
});
