// Each assistant tool's role and confirmation class, and that the tools call
// the existing actions (mocked here) as the person, with undo where the
// action can be undone.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/directory-actions", () => ({ addFromDirectory: vi.fn(async () => ({ ok: "Added 2 people to your leads." })) }));
vi.mock("@/app/leads-enrich-actions", () => ({
  addSelectedToList: vi.fn(async () => ({ ok: "Added" })),
  deleteList: vi.fn(async () => ({ ok: "Deleted" })),
  saveFilterList: vi.fn(async () => ({ ok: "Saved" })),
  saveLeadSettings: vi.fn(async () => ({ ok: "Saved" })),
  setCompanyInList: vi.fn(async () => ({})),
}));
vi.mock("@/app/duplicates-actions", () => ({
  mergeDuplicates: vi.fn(async () => ({ ok: "Merged" })),
  undoMerge: vi.fn(async () => ({ ok: "2 companies back, with 1 person." })),
}));
vi.mock("@/app/manual-run-actions", () => ({ startManualRun: vi.fn(async () => ({ requestId: "job-1" })) }));
vi.mock("@/app/outreach-inbox-actions", () => ({ saveDraft: vi.fn(async () => ({ ok: true })), sendReply: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/app/outreach-campaign-actions", () => ({ createCampaignDraft: vi.fn(async () => ({ id: "11111111-1111-4111-8111-111111111111" })), saveSteps: vi.fn(async () => ({ ok: true })), requestCampaignApproval: vi.fn(async () => ({ ok: "Asked" })) }));
vi.mock("@/app/actions", () => ({ saveBusinessField: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/app/intel-actions", () => ({ saveMonitoringRules: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/app/admin-actions", () => ({ saveSetting: vi.fn(async () => ({ ok: "Setting saved." })) }));
vi.mock("@/app/user-settings-actions", () => ({ setMyAlertPrefs: vi.fn(async () => ({ ok: true })) }));
const engineCalls: { path: string; body: unknown }[] = [];
vi.mock("@/desktop/data/engine", () => ({
  engineApi: vi.fn(async (path: string, body?: unknown) => {
    engineCalls.push({ path, body });
    if (path === "/__climbos/models")
      return {
        manager: {
          recommended: { missing: ["e5-small", "qwen3.5-2b"], missingBytes: 1_416_000_000, ready: 0, features: 9 },
          models: [
            { name: "e5-small", label: "Multilingual E5 small", bytes: 135e6, status: "not_downloaded" },
            { name: "qwen3.5-2b", label: "Qwen3.5 2B", bytes: 1.28e9, status: "not_downloaded", removed: { by: "Ana" } },
            { name: "qwen3.5-9b", label: "Qwen3.5 9B", bytes: 5.68e9, status: "ready", uses: [{ label: "Explain an opportunity" }] },
          ],
          storage: { unfinished: [{ label: "Gemma 4 12B", why: "Stopped trial download", bytes: 1.5e9, active: false }] },
          unused: { names: ["qwen3.5-9b"], bytes: 5.68e9 },
        },
      };
    if (path === "/__climbos/models/remove") return {};
    if (path === "/__climbos/models/cleanup") return { freed: 1.5e9 };
    if (path === "/__climbos/models/install-recommended") return { queued: ["Multilingual E5 small", "Qwen3.5 2B"], queuedBytes: 1_416_000_000, skipped: [] };
    throw new Error(path);
  }),
}));
vi.mock("@/app/advisor-actions", () => ({ askAdvisor: vi.fn(async () => ({ ok: "22222222-2222-4222-8222-222222222222" })) }));

import { addFromDirectory } from "@/app/directory-actions";
import { undoMerge } from "@/app/duplicates-actions";
import { saveBusinessField } from "@/app/actions";
import { saveSetting } from "@/app/admin-actions";
import { startManualRun } from "@/app/manual-run-actions";
import { createCampaignDraft, saveSteps } from "@/app/outreach-campaign-actions";
import { confirmClassOf, offered, registry, toolSpecs, type ToolCtx } from "./registry";
import { contextFromRoute } from "./page-context";
import { TOOLS } from "./tools";

const reg = registry(TOOLS);
const tool = (name: string) => reg.get(name)!;

/** What each tool needs: the owner's four "always ask first" classes, and the least role. */
const EXPECTED: Record<string, { role: "member" | "admin" | "owner"; confirm: string; paid?: string }> = {
  smart_search: { role: "member", confirm: "none" },
  search_directory: { role: "member", confirm: "none" },
  search_leads: { role: "member", confirm: "none" },
  explain_record: { role: "member", confirm: "none" },
  add_to_leads: { role: "member", confirm: "none" },
  add_to_list: { role: "member", confirm: "none" },
  create_list: { role: "member", confirm: "none" },
  enrich: { role: "member", confirm: "none", paid: "spend" },
  check_intent: { role: "member", confirm: "none", paid: "spend" },
  merge_duplicates: { role: "member", confirm: "delete_merge" },
  bulk_merge_directory: { role: "admin", confirm: "delete_merge" },
  undo_merge: { role: "member", confirm: "delete_merge" },
  draft_reply: { role: "member", confirm: "none" },
  create_campaign_draft: { role: "member", confirm: "none" },
  request_campaign_approval: { role: "member", confirm: "send" },
  send_reply: { role: "admin", confirm: "send" },
  update_business_field: { role: "member", confirm: "settings" },
  update_monitoring_rules: { role: "admin", confirm: "settings" },
  toggle_data_source: { role: "admin", confirm: "settings" },
  set_limits: { role: "admin", confirm: "settings" },
  set_my_alerts: { role: "member", confirm: "settings" },
  ask_advisor: { role: "member", confirm: "spend" },
  navigate: { role: "member", confirm: "none" },
  open_record: { role: "member", confirm: "none" },
  sync_status: { role: "member", confirm: "none" },
  download_recommended_models: { role: "admin", confirm: "settings" },
  remove_models: { role: "admin", confirm: "delete_merge" },
};

type Q = { table: string; filters: unknown[] };
function fakeSupabase(rows: Record<string, unknown> = {}) {
  const calls: Q[] = [];
  const chain = (table: string) => {
    const q: Q = { table, filters: [] };
    calls.push(q);
    const c: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "order", "limit", "or", "is", "not"]) c[m] = (...a: unknown[]) => (q.filters.push([m, ...a]), c);
    c.maybeSingle = async () => ({ data: rows[table] ?? null });
    c.then = (res: (v: unknown) => void) => res({ data: Array.isArray(rows[table]) ? rows[table] : [] });
    return c;
  };
  return { from: chain, rpc: vi.fn(async (name: string) => ({ data: rows[`rpc:${name}`] ?? null, error: null })), calls };
}

function ctx(over: Partial<ToolCtx> = {}, rows: Record<string, unknown> = {}): ToolCtx {
  return { slug: "acme", workspaceId: "ws-1", role: "member", userId: "u", supabase: fakeSupabase(rows) as never, desktop: true, navigate: vi.fn(), page: contextFromRoute("/app/acme/leads/companies"), progress: vi.fn(), ...over };
}

beforeEach(() => vi.clearAllMocks());

describe("assistant tools", () => {
  it("remove_models says what goes, the space and which features use the cloud, before it removes or cleans up", async () => {
    const t = tool("remove_models");
    const c = ctx({ role: "admin" });
    const card = await t.describe!({ action: "remove", models: ["Qwen3.5 9B"] }, c);
    expect(card).toMatchObject({ title: "Remove 1 model (frees 5.7 GB)", confirmLabel: "Remove" });
    expect(card.lines[0]).toBe("Qwen3.5 9B · 5.7 GB · Explain an opportunity will use cloud AI");
    expect(await t.run({ action: "remove", models: ["qwen3.5-9b"] }, c)).toMatchObject({ ok: true, summary: "Removed Qwen3.5 9B." });
    expect(engineCalls.at(-1)).toEqual({ path: "/__climbos/models/remove", body: { name: "qwen3.5-9b" } });
    const clean = await t.describe!({ action: "cleanup" }, c);
    expect(clean).toMatchObject({ title: "Clean up 1.5 GB of unfinished downloads", lines: ["Gemma 4 12B · Stopped trial download · 1.5 GB"] });
    expect(await t.run({ action: "cleanup" }, c)).toMatchObject({ ok: true, summary: "Cleaned up 1.5 GB of unfinished downloads." });
    expect((await t.describe!({ action: "unused" }, c)).title).toBe("Remove 1 model (frees 5.7 GB)");
  });

  it("download_recommended_models says what it downloads first, then queues them and opens Admin › Local AI models", async () => {
    const t = tool("download_recommended_models");
    const c = ctx({ role: "admin" });
    const card = await t.describe!({}, c);
    expect(card).toMatchObject({ title: "Download 2 recommended models (1.4 GB)", confirmLabel: "Download them" });
    expect(card.lines).toContain("Multilingual E5 small, Qwen3.5 2B");
    expect(card.lines).toContain("Includes Qwen3.5 2B (removed by Ana): downloading brings it back.");
    const out = await t.run({}, c);
    expect(out).toMatchObject({ ok: true, summary: "Downloading 2 models (1.4 GB), one at a time. Progress is on Admin › Local AI models." });
    expect(engineCalls.at(-1)).toEqual({ path: "/__climbos/models/install-recommended", body: {} });
    expect(c.navigate).toHaveBeenCalledWith("/admin/models");
  });

  it("lists every tool with its role and confirmation class", () => {
    expect([...reg.keys()].sort()).toEqual(Object.keys(EXPECTED).sort());
    for (const [name, e] of Object.entries(EXPECTED)) {
      const t = tool(name);
      expect(t.role, name).toBe(e.role);
      const free = t.input.safeParse({ target: { company_ids: ["11111111-1111-4111-8111-111111111111"] }, include_paid: false });
      expect(confirmClassOf(t, free.success ? free.data : {}), name).toBe(e.confirm);
      if (e.paid) expect(confirmClassOf(t, { include_paid: true }), `${name} paid`).toBe(e.paid);
      // Everything that can ask first says exactly what will happen.
      if (e.confirm !== "none" || e.paid) expect(typeof t.describe, name).toBe("function");
      // Every action is audited; reads aren't.
      expect(t.kind, name).toBe(["smart_search", "search_directory", "search_leads", "explain_record", "navigate", "open_record", "sync_status"].includes(name) ? "read" : "act");
    }
  });

  it("offers Members no admin tools, Admins all of them, and the website no Mac-only ones", () => {
    const member = toolSpecs(reg, "member", true).map((t) => t.name);
    for (const n of ["bulk_merge_directory", "send_reply", "update_monitoring_rules", "toggle_data_source", "set_limits", "download_recommended_models", "remove_models"]) expect(member).not.toContain(n);
    expect(toolSpecs(reg, "admin", true)).toHaveLength(reg.size);
    expect(toolSpecs(reg, "owner", false).map((t) => t.name)).not.toContain("sync_status");
    expect(toolSpecs(reg, "owner", false).map((t) => t.name)).not.toContain("download_recommended_models");
    expect(offered(tool("bulk_merge_directory"), "admin", false)).toBe(false);
    // Every schema is a JSON Schema object the model can read.
    for (const s of toolSpecs(reg, "owner", true)) expect(s.parameters.type, s.name).toBe("object");
  });

  it("no tool takes or sets a key, password or token", () => {
    for (const s of toolSpecs(reg, "owner", true)) expect(JSON.stringify(s.parameters), s.name).not.toMatch(/api_?key|password|secret|token/i);
  });

  it("add_to_leads calls addFromDirectory as the person", async () => {
    const out = await tool("add_to_leads").run({ person_ids: [11, 12] }, ctx());
    expect(addFromDirectory).toHaveBeenCalledWith("acme", [11, 12]);
    expect(out).toMatchObject({ ok: true, summary: "Added 2 people to your leads." });
  });

  it("update_business_field shows before and after, and its undo puts the old value back", async () => {
    const c = ctx({}, { business_profiles: { goal: "More bookings" } });
    const card = await tool("update_business_field").describe!({ field: "goal", value: "More repeat customers" }, c);
    expect(card.lines).toEqual(["From: More bookings", "To: More repeat customers"]);
    const out = await tool("update_business_field").run({ field: "goal", value: "More repeat customers" }, c);
    expect(saveBusinessField).toHaveBeenLastCalledWith("acme", "goal", "More repeat customers");
    if (!out.ok || !out.undo) throw new Error("no undo");
    expect((await out.undo.run(c)).ok).toBe(true);
    expect(saveBusinessField).toHaveBeenLastCalledWith("acme", "goal", "More bookings");
  });

  it("toggle_data_source switches with saveSetting and undoes to the earlier value", async () => {
    const c = ctx({ role: "admin" }, { "rpc:admin_get_settings": [{ key: "source_hunter", value: true }] });
    const out = await tool("toggle_data_source").run({ source: "hunter", on: false }, c);
    const fd = vi.mocked(saveSetting).mock.calls[0]![1] as FormData;
    expect([fd.get("key"), fd.get("value")]).toEqual(["source_hunter", "false"]);
    if (!out.ok || !out.undo) throw new Error("no undo");
    await out.undo.run(c);
    const back = vi.mocked(saveSetting).mock.calls[1]![1] as FormData;
    expect(back.get("value")).toBe("true");
  });

  it("enrich without paid lookups starts a free run straight away", async () => {
    const c = ctx({}, { job_requests: { status: "done", result: { summary: "Enriched 1 company." } } });
    const out = await tool("enrich").run({ target: { company_ids: ["11111111-1111-4111-8111-111111111111"] }, include_paid: false }, c);
    expect(startManualRun).toHaveBeenCalledWith({ slug: "acme", kind: "enrich", target: { company_ids: ["11111111-1111-4111-8111-111111111111"] }, includePaid: false, force: false, dryRun: false });
    expect(out).toMatchObject({ ok: true, summary: "Enriched 1 company." });
  });

  it("an enrich handed back while still running reloads the page when the job ends (docs/action-results.md)", async () => {
    vi.useFakeTimers();
    try {
      const rows: Record<string, unknown> = { job_requests: { status: "running", result: null, progress: { stage: "Reading websites" } } };
      const refresh = vi.fn();
      const c = ctx({ refresh }, rows);
      const run = tool("enrich").run({ target: { company_ids: ["11111111-1111-4111-8111-111111111111"] }, include_paid: false }, c);
      await vi.advanceTimersByTimeAsync(91_000);
      expect(await run).toMatchObject({ ok: true, summary: expect.stringContaining("in the background") });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(refresh).not.toHaveBeenCalled();
      rows.job_requests = { status: "done", result: { summary: "Enriched 1 company." } };
      await vi.advanceTimersByTimeAsync(4_000);
      expect(refresh).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(refresh).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("enrich with paid lookups shows the estimate first (a dry run)", async () => {
    const c = ctx({ role: "admin" }, { job_requests: { status: "done", result: { include_paid_allowed: true, estimate: { toRun: 3, fresh: 0, fits: true, rows: [{ provider: "Hunter", calls: 3, left: 497 }] } } } });
    const card = await tool("enrich").describe!({ target: { company_ids: ["11111111-1111-4111-8111-111111111111"] }, include_paid: true }, c);
    expect(vi.mocked(startManualRun).mock.calls[0]![0]).toMatchObject({ dryRun: true });
    expect(card.cost).toBe("Up to 3 Hunter lookups (497 left this month)");
  });

  it("create_campaign_draft makes a draft and saves its steps; nothing sends", async () => {
    const out = await tool("create_campaign_draft").run({ name: "Austin dentists", steps: [{ subject: "Hi", body: "Hello {{first_name}}", delay_days: 5 }, { subject: "Re: Hi", body: "Following up", delay_days: 3 }] }, ctx());
    expect(createCampaignDraft).toHaveBeenCalledWith("acme", "Austin dentists");
    expect(vi.mocked(saveSteps).mock.calls[0]![2]).toEqual([{ subject: "Hi", body: "Hello {{first_name}}", delay_days: 0 }, { subject: "Re: Hi", body: "Following up", delay_days: 3 }]);
    expect(out).toMatchObject({ ok: true });
    expect((out as { summary: string }).summary).toContain("Nothing is sent until it's approved");
  });

  it("navigate opens only climbOS's own pages", async () => {
    const c = ctx();
    expect(await tool("navigate").run({ path: "/app/<slug>/leads/companies" }, c)).toMatchObject({ ok: true });
    expect(c.navigate).toHaveBeenCalledWith("/app/acme/leads/companies");
    for (const bad of ["https://evil.example", "//evil.example", "/app/acme/../../etc", "javascript:alert(1)"]) expect(await tool("navigate").run({ path: bad }, c), bad).toMatchObject({ ok: false });
  });

  it("smart_search reads plain language into the page's own chips and opens the page with them", async () => {
    const c = ctx();
    const out = await tool("smart_search").run({ query: "marketing managers in Texas with an email", page: "find", open: true }, c);
    if (!out.ok) throw new Error(out.error);
    const data = out.data as { page: string; chips: { filter: string; values: string[] }[] };
    expect(data.page).toBe("find");
    expect(data.chips.map((x) => x.filter)).toEqual(expect.arrayContaining(["State", "Email"]));
    expect(vi.mocked(c.navigate).mock.calls[0]![0]).toMatch(/^\/app\/acme\/leads\/directory\/search\?/);
    // On a list page it reads for that page (Companies here, from the route).
    const onCompanies = await tool("smart_search").run({ query: "hot companies", open: false }, c);
    expect((onCompanies as { data: { page: string } }).data.page).toBe("companies");
    expect((onCompanies as { link: { href: string } }).link.href).toContain("intent=hot");
  });

  it("navigate opens Intent and Tenders where they live now, under Signals, keeping their filters", async () => {
    const c = ctx();
    await tool("navigate").run({ path: "/app/<slug>/leads/intent?band=hot" }, c);
    expect(c.navigate).toHaveBeenLastCalledWith("/app/acme/leads/signals?view=intent&band=hot");
    await tool("navigate").run({ path: "/app/acme/leads/tenders" }, c);
    expect(c.navigate).toHaveBeenLastCalledWith("/app/acme/leads/signals?view=tenders");
    await tool("navigate").run({ path: "/app/acme/leads/signals?view=mentions" }, c);
    expect(c.navigate).toHaveBeenLastCalledWith("/app/acme/leads/signals?view=mentions");
  });

  it("open_record opens a company's section in its tab group", async () => {
    const c = ctx();
    const id = "11111111-2222-4333-8444-555555555555";
    await tool("open_record").run({ type: "company", id }, c);
    expect(c.navigate).toHaveBeenLastCalledWith(`/app/acme/leads/companies/${id}`);
    await tool("open_record").run({ type: "company", id, section: "people" }, c);
    expect(c.navigate).toHaveBeenLastCalledWith(`/app/acme/leads/companies/${id}?tab=contacts`);
    await tool("open_record").run({ type: "company", id, section: "technologies" }, c);
    expect(c.navigate).toHaveBeenLastCalledWith(`/app/acme/leads/companies/${id}?tab=technologies`);
    await tool("open_record").run({ type: "contact", id, section: "deals" }, c);
    expect(c.navigate).toHaveBeenLastCalledWith(`/app/acme/leads/contacts/${id}`);
  });

  it("smart_search reads for Signals' Intent and Tenders views and opens them there", async () => {
    const onIntent = ctx({ page: contextFromRoute("/app/acme/leads/signals?view=intent") });
    const out = await tool("smart_search").run({ query: "hot companies", open: true }, onIntent);
    expect((out as { data: { page: string } }).data.page).toBe("intent");
    expect(vi.mocked(onIntent.navigate).mock.calls[0]![0]).toMatch(/^\/app\/acme\/leads\/signals\?view=intent(&|$)/);
    const c = ctx();
    const tenders = await tool("smart_search").run({ query: "cleaning tenders", page: "tenders", open: false }, c);
    expect((tenders as { link: { href: string } }).link.href).toMatch(/^\/app\/acme\/leads\/signals\?view=tenders/);
    const signals = ctx({ page: contextFromRoute("/app/acme/leads/signals") });
    const s2 = await tool("smart_search").run({ query: "funding this month", open: false }, signals);
    expect((s2 as { data: { page: string } }).data.page).toBe("signals");
  });

  it("search_leads and search_directory use smart search for their query", async () => {
    const sb = fakeSupabase({ "rpc:company_search": [], "rpc:climbos_directory_search": { total: 0, people: [] } });
    const c = ctx({ supabase: sb as never });
    const leads = await tool("search_leads").run({ query: "hot companies", sort: "score", limit: 5 }, c);
    expect(leads.ok).toBe(true);
    const f = (sb.rpc.mock.calls as unknown as [string, unknown][]).find((x) => x[0] === "company_search")![1] as unknown as { f: Record<string, unknown> };
    expect(f.f).toMatchObject({ intent_lo: 60 });
    await tool("search_directory").run({ query: "marketing managers in Texas", limit: 5 }, c);
    const body = (sb.rpc.mock.calls as unknown as [string, unknown][]).find((x) => x[0] === "climbos_directory_search")![1] as unknown as { person?: { states?: string[] } };
    expect(body.person?.states?.length).toBeGreaterThan(0);
  });

  it("search_directory filters by Time in role and distance, and says how long each person has been in role", async () => {
    const start = new Date(Date.now() - 40 * 86_400_000).toISOString().slice(0, 7);
    const sb = fakeSupabase({ "rpc:climbos_directory_search": { total: 1, people: [{ id: 7, full_name: "Ann Ash", job_title: "CTO", job_start_date: start, company: null }] } });
    const c = ctx({ supabase: sb as never });
    const r = await tool("search_directory").run({ time_in_role: "3m", near: "Austin", within: 50, unit: "mi", limit: 5 }, c);
    const body = (sb.rpc.mock.calls as unknown as [string, unknown][]).find((x) => x[0] === "climbos_directory_search")![1] as { person?: Record<string, unknown> };
    expect(body.person?.timeInRole).toEqual({ preset: "3m" });
    expect(body.person?.near).toMatchObject({ lat: 30.27, lng: -97.74, km: 80.5, unit: "mi", label: "Austin, Texas" });
    expect((r as { data: { people: { in_role: string }[] } }).data.people[0]!.in_role).toMatch(/^In role since [A-Z][a-z]{2} \d{4} \(/);
    // A custom range, and the query read by smart search.
    await tool("search_directory").run({ query: "CTOs who started this year", started_to: "2026-06-30", limit: 5 }, c);
    const b2 = (sb.rpc.mock.calls as unknown as [string, unknown][]).filter((x) => x[0] === "climbos_directory_search").at(-1)![1] as { person?: Record<string, unknown> };
    expect(b2.person?.timeInRole).toBeTruthy();
    expect(await tool("search_directory").run({ near: "Xyzzyville", limit: 5 }, c)).toMatchObject({ ok: false });
  });

  it("explain_record names people new in their role", async () => {
    const start = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
    const c = ctx({}, { companies: { id: "c1", name: "Acme" }, contacts: [{ id: "p1", full_name: "Ann Ash", role: "CTO", job_start_date: start }, { id: "p2", full_name: "Bob Old", role: "CFO", job_start_date: "2015" }] });
    const r = await tool("explain_record").run({ company_id: "11111111-1111-4111-8111-111111111111" }, c);
    expect(r.ok).toBe(true);
    expect((r as { summary: string }).summary).toMatch(/New in role: Ann Ash \(CTO\), since [A-Z][a-z]{2} \d{4}/);
    expect((r as { data: { people_in_role: unknown[] } }).data.people_in_role).toHaveLength(2);
  });

  describe("undo_merge", () => {
    const LOG = "33333333-3333-4333-8333-333333333333";
    const merge = (over: Record<string, unknown> = {}) => ({
      id: LOG,
      kind: "companies",
      keep_id: "44444444-4444-4444-8444-444444444444",
      keep_name: "Acme",
      merged_ids: ["55555555-5555-4555-8555-555555555555"],
      merged_names: ["Acme Ltd"],
      moved: { "public.contacts": 2 },
      merged_by: "u",
      merged_at: new Date().toISOString(),
      undo_until: new Date(Date.now() + 86_400_000).toISOString(),
      undone_at: null,
      undone_by: null,
      undo_result: null,
      ...over,
    });

    it("asks first (delete or merge class), saying what comes back, then undoes as the person", async () => {
      const c = ctx({}, { merge_log: merge() });
      const card = await tool("undo_merge").describe!({ scope: "workspace" }, c);
      expect(card.title).toBe("Undo the merge into Acme");
      expect(card.lines.join(" ")).toContain("Acme Ltd comes back as a separate company, as it was, with its 2 people");
      expect(card.irreversible).toBeFalsy();
      const out = await tool("undo_merge").run({ scope: "workspace" }, c);
      expect(undoMerge).toHaveBeenCalledWith("acme", LOG);
      expect(out).toMatchObject({ ok: true, summary: "2 companies back, with 1 person." });
    });

    it("refuses a merge older than 30 days or already undone", async () => {
      await expect(tool("undo_merge").describe!({ scope: "workspace", id: LOG }, ctx({}, { merge_log: merge({ undo_until: new Date(Date.now() - 1000).toISOString() }) }))).rejects.toThrow(/30 days/);
      await expect(tool("undo_merge").describe!({ scope: "workspace", id: LOG }, ctx({}, { merge_log: merge({ undone_at: new Date().toISOString() }) }))).rejects.toThrow(/already undone/);
      expect(await tool("undo_merge").run({ scope: "workspace", id: LOG }, ctx({}, { merge_log: merge({ undone_at: new Date().toISOString() }) }))).toMatchObject({ ok: false });
      expect(undoMerge).not.toHaveBeenCalled();
    });

    it("Directory merges: Owners and Admins in the Mac app only, as Admin › Directory", async () => {
      const entry = "66666666-6666-4666-8666-666666666666";
      await expect(tool("undo_merge").describe!({ scope: "directory", id: entry }, ctx({ role: "member" }))).rejects.toThrow(/Owners and Admins/);
      await expect(tool("undo_merge").describe!({ scope: "directory", id: entry }, ctx({ role: "admin", desktop: false }))).rejects.toThrow(/Mac app/);
      const sb = fakeSupabase({ "rpc:climbos_directory_unmerge": { count: 755, people: 755, companies: 0, records: 1510, groups: 755, inline: false, examples: [{ a: { key: "e:jo@x.com", name: "Jo" }, b: { key: "e:j@x.com", name: null } }] } });
      const c = ctx({ role: "admin", supabase: sb as never });
      const card = await tool("undo_merge").describe!({ scope: "directory", id: entry }, c);
      expect(card.title).toBe("Undo 755 Directory merges");
      expect(card.lines[0]).toBe("755 merged records split back into 1,510 records.");
      expect(sb.rpc).toHaveBeenCalledWith("climbos_directory_unmerge", { entry, dry_run: true });
    });

    it("merge_duplicates says it can be undone, and offers Undo for the merge it made", async () => {
      const c = ctx({}, { merge_log: { id: LOG } });
      const card = await tool("merge_duplicates").describe!({ kind: "companies", ids: ["44444444-4444-4444-8444-444444444444", "55555555-5555-4555-8555-555555555555"], keep: "44444444-4444-4444-8444-444444444444" }, c);
      expect(card.lines).toContain("You can undo this for 30 days in the merge log.");
      expect(card.irreversible).toBeFalsy();
      const out = await tool("merge_duplicates").run({ kind: "companies", ids: ["44444444-4444-4444-8444-444444444444", "55555555-5555-4555-8555-555555555555"], keep: "44444444-4444-4444-8444-444444444444" }, c);
      if (!out.ok || !out.undo) throw new Error("no undo");
      expect(await out.undo.run(c)).toMatchObject({ ok: true });
      expect(undoMerge).toHaveBeenCalledWith("acme", LOG);
    });
  });
});
