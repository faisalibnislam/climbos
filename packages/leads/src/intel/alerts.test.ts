// Alerts and monitoring rules (pure): which events alert, per-type thresholds, the intent streak,
// the digest's words, macOS grouping, and the rules' cleaning. Every company is a fixture.
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ALERT_RULES,
  DEFAULT_MONITOR,
  alertRulesToStore,
  buildAlerts,
  cleanAlertRules,
  cleanMonitor,
  competitorsToWatch,
  digestEmail,
  intentStreakStart,
  levelOf,
  macNotificationsFor,
  monitorToStore,
  signalStrength,
  type AlertCandidates,
  type SignalCandidate,
} from ".";
import { diffTools } from "../tools";

const sig = (kind: string, extra: Partial<SignalCandidate> = {}): SignalCandidate => ({
  id: `sig-${kind}-${extra.title ?? "x"}`,
  companyId: "c1",
  companyName: "Fixture Acme",
  kind,
  strength: null,
  confidence: null,
  relevance: null,
  title: `${kind} fixture`,
  reason: null,
  detail: null,
  at: "2026-11-30T00:00:00Z",
  ...extra,
});
const none: AlertCandidates = { signals: [], intent: [], jumps: [], tenders: [] };
const ctx = { rules: DEFAULT_ALERT_RULES, monitor: DEFAULT_MONITOR, keywords: ["payroll"] };

describe("signal alerts", () => {
  it("maps kinds to alert types and keeps the event key the signal's id", () => {
    const out = buildAlerts({ ...none, signals: [sig("funding"), sig("leadership"), sig("expansion"), sig("tool_change", { detail: { change: "replaced", tool: "HubSpot", previous_tool: "Pipedrive" } }), sig("launch", { strength: 0.9 })] }, ctx);
    expect(out.map((a) => a.type)).toEqual(["funding", "leadership", "expansion", "tech_replacement", "high_value_signal"]);
    expect(out[0]).toMatchObject({ event_key: "signal:sig-funding-x", level: "very_high", page: "leads/companies/c1", title: "Fixture Acme raised money" });
    expect(out[3]!.title).toBe("Fixture Acme replaced Pipedrive with HubSpot");
  });

  it("a job post alerts only when relevant (scored, or matching the keywords)", () => {
    const out = buildAlerts({ ...none, signals: [sig("hiring", { title: "Hiring a payroll lead" }), sig("hiring", { title: "Hiring a chef" }), sig("hiring", { title: "Hiring an analyst", relevance: 0.8 })] }, ctx);
    expect(out.map((a) => a.title)).toEqual(["Fixture Acme posted a relevant job", "Fixture Acme posted a relevant job"]);
  });

  it("per-type switches and minimum strength, watched categories and kinds turned off", () => {
    const rules = cleanAlertRules({ types: { funding: { on: false }, leadership: { min: "very_high" }, high_value_signal: { min: "low" } } });
    const signals = [sig("funding"), sig("leadership", { strength: 0.7 }), sig("news", { strength: 0.3 })];
    expect(buildAlerts({ ...none, signals }, { ...ctx, rules }).map((a) => a.type)).toEqual(["high_value_signal"]);
    expect(buildAlerts({ ...none, signals }, ctx).map((a) => a.type)).toEqual(["funding", "leadership"]);
    expect(buildAlerts({ ...none, signals }, { ...ctx, monitor: cleanMonitor({ categories: ["funding"] }) }).map((a) => a.type)).toEqual(["funding"]);
    expect(buildAlerts({ ...none, signals }, { ...ctx, watchOff: new Set(["funding"]) }).map((a) => a.type)).toEqual(["leadership"]);
  });

  it("strength is the signal's own, lowered by low confidence", () => {
    expect(signalStrength({ kind: "funding", strength: null, confidence: null })).toBe(0.95);
    expect(signalStrength({ kind: "funding", strength: 0.9, confidence: 0.3 })).toBeCloseTo(0.585, 3);
    expect(levelOf(0.585)).toBe("medium");
    expect(levelOf(0.65)).toBe("high");
    expect(levelOf(0.85)).toBe("very_high");
  });
});

describe("website intent (step 3's engagement signals from the team's own sites)", () => {
  it("High and Very High website days alert; other engagement doesn't", () => {
    const site = (signal: string, band: string, strength: number) => sig("engagement", { title: `${signal} fixture`, source: "site", strength, detail: { event: "site", signal, band } });
    const out = buildAlerts({ ...none, signals: [site("demo_request", "very_high", 1), site("pricing_visit", "high", 0.8), site("content_visit", "low", 0.4), sig("engagement", { strength: 1, detail: { band: "very_high" } })] }, ctx);
    expect(out.map((a) => [a.type, a.level, a.title])).toEqual([
      ["website_intent", "very_high", "Fixture Acme asked for a demo on your website"],
      ["website_intent", "high", "Fixture Acme on your website: pricing_visit fixture"],
    ]);
    const veryHighOnly = cleanAlertRules({ types: { website_intent: { min: "very_high" } } });
    expect(buildAlerts({ ...none, signals: [site("pricing_visit", "high", 0.8)] }, { ...ctx, rules: veryHighOnly })).toEqual([]);
  });
});

describe("score and tender alerts", () => {
  it("newly High intent: the streak start, and only while new", () => {
    const h = [
      { day: "2026-11-20", intent: 40 },
      { day: "2026-11-28", intent: 65 },
      { day: "2026-11-29", intent: 70 },
    ];
    expect(intentStreakStart(h, "2026-11-30", 72, 60)).toBe("2026-11-28");
    expect(intentStreakStart(h, "2026-11-30", 50, 60)).toBeNull();
    expect(intentStreakStart([{ day: "2026-11-01", intent: 90 }], "2026-11-30", 90, 60)).toBeNull();
    const out = buildAlerts({ ...none, intent: [{ companyId: "c1", companyName: "Fixture Acme", band: "very_high", intent: 88, streakStart: "2026-11-28" }] }, ctx);
    expect(out[0]).toMatchObject({ type: "intent_band", event_key: "intent:c1:2026-11-28", level: "very_high", title: "Fixture Acme is now Very High on intent" });
  });

  it("a score jump alerts at the configured size, once a week", () => {
    const jump = { companyId: "c1", companyName: "Fixture Acme", from: 40, to: 58, fromDay: "2026-11-23", day: "2026-11-30" };
    expect(buildAlerts({ ...none, jumps: [jump] }, ctx)).toEqual([]);
    const rules = cleanAlertRules({ score_jump: 15 });
    expect(buildAlerts({ ...none, jumps: [jump] }, { ...ctx, rules })[0]).toMatchObject({ type: "score_jump", event_key: "jump:c1:2026-11-30", title: "Fixture Acme's opportunity score rose 18 points" });
    expect(buildAlerts({ ...none, jumps: [jump], recentJumps: new Set(["c1"]) }, { ...ctx, rules })).toEqual([]);
  });

  it("a tender match alerts by its score", () => {
    const t = { tenderId: "t1", title: "Payroll software", buyer: "Fixture Council", score: 0.7, deadline: "2026-12-20T12:00:00Z", companyId: null, terms: ["payroll"] };
    expect(buildAlerts({ ...none, tenders: [t] }, ctx)[0]).toMatchObject({ type: "tender", event_key: "tender:t1", page: "leads/tenders", body: "Fixture Council. Mentions payroll. Deadline 2026-12-20." });
    expect(buildAlerts({ ...none, tenders: [{ ...t, score: 0.3 }] }, ctx)).toEqual([]);
  });
});

describe("rules", () => {
  it("clean and store only what differs from the defaults", () => {
    expect(cleanAlertRules({ types: { funding: { on: "yes", min: "huge" } }, score_jump: 500 })).toEqual({ ...DEFAULT_ALERT_RULES, scoreJump: 60 });
    expect(alertRulesToStore(cleanAlertRules({ types: { funding: { on: false } } }))).toEqual({ types: { funding: { on: false, min: "medium" } } });
    expect(alertRulesToStore(DEFAULT_ALERT_RULES)).toEqual({});
    const m = cleanMonitor({ scope: "nope", lists: ["not-an-id"], categories: ["funding", "weather"], competitors: ["Rival.Example", "rival.example"], frequency: "daily" });
    expect(m).toEqual({ ...DEFAULT_MONITOR, categories: ["funding"], competitors: ["rival.example"], frequency: "daily" });
    expect(monitorToStore(m)).toEqual({ categories: ["funding"], competitors: ["rival.example"], frequency: "daily" });
    expect(competitorsToWatch(m, [{ domain: "www.rival.example" }, { domain: "other.example" }])).toEqual([{ domain: "www.rival.example" }]);
    expect(competitorsToWatch(DEFAULT_MONITOR, [{ domain: "other.example" }])).toEqual([{ domain: "other.example" }]);
  });
});

describe("delivery", () => {
  const item = (title: string, level = "high") => ({ workspace_slug: "fixture-co", workspace_name: "Fixture Co", type: "funding", level, title, body: "Raised a seed round", link: "/app/fixture-co/leads/companies/c1", created_at: "2026-11-30T08:00:00Z" });

  it("the digest: grouped, linked, with where to stop it; nothing when empty", () => {
    expect(digestEmail([], { name: "Olive Owner", appUrl: "https://climbos.app" })).toBeNull();
    const d = digestEmail([item("Fixture Acme raised money"), item("Fixture Beta raised money", "medium")], { name: "Olive Owner", appUrl: "https://climbos.app" })!;
    expect(d.subject).toBe("2 new alerts: Fixture Acme raised money");
    expect(d.text).toContain("Hi Olive,");
    expect(d.text).toContain("- Fixture Acme raised money (Funding, High)");
    expect(d.text).toContain("https://climbos.app/app/fixture-co/leads/companies/c1");
    expect(d.text).toContain("https://climbos.app/app/fixture-co/settings/notifications");
  });

  it("macOS: High and above only, grouped when many arrive together", () => {
    const a = (id: string, level: string) => ({ id, workspaceSlug: "fixture-co", type: "funding", level, title: `Alert ${id}`, body: null, link: `/app/fixture-co/leads/companies/${id}` });
    expect(macNotificationsFor([a("1", "medium"), a("2", "low")])).toEqual([]);
    expect(macNotificationsFor([a("1", "high"), a("2", "medium")])).toEqual([{ title: "Alert 1", body: "Funding", link: "/app/fixture-co/leads/companies/1" }]);
    const many = macNotificationsFor([a("1", "high"), a("2", "very_high"), a("3", "high"), a("4", "high")]);
    expect(many).toEqual([{ title: "4 new alerts", body: "Alert 1; Alert 2 and 2 more", link: "/app/fixture-co/leads/signals?view=alerts" }]);
  });
});

describe("technology seen first on the website", () => {
  it("isn't reported as started when DNS records already showed it", () => {
    const at = "2026-11-30T00:00:00Z";
    const tools = [{ name: "HubSpot", group: "crm", category: "CRM" }] as never;
    const fresh = diffTools([], tools, { at, firstCheck: false });
    expect(fresh.started.map((t) => t.name)).toEqual(["HubSpot"]);
    const known = diffTools([], tools, { at, firstCheck: false, known: new Map([["hubspot", "2026-09-01T00:00:00Z"]]) });
    expect(known.started).toEqual([]);
    expect(known.rows[0]!.first_seen).toBe("2026-09-01T00:00:00Z");
  });
});
