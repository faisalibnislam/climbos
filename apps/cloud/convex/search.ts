// Smart search: the web server turns a question into filters and words (with Claude), and this finds the candidates
// in reports, findings, visitors' visits and technical checks. Reads are bounded, so a search costs the same on a big team.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { member } from "./access";
import { bodyOf, budget, spend } from "./bodies";
import { DAY } from "./lib";
import { isCompetitor } from "./projects";
import { later } from "./same";
import { calledAll } from "./named";
import { isNamed } from "./namedRules";

/** The newest tests read, the visits read across them, and how many of each kind go back. */
const RUNS = 120, VISITS = 300, RUNS_WITH_VISITS = 20, EACH = 40;
const kind = v.union(v.literal("reports"), v.literal("findings"), v.literal("visitors"), v.literal("checks"));
export type Kind = "reports" | "findings" | "visitors" | "checks";
export type Item = { id: string; type: Kind; title: string; detail: string; host: string; /** The name of a project that is only a name; null for a website. */ project: string | null; date: number; score: number | null; href: string; hits: number; /** The team only watches this site: it is a competitor's. */ competitor: boolean };

type Check = { id: string; area: string; title: string; result: string; detail: string; weight: number };
type Found = { id: string; title: string; area: string; severity: string; detail: string; recommendation: string; problem?: string };
type Body = { analysis?: { summary?: string; findings?: Found[] }; audit?: { checks?: Check[] }; site?: { name?: string; purpose?: string } };
type Said = { comment?: string; own_words?: string };
type VisitBody = { id: string; persona?: { name?: string; occupation?: string; country?: string }; leaveReason?: string; steps?: { act?: Said }[]; interview?: { worst?: string; best?: string; trust_reason?: string; one_change?: string; confusing_words?: string[] } };

const norm = (h: string) => h.trim().toLowerCase().replace(/^www\./, "");
const clip = (s: string, n = 220) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
/** 0 to 100, as the engine counts it: passes in full, warnings half. */
export function technical(checks: Check[]) {
  const used = checks.filter((c) => c.result !== "notChecked"), total = used.reduce((n, c) => n + c.weight, 0);
  return total > 0 ? Math.round((used.reduce((n, c) => n + c.weight * (c.result === "pass" ? 1 : c.result === "warning" ? 0.5 : 0), 0) / total) * 100) : null;
}
const parse = <T>(s: string): T | null => { try { return JSON.parse(s) as T; } catch { return null; } };

/** The filters and words a search was turned into. Kept searches store them, so looking again costs nothing. */
export const planArgs = {
  types: v.array(kind), hosts: v.array(v.string()), terms: v.array(v.string()),
  minScore: v.optional(v.number()), maxScore: v.optional(v.number()), maxTechnical: v.optional(v.number()),
  severities: v.array(v.string()), leave: v.array(v.string()), days: v.optional(v.number()),
};
export type PlanArgs = { types: Kind[]; hosts: string[]; terms: string[]; minScore?: number; maxScore?: number; maxTechnical?: number; severities: string[]; leave: string[]; days?: number };

export const candidates = internalQuery({
  args: { token: v.string(), team: v.id("teams"), ...planArgs },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team);
    return await find(ctx, team._id, args);
  },
});

/** A test that just finished, read once for every kept search that looks at it. */
export type Only = { run: Doc<"runs">; body: string; visits?: Doc<"visits">[] };
/** The candidates for a plan: in the team's newest tests, or only in `only` (a test that just finished). No Claude here. */
export async function find(ctx: QueryCtx | MutationCtx, teamId: Id<"teams">, args: PlanArgs, only?: Only) {
    const team = { _id: teamId };
    const terms = [...new Set(args.terms.map((t) => t.trim().toLowerCase()).filter((t) => t.length >= 2))].slice(0, 12);
    const hosts = args.hosts.map(norm).filter(Boolean).slice(0, 10), types = new Set<Kind>(args.types.length ? args.types : ["reports", "findings", "visitors", "checks"]);
    const since = args.days && args.days > 0 ? Date.now() - args.days * DAY : 0;
    /** How many of the words a text has. With no words, everything counts once. */
    const hits = (...texts: (string | undefined)[]) => { if (!terms.length) return 1; const t = texts.filter(Boolean).join(" ").toLowerCase(); return terms.filter((w) => t.includes(w)).length; };
    const site = (host: string) => !hosts.length || hosts.some((h) => norm(host).includes(h));

    const fits = (r: Doc<"runs">) => (!r.side || later(r)) && r.status === "finished" && !r.asked && site(r.host);
    // Whole reports first, then visits, each with bytes of its own. `more` says something was left out for that.
    const room = budget(8_000_000), said = budget(5_000_000), runs: { r: Doc<"runs">; json: string }[] = [];
    if (only) { if (fits(only.run)) runs.push({ r: only.run, json: only.body }); }
    else {
      let looked = 0;
      for await (const r of ctx.db.query("runs").withIndex("by_team_date", (q) => q.eq("team", team._id).eq("deletedAt", undefined).gte("date", since)).order("desc")) {
        if (++looked > RUNS || room.left <= 0) { room.more = true; break; }
        spend(room, r);
        if (!fits(r)) continue;
        const json = await bodyOf(ctx, r);
        if (r.body === undefined) spend(room, { json });
        runs.push({ r, json });
      }
    }
    const out: Item[] = [], seen = new Set<string>(), add = (i: Omit<Item, "id" | "competitor" | "project">) => out.push({ ...i, project: isNamed(i.host) ? called(i.host) : null, competitor: competitors.has(norm(i.host)), id: `${i.type[0]}${out.length + 1}` });
    const competitors = new Set<string>(), few = budget(500_000);
    for (const host of new Set(runs.filter(({ r }) => r.watch).map(({ r }) => norm(r.host)))) if (await isCompetitor(ctx, team._id, host, few)) competitors.add(host);
    const called = await calledAll(ctx, team._id, runs.map(({ r }) => r.host));
    const scored: { run: Doc<"runs">; body: Body; tech: number | null; hit: number }[] = [];
    for (const { r, json } of runs) {
      const body = parse<Body>(json) ?? {}, tech = body.audit?.checks ? technical(body.audit.checks) : null;
      scored.push({ run: r, body, tech, hit: hits(called(r.host), r.headline, body.analysis?.summary, body.site?.name, body.site?.purpose) });
    }
    const scoreOk = (s: number | undefined) => (args.minScore === undefined || (s !== undefined && s >= args.minScore)) && (args.maxScore === undefined || (s !== undefined && s <= args.maxScore));
    const techOk = (t: number | null) => args.maxTechnical === undefined || (t !== null && t <= args.maxTechnical);
    /** A grade or a technical limit is enough on its own: the words then only rank. */
    const filtered = args.minScore !== undefined || args.maxScore !== undefined || args.maxTechnical !== undefined;

    if (types.has("reports")) {
      for (const { run: r, body, tech, hit } of scored.filter((x) => !x.run.side && (x.hit > 0 || filtered) && scoreOk(x.run.score) && techOk(x.tech)).sort((a, b) => b.hit - a.hit).slice(0, EACH)) {
        add({ type: "reports", title: r.headline ?? body.site?.name ?? called(r.host), detail: clip([r.relation === "adToPage" ? "Ad to page." : r.relation === "campaign" ? "Campaign." : r.copy ? "On a saved copy." : "", body.analysis?.summary ?? "", tech === null ? "" : `Technical checks: ${tech} of 100.`].join(" ")), host: r.host, date: r.date, score: r.score ?? null, href: r.pair ? `/app/compare/${r.pair}` : `/app/tests/${r.uuid}`, hits: hit });
      }
    }
    if (types.has("findings")) {
      const found: Omit<Item, "id" | "competitor" | "project">[] = [];
      for (const { run: r, body } of scored) for (const f of body.analysis?.findings ?? []) {
        const key = `${norm(r.host)}:${f.problem ?? f.title.toLowerCase()}`;
        if (seen.has(key) || (args.severities.length && !args.severities.includes(f.severity))) continue;
        const h = hits(f.title, f.detail, f.recommendation, f.area);
        if (!h) continue;
        seen.add(key);
        found.push({ type: "findings", title: f.title, detail: clip(`${f.severity}, ${f.area}. ${f.detail}`), host: r.host, date: r.date, score: null, href: `/app/tests/${r.uuid}?tab=findings#${f.id}`, hits: h });
      }
      for (const i of found.sort((a, b) => b.hits - a.hits || b.date - a.date).slice(0, EACH)) add(i);
    }
    if (types.has("checks")) {
      const found: Omit<Item, "id" | "competitor" | "project">[] = [];
      for (const { run: r, body, tech } of scored) {
        if (!techOk(tech)) continue;
        for (const c of body.audit?.checks ?? []) {
          const key = `${norm(r.host)}:${c.id}`;
          if (seen.has(key) || (c.result !== "fail" && c.result !== "warning")) continue;
          const h = hits(c.title, c.detail, c.area);
          if (!h && args.maxTechnical === undefined) continue;
          seen.add(key);
          found.push({ type: "checks", title: c.title, detail: clip(`${c.result === "fail" ? "Failed" : "Warning"}, ${c.area}. ${c.detail}`), host: r.host, date: r.date, score: tech, href: `/app/tests/${r.uuid}?tab=technical`, hits: h + (c.result === "fail" ? 1 : 0) });
        }
      }
      for (const i of found.sort((a, b) => b.hits - a.hits || b.date - a.date).slice(0, EACH)) add(i);
    }
    let visits = 0;
    if (types.has("visitors")) {
      const found: Omit<Item, "id" | "competitor" | "project">[] = [];
      // The reports that match best first, so the visits read are the likeliest ones.
      for (const { run: r } of [...scored].sort((a, b) => b.hit - a.hit || b.run.date - a.run.date).slice(0, RUNS_WITH_VISITS)) {
        if (visits >= VISITS || said.left <= 0) { said.more = true; break; }
        const rows = only?.visits ?? [];
        if (!only?.visits) for await (const x of ctx.db.query("visits").withIndex("by_run", (q) => q.eq("run", r._id))) {
          if (rows.length >= Math.min(50, VISITS - visits) || said.left <= 0) { said.more = true; break; }
          spend(said, x);
          rows.push(x);
        }
        if (only) only.visits = rows;
        visits += rows.length;
        for (const row of rows) {
          const x = parse<VisitBody>(row.body);
          if (!x?.persona || (args.leave.length && !args.leave.includes(x.leaveReason ?? ""))) continue;
          const spoken = (x.steps ?? []).map((s, n) => ({ n, text: s.act?.comment ?? "" })), i = x.interview;
          const quotes = [...spoken, ...[i?.worst, i?.trust_reason, i?.one_change, i?.best, ...(i?.confusing_words ?? [])].map((text) => ({ n: spoken.length - 1, text: text ?? "" }))].filter((q) => q.text);
          const best = quotes.map((q) => ({ ...q, h: hits(q.text) })).sort((a, b) => b.h - a.h)[0], h = Math.max(best?.h ?? 0, hits(x.leaveReason?.replaceAll("_", " ")), args.leave.length ? 1 : 0);
          if (!h) continue;
          found.push({ type: "visitors", title: `${x.persona.name ?? "A visitor"}${x.persona.occupation ? `, ${x.persona.occupation}` : ""}`, detail: clip(`${x.leaveReason ? `Left: ${x.leaveReason.replaceAll("_", " ")}. ` : ""}${best?.text ? `“${best.text}”` : ""}`), host: r.host, date: r.date, score: null, href: `/app/tests/${r.uuid}?tab=visitors&visitor=${encodeURIComponent(x.id ?? row.visit)}&step=${Math.max(0, best?.n ?? 0)}`, hits: h });
        }
      }
      for (const i of found.sort((a, b) => b.hits - a.hits || b.date - a.date).slice(0, EACH)) add(i);
    }
    return { items: out, scanned: { reports: scored.length, visits, /** There are older reports, or more visits, that weren't searched. */ more: room.more || said.more } };
}
