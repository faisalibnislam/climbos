import type { SignalDraft } from "../hiring";
import type { Department } from "../clean/titles";
import type { InitiativeArea, JobNeeds } from "./needs";
import { AREA_NEED, type TechArea } from "./tech-list";

// A company's job posts, together: what they point to. "Hiring 5 engineers
// mentioning Salesforce: CRM investment likely". Each aggregate is a
// hiring-need signal labelled AI-inferred (detail.classified_by = "model",
// taxonomy.ts verificationOf), citing the posts. Kinds follow the need's area:
// hiring (Hiring), tool_change (Technology), expansion (Growth: sites, markets
// and operations). The intelligence engine then gives each its topic and its
// relevance to the team's offers, and the opportunity pipeline makes
// candidates from the relevant ones (intel.ts), as for any signal.

const PEOPLE: Partial<Record<Department, [string, string]>> = {
  engineering: ["engineer", "engineers"],
  sales: ["salesperson", "salespeople"],
  marketing: ["marketer", "marketers"],
  finance: ["finance role", "finance roles"],
  information_technology: ["IT role", "IT roles"],
  operations: ["operations role", "operations roles"],
  human_resources: ["HR role", "HR roles"],
  product: ["product role", "product roles"],
  design: ["designer", "designers"],
  customer_success: ["customer success role", "customer success roles"],
  legal: ["legal role", "legal roles"],
  medical: ["clinical role", "clinical roles"],
};

/** Titles that name the people outright, for the signal's words (the department field didn't pass the gate). */
const TITLE_PEOPLE: [RegExp, Department][] = [
  [/engineer|developer|entwickler|ingénieur|ingeniero|programmer|devops|\bsre\b/i, "engineering"],
  [/\b(sales|account executive|business development|vertrieb|commercial)\b/i, "sales"],
  [/\bmarketing\b/i, "marketing"],
  [/\bdesigner\b/i, "design"],
];

const who = (posts: readonly JobNeeds[]) => {
  const n = posts.length;
  for (const [re, d] of TITLE_PEOPLE) {
    if (posts.filter((p) => re.test(p.title)).length * 2 > n) return n === 1 ? PEOPLE[d]![0] : PEOPLE[d]![1];
  }
  return n === 1 ? "role" : "roles";
};

/**
 * Which needs may become signals (packages/leads/quality/profiles.ts, 68 real posts, 2026-12-01): tools (rules
 * 87.5% tuning, 80.8% held-out) and published pay (90.9% / 100%). Initiatives (rules 60% / 50%, Qwen 9-21%)
 * are stored with each post but held back from signals until they pass.
 */
export const NEEDS_GATE = { tools: true, initiatives: false } as const;

const KIND: Record<InitiativeArea, SignalDraft["kind"]> = { technology: "tool_change", operations: "expansion", hiring: "hiring" };

/** Tools whose posts point to an investment: in two posts or more, or in one post's title. */
const NEEDS_TWO: ReadonlySet<TechArea> = new Set(["language", "collaboration", "design", "web", "other"]);

export type NeedAggregate = { kind: "tool" | "initiative"; label: string; need: string; area: string; posts: JobNeeds[]; quotes: { title: string; url: string; quote: string }[] };

/** The aggregates: per tool (with its area's likely need) and per initiative. */
export function aggregateNeeds(needs: readonly JobNeeds[]): NeedAggregate[] {
  const out: NeedAggregate[] = [];
  const byTool = new Map<string, { area: TechArea; posts: JobNeeds[]; quotes: NeedAggregate["quotes"] }>();
  for (const n of needs) {
    for (const t of n.tools) {
      const g = byTool.get(t.name) ?? { area: t.area, posts: [], quotes: [] };
      g.posts.push(n);
      g.quotes.push({ title: n.title, url: n.url, quote: t.quote });
      byTool.set(t.name, g);
    }
  }
  for (const [name, g] of byTool) {
    const inTitle = g.posts.some((p) => p.title.toLowerCase().includes(name.toLowerCase()));
    const enough = g.posts.length >= 2 || (inTitle && !NEEDS_TWO.has(g.area));
    if (!enough || g.area === "collaboration" || g.area === "design" || g.area === "other") continue;
    out.push({ kind: "tool", label: name, need: AREA_NEED[g.area].need, area: g.area, posts: g.posts, quotes: g.quotes });
  }
  const byInit = new Map<string, NeedAggregate>();
  for (const n of needs) {
    for (const i of n.initiatives) {
      const a = byInit.get(i.what) ?? { kind: "initiative" as const, label: i.what, need: i.what, area: i.area, posts: [], quotes: [] };
      a.posts.push(n);
      a.quotes.push({ title: n.title, url: n.url, quote: i.quote });
      byInit.set(i.what, a);
    }
  }
  out.push(...byInit.values());
  return out.sort((a, b) => b.posts.length - a.posts.length);
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The signals for a company's aggregates (at most `max`), each citing its posts. */
export function needSignals(needs: readonly JobNeeds[], opts: { at: string; max?: number; gate?: { tools: boolean; initiatives: boolean } }): SignalDraft[] {
  const month = opts.at.slice(0, 7);
  const gate = opts.gate ?? NEEDS_GATE;
  return aggregateNeeds(needs)
    .filter((a) => (a.kind === "tool" ? gate.tools : gate.initiatives))
    .slice(0, opts.max ?? 5)
    .map((a) => {
      const n = a.posts.length;
      const first = a.quotes[0]!;
      const byQwen = a.kind === "initiative" && a.posts.some((p) => p.initiatives.some((i) => i.what === a.label && i.method === "qwen"));
      const title =
        a.kind === "tool"
          ? `Hiring ${n} ${who(a.posts)} mentioning ${a.label}: ${a.need}`
          : `${cap(a.label)}: stated in ${n === 1 ? "a job post" : `${n} job posts`} (${a.posts[0]!.title}${n > 1 ? ", …" : ""})`;
      const kind = a.kind === "tool" ? (AREA_NEED[a.area as TechArea].category === "hiring" ? "hiring" : "tool_change") : KIND[a.area as InitiativeArea];
      const budgets = a.posts.map((p) => p.budget?.value).filter(Boolean).slice(0, 3);
      return {
        kind,
        title: title.slice(0, 300),
        reason: (a.kind === "tool" ? `${a.need}: ${n} job post${n === 1 ? "" : "s"} name ${a.label}` : `Job post: ${a.label}`).slice(0, 200),
        detail: {
          change: "hiring_need",
          classified_by: "model",
          extracted_by: byQwen ? "qwen" : "rules",
          need: a.need,
          area: a.area,
          ...(a.kind === "tool" ? { tool: a.label } : { initiative: a.label }),
          roles: n,
          posts: a.quotes.slice(0, 5),
          ...(budgets.length ? { budgets } : {}),
        },
        strength: Math.min(0.8, (a.kind === "tool" ? 0.45 : 0.55) + 0.05 * n),
        eventAt: opts.at,
        source: "job_needs",
        sourceUrl: first.url,
        dedupeKey: `job_need:${a.kind}:${a.label.toLowerCase().slice(0, 60)}:${month}`,
      } satisfies SignalDraft;
    });
}
