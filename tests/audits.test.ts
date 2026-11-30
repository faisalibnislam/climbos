import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let viewer: string;
let outsider: string;
let ws: string;

const result = (items: unknown[]) =>
  JSON.stringify({
    score: 72,
    stats: { pagesCrawled: 12 },
    issues: [{ code: "missing-title", count: 3 }],
    pages: [],
    plan: { summary: "3 things to fix", items },
  });

const item = (key: string) => ({
  key,
  module: "seo",
  title: `Fix ${key}`,
  why: "Because",
  steps: ["Do it"],
  evidence: [{ kind: "issue", ref: "missing-title", detail: "3 pages" }],
  effort: "low",
  impact: { metric: "organic clicks", low: 2, high: 5, unit: "%" },
  confidence: "medium",
  costCredits: 0,
  score: 1.5,
  needsApproval: false,
});

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  viewer = await createUser(db, "v@example.com");
  outsider = await createUser(db, "x@example.com");
  ws = await as(db, { userId: owner }, async (tx) => {
    const { rows } = await tx.query<{ id: string }>("select public.create_workspace('Acme', 'acme') as id");
    return rows[0].id;
  });
  // "viewer" is a team Member now (there's no read-only role).
  await joinTeam(db, viewer, "member");
});

async function start(userId: string, url = "https://acme.example") {
  return as(db, { userId }, async (tx) => {
    const { rows } = await tx.query<{ id: string }>("select public.start_site_audit($1, $2) as id", [ws, url]);
    return rows[0].id;
  });
}

describe("site audits", () => {
  it("lets people on the team start one, with a real web address", async () => {
    await expect(start(outsider)).rejects.toThrow(/Only owners and editors/);
    const byMember = await start(viewer);
    await as(db, { userId: owner }, (tx) => tx.query("select public.fail_site_audit($1, 'stopped by the test')", [byMember]));
    await expect(start(owner, "javascript:alert(1)")).rejects.toThrow(/does not look right/);
  });

  it("runs one at a time, stores results and the ranked plan, and finishes once", async () => {
    const id = await start(owner);
    await expect(start(owner)).rejects.toThrow(/already running/);

    await as(db, { userId: owner }, (tx) =>
      tx.query("select public.finish_site_audit($1, $2::jsonb)", [id, result([item("titles"), item("speed")])]),
    );
    await expect(
      as(db, { userId: owner }, (tx) => tx.query("select public.finish_site_audit($1, $2::jsonb)", [id, result([])])),
    ).rejects.toThrow(/already finished/);

    const seen = await as(db, { userId: viewer }, async (tx) => {
      const a = await tx.query<{ status: string; score: number }>("select status, score from public.site_audits where id = $1", [id]);
      const p = await tx.query<{ key: string; rank: number }>("select key, rank from public.plan_items where audit_id = $1 order by rank", [id]);
      return { audit: a.rows[0], items: p.rows };
    });
    expect(seen.audit).toEqual({ status: "done", score: 72 });
    expect(seen.items).toEqual([{ key: "titles", rank: 1 }, { key: "speed", rank: 2 }]);
  });

  it("hides audits and plans from outsiders and blocks direct writes", async () => {
    const n = await as(db, { userId: outsider }, async (tx) => {
      const a = await tx.query("select * from public.site_audits");
      const p = await tx.query("select * from public.plan_items");
      return a.rows.length + p.rows.length;
    });
    expect(n).toBe(0);
    await expect(
      as(db, { userId: owner }, (tx) => tx.query("insert into public.site_audits (workspace_id, url) values ($1, 'https://x.example')", [ws])),
    ).rejects.toThrow(/permission denied/);
  });

  it("rejects plan items without evidence", async () => {
    const id = await start(owner);
    const bad = { ...item("no-evidence"), evidence: [] };
    await expect(
      as(db, { userId: owner }, (tx) => tx.query("select public.finish_site_audit($1, $2::jsonb)", [id, result([bad])])),
    ).rejects.toThrow(/check constraint/);
    await as(db, { userId: owner }, (tx) => tx.query("select public.fail_site_audit($1, 'gave up')", [id]));
  });

  it("lets Members accept or dismiss plan items, not outsiders", async () => {
    const itemId = await as(db, { userId: owner }, async (tx) => {
      const { rows } = await tx.query<{ id: string }>("select id from public.plan_items where key = 'titles'");
      return rows[0].id;
    });
    await expect(
      as(db, { userId: outsider }, (tx) => tx.query("select public.set_plan_item_status($1, 'accepted')", [itemId])),
    ).rejects.toThrow(/not found/);
    await as(db, { userId: viewer }, (tx) => tx.query("select public.set_plan_item_status($1, 'accepted')", [itemId]));
    const status = await as(db, { userId: viewer }, async (tx) => {
      const { rows } = await tx.query<{ status: string }>("select status from public.plan_items where id = $1", [itemId]);
      return rows[0].status;
    });
    expect(status).toBe("accepted");
  });
});
