import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";

// supabase/migrations/20261129340000_ux.sql: business profile logo and brand
// colours, and the brand-assets bucket.

let db: PGlite;
let owner: string;
let viewer: string;
let stranger: string;
let ws: string;
let other: string;

type Who = { userId?: string; role?: "authenticated" | "anon" | "service_role" };
const q = async <T>(who: Who, sql: string, params: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, params)).rows);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@acme.example");
  viewer = await createUser(db, "viewer@acme.example");
  stranger = await createUser(db, "someone@else.example");
  ws = (await q<{ id: string }>({ userId: owner }, "select public.create_workspace('Acme', 'acme') as id"))[0]!.id;
  other = (await q<{ id: string }>({ userId: stranger }, "select public.create_workspace('Other', 'other') as id"))[0]!.id;
  await db.query("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')", [ws, viewer]);
});

describe("business profile branding", () => {
  it("saves a logo in the workspace's own folder and brand colours", async () => {
    const path = `ws/${ws}/logo.png`;
    await q({ userId: owner }, "update public.business_profiles set logo_path = $2, brand_colors = '{#112233,#aabbcc}' where workspace_id = $1", [ws, path]);
    const [row] = await q<{ logo_path: string; brand_colors: string[] }>({ userId: owner }, "select logo_path, brand_colors from public.business_profiles where workspace_id = $1", [ws]);
    expect(row).toEqual({ logo_path: path, brand_colors: ["#112233", "#aabbcc"] });
  });

  it("rejects a logo from another workspace's folder and bad colours", async () => {
    await expect(q({ userId: owner }, "update public.business_profiles set logo_path = $2 where workspace_id = $1", [ws, `ws/${other}/logo.png`])).rejects.toThrow(/check constraint/);
    await expect(q({ userId: owner }, "update public.business_profiles set brand_colors = '{red}' where workspace_id = $1", [ws])).rejects.toThrow(/check constraint/);
    await expect(
      q({ userId: owner }, "update public.business_profiles set brand_colors = '{#000000,#111111,#222222,#333333,#444444,#555555}' where workspace_id = $1", [ws]),
    ).rejects.toThrow(/check constraint/);
    await q({ userId: owner }, "update public.business_profiles set brand_colors = '{}' where workspace_id = $1", [ws]);
  });

  it("is a public bucket only editors of the workspace write to", async () => {
    const [bucket] = await q<{ public: boolean }>({ role: "service_role" }, "select public from storage.buckets where id = 'brand-assets'");
    expect(bucket?.public).toBe(true);
    await q({ userId: owner }, "insert into storage.objects (bucket_id, name) values ('brand-assets', $1)", [`ws/${ws}/a.png`]);
    await expect(q({ userId: viewer }, "insert into storage.objects (bucket_id, name) values ('brand-assets', $1)", [`ws/${ws}/b.png`])).rejects.toThrow(/row-level security/);
    await expect(q({ userId: stranger }, "insert into storage.objects (bucket_id, name) values ('brand-assets', $1)", [`ws/${ws}/c.png`])).rejects.toThrow(/row-level security/);
  });
});
