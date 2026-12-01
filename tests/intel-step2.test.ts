// Intelligence step 2 in the database (supabase/migrations/20261202300000_intel_more_signals.sql
// and 20261202301000_intel_tenders_mentions.sql): the lists that are extended from what is
// there, the new tables' row-level security, and the status functions.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import { DEFAULT_STRENGTH, SIGNAL_KINDS } from "../packages/leads/src/intent";

let db: PGlite;
let owner: string;
let outsider: string;
let ws: string;
let company: string;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const constraintValues = async (con: string) => {
  const def = (await svc<{ def: string }>("select pg_get_constraintdef(oid) as def from pg_constraint where conname = $1", [con]))[0]!.def;
  return [...def.matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]!).concat(/'\{([a-z0-9_,]*)\}'/.exec(def)?.[1]?.split(",") ?? []);
};

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@example.com");
  outsider = await createUser(db, "outsider@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
  company = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, domain, website) values ($1, 'Shetland Islands Council', 'shetland.gov.uk', 'https://www.shetland.gov.uk') returning id", [ws]))[0]!.id;
}, 120_000);

describe("lists extended from what is there", () => {
  it("every signal kind is allowed and has the default strength kinds.ts says", async () => {
    const kinds = await constraintValues("company_signals_kind_check");
    for (const k of SIGNAL_KINDS) {
      expect(kinds).toContain(k);
      expect((await svc<{ s: number }>("select public.intent_default_strength($1) s", [k]))[0]!.s).toBeCloseTo(DEFAULT_STRENGTH[k], 6);
    }
  });

  it("detectors, tool groups, the SAM.gov key slot and the mentions search purpose", async () => {
    expect(await constraintValues("company_intent_checks_detector_check")).toEqual(expect.arrayContaining(["sec", "dns", "hackernews", "financials", "team_page", "social", "compliance"]));
    expect(await constraintValues("company_tools_grp_check")).toEqual(expect.arrayContaining(["crm", "hosting", "cms", "payments", "consent", "other"]));
    expect(await constraintValues("platform_secrets_provider_check")).toEqual(expect.arrayContaining(["serper", "companies_house", "spamhaus_dqs", "sam_gov"]));
    expect(await constraintValues("web_search_usage_purpose_check")).toEqual(expect.arrayContaining(["news", "directory", "mentions"]));
    const kinds = async (d: string) => (await svc<{ k: string[] }>("select public.intent_detector_kinds($1) k", [d]))[0]!.k;
    expect(await kinds("social")).toEqual(["mention", "hiring", "leadership"]);
    expect(await kinds("compliance")).toEqual(["compliance", "competitor"]);
    expect(await kinds("sec")).toEqual(["funding", "leadership"]);
  });

  it("a workspace can weigh and turn off the new kinds", async () => {
    const saved = await as(db, { userId: owner }, async (tx) =>
      (await tx.query<{ s: { weights: Record<string, number>; watch: Record<string, boolean> } }>("select public.save_intent_settings($1, $2, $3, '{}', true) s", [ws, JSON.stringify({ tender: 1, mention: 0.2 }), JSON.stringify({ competitor: false })])).rows[0]!.s,
    );
    expect(saved.weights).toEqual({ tender: 1, mention: 0.2 });
    expect(saved.watch).toEqual({ competitor: false });
  });
});

describe("technology history and reported financials", () => {
  it("every technology in companies.tech is in the history, with who detected it and a status", async () => {
    await svc("update public.companies set tech = $2::jsonb where id = $1", [company, JSON.stringify([{ name: "WordPress", category: "CMS" }, { name: "jQuery", category: "JavaScript library" }, { name: "Google Workspace", category: "Email hosting", source: "dns" }])]);
    const rows = await svc<{ name: string; grp: string; detected_by: string; status: string; category: string }>("select name, grp, detected_by, status, category from public.company_tools where company_id = $1 order by lower(name)", [company]);
    expect(rows).toEqual([
      { name: "Google Workspace", grp: "other", detected_by: "dns", status: "active", category: "Email hosting" },
      { name: "jQuery", grp: "other", detected_by: "website", status: "active", category: "JavaScript library" },
      { name: "WordPress", grp: "cms", detected_by: "website", status: "active", category: "CMS" },
    ]);
    await svc("update public.company_tools set missing = 1 where company_id = $1 and name = 'jQuery'", [company]);
    await svc("update public.company_tools set removed_at = now() where company_id = $1 and name = 'WordPress'", [company]);
    expect((await svc<{ name: string; status: string }>("select name, status from public.company_tools where company_id = $1 and name <> 'Google Workspace' order by lower(name)", [company])).map((r) => r.status)).toEqual(["unconfirmed", "removed"]);
  });

  it("company_financials holds reported figures only, one per period, for members", async () => {
    const insert = (basis = "reported", value = 100) =>
      svc("insert into public.company_financials (workspace_id, company_id, source, metric, period_start, period_end, value, currency, basis, concept, source_url) values ($1, $2, 'sec_edgar', 'revenue', '2025-01-01', '2025-12-31', $4, 'USD', $3, 'us-gaap:Revenues', 'https://www.sec.gov/x')", [ws, company, basis, value]);
    await insert();
    await expect(insert("reported", 200)).rejects.toThrow(/duplicate key/);
    await expect(insert("estimated")).rejects.toThrow(/check constraint/);
    const seen = (who: string) => as(db, { userId: who }, async (tx) => (await tx.query("select value from public.company_financials")).rows.length);
    expect(await seen(owner)).toBe(1);
    expect(await seen(outsider)).toBe(0);
  });
});

describe("tenders and market mentions", () => {
  it("members see the tenders matched to their workspace, and editors save or dismiss them", async () => {
    const tender = (await svc<{ id: string }>(
      "insert into public.tenders (source, notice_id, title, buyer, status, url) values ('find_a_tender', '111450-2026', 'Dry docking', 'Shetland Islands Council', 'open', 'https://www.find-tender.service.gov.uk/Notice/111450-2026') returning id",
    ))[0]!.id;
    const other = (await svc<{ id: string }>("insert into public.tenders (source, notice_id, title, status, url) values ('ted', '1-2026', 'Unmatched', 'open', 'https://ted.europa.eu/en/notice/-/detail/1-2026') returning id"))[0]!.id;
    await svc("insert into public.tender_matches (workspace_id, tender_id, score, terms, reason, company_id) values ($1, $2, 0.45, '{dry docking}', 'Mentions dry docking', $3)", [ws, tender, company]);
    const visible = (who: string) => as(db, { userId: who }, async (tx) => (await tx.query<{ id: string }>("select id from public.tenders")).rows.map((r) => r.id));
    expect(await visible(owner)).toEqual([tender]);
    expect(await visible(outsider)).toEqual([]);
    expect(other).toBeTruthy();
    await as(db, { userId: owner }, (tx) => tx.query("select public.set_tender_status($1, $2, 'saved')", [ws, tender]));
    expect((await svc<{ status: string }>("select status from public.tender_matches where tender_id = $1", [tender]))[0]!.status).toBe("saved");
    await expect(as(db, { userId: outsider }, (tx) => tx.query("select public.set_tender_status($1, $2, 'dismissed')", [ws, tender]))).rejects.toThrow(/Only people who can edit/);
    await expect(as(db, { userId: owner }, (tx) => tx.query("update public.tender_matches set status = 'dismissed'"))).rejects.toThrow(/permission denied/);
  });

  it("market mentions: one per post per workspace", async () => {
    const add = () => svc("insert into public.market_mentions (workspace_id, platform, kind, topic, title, url, url_key, query) values ($1, 'reddit', 'looking', 'bookkeeping', 'Looking for a bookkeeper', 'https://www.reddit.com/r/x/comments/1/', 'reddit.com/r/x/comments/1', 'q') on conflict (workspace_id, url_key) do nothing returning id", [ws]);
    const [m] = await add();
    expect(await add()).toEqual([]);
    await as(db, { userId: owner }, (tx) => tx.query("select public.set_market_mention_status($1, 'dismissed')", [(m as { id: string }).id]));
    expect((await svc<{ status: string }>("select status from public.market_mentions"))[0]!.status).toBe("dismissed");
  });
});
