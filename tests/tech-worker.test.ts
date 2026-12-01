// Technology on the worker: the weekly watch saving versions, groups and the
// site read (watch-signals.ts recordWatch), a version becoming outdated as a
// signal, a new rule set as a baseline, gap signals only for matching offers
// (tech-gaps.ts) and the candidates they make (tasks/intel.ts), and the
// Infrastructure reading (infra.ts). Fixtures are named as fixtures.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { recordWatch } from "../apps/worker/src/tasks/watch-signals";
import { generateOpportunities } from "../apps/worker/src/tasks/intel";
import { readInfra, recordInfra } from "../apps/worker/src/infra";
import { loadIntentContext } from "../apps/worker/src/intent";
import { RULESET_VERSION, type DetectedTool } from "../packages/leads/src/tools";

let db: PGlite;
let ws: string;
let owner: string;
const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await svc<T>(sql, params))[0]!;
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
const inTx = <T>(fn: (q: Queryable) => Promise<T>) => db.transaction((tx) => fn(tx as unknown as Queryable)) as Promise<T>;

async function company(name: string) {
  return (await one<{ id: string }>("insert into public.companies (workspace_id, name, domain, website, tech) values ($1, $2, $3, $4, '[]') returning id", [ws, name, `${name}.test`, `https://www.${name}.test/`])).id;
}
const target = (id: string, name: string) => ({ workspace_id: ws, company_id: id, website: `https://www.${name}.test/`, domain: `${name}.test` });
const watch = async (id: string, name: string, tools: DetectedTool[], extra: Record<string, unknown> = {}) =>
  inTx(async (q) => recordWatch(q, target(id, name), { url: `https://www.${name}.test/`, pages: [{ kind: "home", url: `https://www.${name}.test/`, hash: "a".repeat(64), content: "Welcome" }], boards: [] }, undefined, { tools, intent: await loadIntentContext(q, ws), ...extra }));

const wp = (version: string, status: "current" | "outdated" | "eol" | null, confidence = 0.95): DetectedTool => ({
  name: "WordPress",
  group: "cms",
  source: "climbos",
  groups: ["cms"],
  category: "CMS",
  evidence: 'meta generator="WordPress"',
  confidence: 0.9,
  version,
  versionEvidence: `meta generator="WordPress ${version}"`,
  versionConfidence: confidence,
  versionStatus: status,
});

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@example.com");
  await joinTeam(db, owner, "owner");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
}, 120_000);

describe("the weekly watch saves versions, groups and the read", () => {
  it("first check: a baseline (no starts), versions and the read recorded, the summary kept", async () => {
    const id = await company("dentist");
    const added = await watch(id, "dentist", [wp("6.4.2", "outdated"), { name: "HubSpot", group: "email", source: "climbos", groups: ["email", "crm"], category: "Marketing automation" }]);
    expect(added.filter((s) => s.detail.change === "started")).toEqual([]);
    const row = await one<{ version: string; version_status: string; grps: string[] }>("select version, version_status, grps from public.company_tools where company_id = $1 and name = 'WordPress'", [id]);
    expect(row).toEqual({ version: "6.4.2", version_status: "outdated", grps: ["cms"] });
    const c = await one<{ tech_read_at: string | null; tech_pages: number; tech_groups: string[]; tech_outdated: string }>("select tech_read_at, tech_pages, tech_groups, tech_outdated from public.companies where id = $1", [id]);
    expect(c).toMatchObject({ tech_pages: 1, tech_groups: ["cms", "crm", "email"], tech_outdated: "outdated" });
    expect(c.tech_read_at).toBeTruthy();
    expect((await one<{ state: { rules: string } }>("select state from public.company_intent_checks where company_id = $1 and detector = 'tools'", [id])).state.rules).toBe(RULESET_VERSION);
  });

  it("a version that becomes end of life is a technology signal, once", async () => {
    const id = await company("clinic");
    await watch(id, "clinic", [wp("6.4.2", "outdated")]);
    const added = await watch(id, "clinic", [wp("6.4.2", "eol")]);
    const v = added.filter((s) => s.detail.change === "version_eol");
    expect(v.map((s) => [s.kind, s.title])).toEqual([["tool_change", "WordPress 6.4.2 is past its end of life"]]);
    expect((await one<{ category: string }>("select category from public.company_signals where company_id = $1 and detail ->> 'change' = 'version_eol'", [id])).category).toBe("technology");
    expect((await watch(id, "clinic", [wp("6.4.2", "eol")])).filter((s) => s.detail.change === "version_eol")).toEqual([]);
    // A low-confidence reading is never news.
    const unsure = await company("unsure");
    await watch(unsure, "unsure", [wp("6.4.2", "current", 0.5)]);
    expect((await watch(unsure, "unsure", [wp("6.4.2", "eol", 0.5)])).filter((s) => String(s.detail.change).startsWith("version_"))).toEqual([]);
  });

  it("a new rule set is a baseline for starts; then starts count again", async () => {
    const id = await company("shop");
    await watch(id, "shop", [wp("7.1.5", "current")]);
    await svc("update public.company_intent_checks set state = '{\"tools\": 1, \"rules\": \"old\"}' where company_id = $1 and detector = 'tools'", [id]);
    const after = await watch(id, "shop", [wp("7.1.5", "current"), { name: "Klaviyo", group: "email", source: "webappanalyzer" }]);
    expect(after.filter((s) => s.detail.change === "started")).toEqual([]);
    const next = await watch(id, "shop", [wp("7.1.5", "current"), { name: "Klaviyo", group: "email", source: "webappanalyzer" }, { name: "Tidio", group: "chat", source: "climbos" }]);
    expect(next.filter((s) => s.detail.change === "started").map((s) => s.detail.tool)).toEqual(["Tidio"]);
  });

  it("a tool stored under webappanalyzer's spelling is renamed, not stopped and started", async () => {
    const id = await company("agency");
    await svc("insert into public.company_tools (company_id, workspace_id, name, grp, first_seen, last_seen, detected_by) values ($1, $2, 'MailChimp', 'email', '2026-01-01', '2026-11-01', 'webappanalyzer')", [id, ws]);
    await svc("insert into public.company_intent_checks (company_id, workspace_id, detector, state) values ($1, $2, 'tools', $3)", [id, ws, JSON.stringify({ tools: 1, rules: RULESET_VERSION })]);
    const added = await watch(id, "agency", [{ name: "Mailchimp", group: "email", source: "climbos" }]);
    expect(added.filter((s) => s.kind === "tool_change" && s.detail.change !== "gap")).toEqual([]);
    const rows = await svc<{ name: string; first_seen: string }>("select name, first_seen::date::text from public.company_tools where company_id = $1", [id]);
    expect(rows).toEqual([{ name: "Mailchimp", first_seen: "2026-01-01" }]);
  });
});

describe("gaps become opportunities only when an offer matches", () => {
  it("no offers: no gap signals at all", async () => {
    const id = await company("bakery");
    const added = await watch(id, "bakery", [wp("6.4.2", "outdated")]);
    expect(added.filter((s) => s.detail.change === "gap")).toEqual([]);
  });

  it("a missing category and an outdated version, each for the offer that matches, with the evidence and labels", async () => {
    const analytics = (await one<{ id: string }>("insert into public.workspace_offers (workspace_id, name, problems, industries, signals, buyer_titles) values ($1, 'Analytics setup', '{}', '{}', '{}', '{}') returning id", [ws])).id;
    const rebuild = (await one<{ id: string }>("insert into public.workspace_offers (workspace_id, name, problems, industries, signals, buyer_titles) values ($1, 'Website rebuild or maintenance', '{}', '{}', '{}', '{}') returning id", [ws])).id;
    const id = await company("plumber");
    await watch(id, "plumber", [wp("6.4.2", "outdated"), { name: "Cookiebot", group: "consent", source: "climbos" }]);
    const gaps = await svc<{ id: string; title: string; reason: string; detail: { gap: string; offer_ids: string[]; problem_label: string } }>(
      "select id, title, reason, detail from public.company_signals where company_id = $1 and detail ->> 'change' = 'gap' order by title",
      [id],
    );
    expect(gaps.map((g) => [g.detail.gap, g.detail.offer_ids, g.detail.problem_label])).toEqual([
      ["analytics", [analytics], "Observed signal"],
      ["outdated", [rebuild], "AI-inferred problem"],
    ]);
    expect(gaps[0]!.reason).toMatch(/^climbOS read the site on \d{4}-\d{2}-\d{2} and found no analytics tag on 1 page$/);
    // No offer is about consent or CRM: those gaps aren't recorded.
    expect(gaps.some((g) => ["consent", "crm"].includes(g.detail.gap))).toBe(false);

    // Through the existing pipeline: candidates for those offers only, citing the gap evidence.
    await svc("insert into public.company_scores (company_id, workspace_id, opportunity, computed_at) values ($1, $2, 55, now())", [id, ws]);
    await generateOpportunities({ db: workerDb() }, ws, [id]);
    const opps = await svc<{ offer_id: string; problem: string; evidence_ids: string[]; details: { problem: { label: string }; evidence: { text: string; label: string }[] } }>(
      "select offer_id, problem, evidence_ids, details from public.opportunities where company_id = $1 order by problem",
      [id],
    );
    expect(opps.map((o) => [o.offer_id, o.problem, o.details.problem.label])).toEqual([
      [analytics, "No analytics on their website", "Observed signal"],
      [rebuild, "WordPress 6.4.2 is out of date: the site may need maintenance or a rebuild", "AI-inferred problem"],
    ]);
    expect(opps[0]!.evidence_ids).toEqual([gaps[0]!.id]);
    expect(opps[0]!.details.evidence[0]).toMatchObject({ label: "Observed signal", text: expect.stringMatching(/found no analytics tag on 1 page/) });
  });

  it("a gap closes when the site shows the category", async () => {
    const id = (await one<{ id: string }>("select id from public.companies where name = 'plumber'")).id;
    await watch(id, "plumber", [wp("7.1.5", "current"), { name: "Google Analytics", group: "analytics", source: "climbos" }]);
    const statuses = await svc<{ gap: string; status: string }>("select detail ->> 'gap' as gap, status from public.company_signals where company_id = $1 and detail ->> 'change' = 'gap' order by 1", [id]);
    expect(statuses).toEqual([
      { gap: "analytics", status: "expired" },
      { gap: "outdated", status: "expired" },
    ]);
  });

  it("an unread site has no gaps", async () => {
    const id = await company("unread");
    await inTx(async (q) => recordWatch(q, target(id, "unread"), null, undefined, { intent: await loadIntentContext(q, ws) }));
    expect(await svc("select 1 from public.company_signals where company_id = $1 and detail ->> 'change' = 'gap'", [id])).toEqual([]);
    expect((await one<{ r: string | null }>("select tech_read_at r from public.companies where id = $1", [id])).r).toBeNull();
  });
});

describe("the Infrastructure reading", () => {
  it("saves the certificate, redirects and subdomains from the stored readings, with signals", async () => {
    const id = await company("hotel");
    await svc("insert into public.company_intent_checks (company_id, workspace_id, detector, state) values ($1, $2, 'crtsh', $3), ($1, $2, 'dns', $4), ($1, $2, 'wayback', $5)", [
      id,
      ws,
      JSON.stringify({ names: ["book.hotel.test", "*.hotel.test"], at: "2026-11-01" }),
      JSON.stringify({ tools: [], hosts: ["mail.hotel.test"], at: "2026-11-01" }),
      JSON.stringify({ pages: { careers: { url: "https://jobs.hotel.test/", captures: 3, changes: 1, last_change: null } }, at: "2026-11-01" }),
    ]);
    const soon = new Date(Date.now() + 10 * 86_400_000).toISOString();
    const home = { url: "https://www.hotel.test/", status: 200, headers: { server: "nginx", "cf-ray": "abc", "strict-transport-security": "max-age=600" }, redirects: [{ url: "https://hotel.test/", status: 301 }] };
    const calls: string[] = [];
    const reading = await readInfra(home, {
      tls: async (h) => (calls.push(`tls ${h}`), { issuer: "Let's Encrypt", subject: "www.hotel.test", valid_from: "2026-09-01T00:00:00.000Z", valid_to: soon, sans: ["www.hotel.test", "hotel.test"], authorized: true, error: null, protocol: "TLSv1.3" }),
      httpRedirects: async (h) => (calls.push(`http ${h}`), true),
      sleep: async () => undefined,
    });
    expect(calls).toEqual(["tls www.hotel.test", "http www.hotel.test"]);
    const signals = await inTx((q) => recordInfra(q, target(id, "hotel"), reading));
    expect(signals.map((s) => s.detail.change)).toEqual(["certificate_expiring"]);
    const row = await one<{ https: boolean; http_redirects: boolean; cdn: string; hsts: { max_age: number }; subdomains: { name: string; sources: string[] }[]; redirects: unknown[] }>("select * from public.company_infra where company_id = $1", [id]);
    expect(row).toMatchObject({ https: true, http_redirects: true, cdn: "Cloudflare", hsts: { max_age: 600 } });
    expect(row.redirects).toHaveLength(2);
    expect(row.subdomains).toEqual([
      { name: "book.hotel.test", sources: ["crtsh"] },
      { name: "jobs.hotel.test", sources: ["wayback"] },
      { name: "mail.hotel.test", sources: ["dns"] },
      { name: "www.hotel.test", sources: ["certificate"] },
    ]);
    // The CDN changes on the next reading: remembered, and a signal keyed like a tool replacement.
    const moved = await inTx((q) => recordInfra(q, target(id, "hotel"), { ...reading, cdn: "Fastly" }));
    expect(moved.map((s) => s.dedupeKey)).toContain("tool:replace:cloudflare:fastly");
    expect((await one<{ previous_cdn: string; cdn: string }>("select previous_cdn, cdn from public.company_infra where company_id = $1", [id]))).toEqual({ previous_cdn: "Cloudflare", cdn: "Fastly" });
  });
});
