// The playbook migrations compose: journeys (20261130230000), content
// (231000), pages (232000) and site (233000) each extend
// playbook_run_items_kind_check by reading the constraint already there, site
// adds playbook_titles to ai_runs_feature_check and ai_feature_cost(), and the
// undo fixes (240000, 250000) replace undo_playbook_run(). After the whole
// chain, every item kind the run screen labels and every AI feature the app
// prices must be allowed, at the app's prices.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, freshDatabase } from "./db";
import { ITEM_LABELS } from "../packages/runs/src";
import { AI_FEATURES } from "../apps/web/src/lib/ai-features";

let db: PGlite;
const svc = { role: "service_role" as const };
const one = async <T>(sql: string, args: unknown[] = []) => (await as(db, svc, (tx) => tx.query<T>(sql, args))).rows[0] as T;

/** The values a `check (x = any (array[...]))` or `check (x in (...))` constraint allows. */
async function allowed(constraint: string): Promise<string[]> {
  const def = (await one<{ d: string }>("select pg_get_constraintdef(oid) as d from pg_constraint where conname = $1", [constraint])).d;
  return [...new Set([...def.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!).concat(...[...def.matchAll(/'\{([a-z_,]*)\}'/g)].map((m) => m[1]!.split(","))))].filter(Boolean).sort();
}

beforeAll(async () => {
  db = await freshDatabase();
});

describe("playbook migrations", () => {
  it("run in order: content, pages, site, then the two undo fixes", () => {
    const files = readdirSync(join(__dirname, "../supabase/migrations")).filter((f) => f.endsWith(".sql")).sort();
    const at = (prefix: string) => files.findIndex((f) => f.startsWith(prefix));
    const order = ["20261130230000_pb_journeys", "20261130231000_pb_content", "20261130232000_pb_pages", "20261130233000_pb_site", "20261130240000_undo_keeps_emailed_contacts", "20261130250000_undo_counts_from_items"].map(at);
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("allows exactly the item kinds the run screen labels, from every branch", async () => {
    const kinds = await allowed("playbook_run_items_kind_check");
    expect(kinds).toEqual(Object.keys(ITEM_LABELS).sort());
    // Spelled out, so a kind dropped from both sides still fails here.
    for (const k of ["list", "list_member", "company", "contact", "deal", "deal_stage", "outreach_batch", "partner", "referral_link", "merge", "fix_brief", "note", "journey", "journey_enrollments", "content_item", "landing_page", "experiment", "ad_spend_cap", "notification_pref", "page_draft", "page_edit"])
      expect(kinds).toContain(k);
  });

  it("allows every AI feature the app prices, at the app's prices", async () => {
    expect(await allowed("ai_runs_feature_check")).toEqual(Object.keys(AI_FEATURES).sort());
    for (const [feature, { credits }] of Object.entries(AI_FEATURES)) expect(await one<{ c: number }>("select public.ai_feature_cost($1) as c", [feature])).toEqual({ c: credits });
    for (const f of ["playbook_plan", "playbook_draft", "playbook_titles"]) expect(await one<{ c: number }>("select public.ai_feature_cost($1) as c", [f])).toEqual({ c: 1 });
  });

  it("undo_playbook_run() is the 250000 version: totals counted from the items", async () => {
    const def = (await one<{ d: string }>("select pg_get_functiondef('public.undo_playbook_run(uuid)'::regprocedure) as d")).d;
    expect(def).toContain("x.id = any (handled)");
    expect(def).toContain("Kept: a journey has already emailed them.");
  });
});
