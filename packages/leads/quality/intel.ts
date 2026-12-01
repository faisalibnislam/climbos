// The quality gate for the intelligence engine's local-model steps (docs/intelligence-plan.md, leftovers):
// "Signal topics by meaning" (e5 places a signal the topic rules only filed under a broad category) and
// "Opportunity problems by Qwen" (candidate problems next to the rules'). Same companies as evaluate.ts:
// the real headlines saved with them (truth.json "signals", posts from their own news and blog pages,
// across ~90 companies in every industry the set covers), labelled by hand in intel-labels.json with the
// built-in topics that fit each one ([] when none does, so placing it anywhere is a mistake).
//
//   node packages/leads/quality/run.mjs --gate intel [--tiers 8gb,16gb,24gb] [--limit 50] [--models <folder>] [--bin <climbos-models>]
//
// Topics: the topic rules alone, then the rules with e5 where they found only the category (as
// apps/worker/src/tasks/intel.ts mapTopics does). A placement counts when the final topic is a specific one
// (not a category); it is right when the labels list it. Recall: labelled headlines placed right.
//
// Problems: one fixture seller (FIXTURE_OFFERS below; a team's offers, not company data) and each company's
// headlines as its evidence. What a right candidate is comes from the same labels: an offer fits a headline
// when the offer lists the headline's kind or one of its labelled topics. A candidate is right when its offer
// fits at least one headline it cites; a candidate without an offer, or whose cited headlines don't fit its
// offer, is a false opportunity. Rules: buildCandidates on the rules' and e5's topics. Qwen: suggestProblems
// on the tier's model, added next to the rules' as the worker does.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  buildCandidates,
  cosine,
  E5_MARGIN,
  E5_MIN,
  matchTopicRules,
  nearestTopic,
  problemKey,
  signalQuery,
  topicPassage,
  type OppEvidence,
  type Offer,
  type Topic,
} from "../src/intel";
import { suggestProblems } from "../src/models/problems";
import type { ModelTier } from "../src/models";
import { cliModels } from "./cli-models";
import { shippedTopics } from "./shipped-topics";

const HERE = new URL(".", import.meta.url).pathname;
const REPO = resolve(HERE, "../../..");
const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1]! : fallback;
};
// --tiers none: the rules alone (no climbos-models binary needed).
const TIERS = arg("tiers", "8gb,16gb,24gb").split(",").filter((t) => t && t !== "none") as ModelTier[];
const LIMIT = Number(arg("limit", "100000"));
const MODELS = arg("models", join(homedir(), ".climbos-worktrees/stage2b-models/models"));
const BIN = arg("bin", join(REPO, "apps/mac/src-tauri/target/release/climbos-models"));
const OUT = arg("out", join(HERE, "results-intel.json"));

type Labelled = { text: string; kind: string; topics: string[] };
type Company = { slug: string; name: string; industry: string; headlines: Labelled[] };

/** truth.json kinds (the news detector's) as climbOS signal kinds; posts it doesn't classify arrive as news. */
const KIND: Record<string, string> = { funding: "funding", expansion: "expansion", leadership: "leadership", hiring: "hiring", launch: "launch", partnership: "news", other: "news" };

/** A fixture seller's offers: what a team using climbOS might sell, with the signals that suggest a need. */
export const FIXTURE_OFFERS: Offer[] = [
  { id: "offer-it", name: "IT support and security", problems: ["Cyber threats", "Legacy systems"], industries: [], signals: ["cyber-threats", "replacing-legacy-system", "it-support", "tech-security-compliance", "cloud-migration"], buyerTitles: [] },
  { id: "offer-hiring", name: "Recruitment", problems: ["Recruiting at volume", "Skills gap"], industries: [], signals: ["hiring", "recruiting-at-volume", "skills-gap", "training-services"], buyerTitles: [] },
  { id: "offer-marketing", name: "SEO and paid advertising", problems: ["Losing search traffic", "Generating more leads"], industries: [], signals: ["seo-content", "paid-advertising", "more-leads", "rebrand-website", "retail-online"], buyerTitles: [] },
  { id: "offer-carbon", name: "Carbon reporting", problems: ["Emissions targets"], industries: [], signals: ["energy-emissions"], buyerTitles: [] },
  { id: "offer-expansion", name: "Office fit-out for new sites", problems: ["Opening a new office"], industries: [], signals: ["expansion", "scaling-new-site", "entering-new-market"], buyerTitles: [] },
  { id: "offer-compliance", name: "Compliance consulting", problems: ["A new regulation"], industries: [], signals: ["new-regulation", "audit-certification", "fin-reporting"], buyerTitles: [] },
];

/** Whether an offer fits a labelled headline: the offer lists its kind or one of its labelled topics. */
export const offerFits = (o: Offer, h: Labelled) => o.signals.includes(KIND[h.kind] ?? h.kind) || h.topics.some((t) => o.signals.includes(t));

function load(): Company[] {
  const labels = JSON.parse(readFileSync(join(HERE, "intel-labels.json"), "utf8")) as Record<string, { text: string; topics: string[] }[]>;
  const root = join(HERE, "companies");
  return readdirSync(root)
    .sort()
    .filter((slug) => labels[slug])
    .slice(0, LIMIT)
    .map((slug) => {
      const truth = JSON.parse(readFileSync(join(root, slug, "truth.json"), "utf8")) as { name: string; industry: string; signals?: { text: string; kind: string }[] };
      const l = labels[slug]!;
      const headlines = (truth.signals ?? []).map((s, i) => {
        if (l[i]?.text !== s.text) throw new Error(`intel-labels.json is out of step with ${slug}/truth.json at headline ${i + 1}.`);
        return { text: s.text, kind: s.kind, topics: l[i]!.topics };
      });
      return { slug, name: truth.name, industry: truth.industry, headlines };
    });
}

const pct = (n: number, d: number) => (d ? Math.round((1000 * n) / d) / 10 : 0);

type Placement = { topic: string | null; by: "rules" | "e5" | "kind" | null };

function topicScore(items: Labelled[], placed: Placement[], topics: Map<string, Topic>) {
  let specific = 0;
  let right = 0;
  let wrong = 0;
  let byE5 = 0;
  let e5Right = 0;
  placed.forEach((p, i) => {
    const t = p.topic ? topics.get(p.topic) : undefined;
    if (!t || t.kind === "category") return;
    specific += 1;
    const ok = items[i]!.topics.includes(t.slug);
    if (ok) right += 1;
    else wrong += 1;
    if (p.by === "e5") {
      byE5 += 1;
      if (ok) e5Right += 1;
    }
  });
  const labelled = items.filter((x) => x.topics.length).length;
  return { specific, right, wrong, byE5, e5Right, precision: pct(right, specific), recall: pct(right, labelled), labelled };
}

type ProblemTally = { companies: number; candidates: number; right: number; falseOpp: number; noOffer: number; pairsFound: number; pairs: number };
function problemScore(rows: { company: Company; candidates: { offerId: string | null; evidence: number[] }[] }[]): ProblemTally & { precision: number; recall: number } {
  const t: ProblemTally = { companies: 0, candidates: 0, right: 0, falseOpp: 0, noOffer: 0, pairsFound: 0, pairs: 0 };
  for (const { company, candidates } of rows) {
    const want = new Set(FIXTURE_OFFERS.filter((o) => company.headlines.some((h) => offerFits(o, h))).map((o) => o.id));
    t.pairs += want.size;
    const found = new Set<string>();
    if (candidates.length) t.companies += 1;
    for (const c of candidates) {
      t.candidates += 1;
      const offer = FIXTURE_OFFERS.find((o) => o.id === c.offerId);
      if (!offer) {
        t.noOffer += 1;
        t.falseOpp += 1;
        continue;
      }
      if (c.evidence.some((i) => offerFits(offer, company.headlines[i]!))) {
        t.right += 1;
        found.add(offer.id);
      } else t.falseOpp += 1;
    }
    t.pairsFound += [...found].filter((id) => want.has(id)).length;
  }
  return { ...t, precision: pct(t.right, t.candidates), recall: pct(t.pairsFound, t.pairs) };
}

type Row = { step: string; metric: string; rules: string; [tier: string]: string };

async function main() {
  const companies = load();
  const topics = shippedTopics(join(REPO, "supabase/migrations"));
  const byId = new Map(topics.map((t) => [t.id, t]));
  for (const c of companies) for (const h of c.headlines) for (const s of h.topics) if (!byId.has(s)) throw new Error(`${c.slug}: unknown topic ${s}`);
  const items = companies.flatMap((c) => c.headlines);
  const companyIndex = companies.flatMap((c, k) => c.headlines.map(() => k));
  const industries = new Set(companies.map((c) => c.industry));
  console.error(`${companies.length} companies in ${industries.size} industries, ${items.length} headlines (${items.filter((x) => x.topics.length).length} with a fitting topic), ${topics.length} built-in topics`);

  // Topics by the rules alone (what runs without the Mac's model).
  const text = (h: Labelled) => h.text;
  const rulesPlaced: Placement[] = items.map((h) => {
    const m = matchTopicRules(text(h), topics, KIND[h.kind] ?? "news");
    return { topic: m?.topicId ?? null, by: m?.by ?? null };
  });
  const rulesTopics = topicScore(items, rulesPlaced, byId);
  // Halves by company (sorted by slug): even companies tune the rules, odd ones are held out, as the
  // topic-clusters gate does. Only the tuning half's placements are written out to read.
  const half = items.map((_, i) => companyIndex[i]! % 2 === 0);
  const pick = <T,>(xs: T[], tuning: boolean) => xs.filter((_, i) => half[i] === tuning);
  const rulesTuning = topicScore(pick(items, true), pick(rulesPlaced, true), byId);
  const rulesHeld = topicScore(pick(items, false), pick(rulesPlaced, false), byId);
  const tuningPlacements = items
    .map((h, i) => ({ h, i }))
    .filter((x) => half[x.i])
    .map(({ h, i }) => ({ text: h.text, kind: KIND[h.kind] ?? "news", labels: h.topics, placed: rulesPlaced[i]!.topic, by: rulesPlaced[i]!.by }))
    .filter((x) => x.labels.length || (x.placed && byId.get(x.placed)?.kind !== "category"));
  const now = new Date();

  // Problems by the rules, on the rules' topics.
  const evidenceOf = (c: Company, placed: Placement[], offset: number): OppEvidence[] =>
    c.headlines.map((h, i) => ({ id: `${c.slug}#${i}`, kind: KIND[h.kind] ?? "news", text: h.text, verification: "unverified", confidence: 0.5, at: now.toISOString(), url: null, topicId: placed[offset + i]!.topic, weight: 1 }));
  const offsets = new Map<string, number>();
  companies.reduce((n, c) => (offsets.set(c.slug, n), n + c.headlines.length), 0);
  const topicMap = new Map(topics.map((t) => [t.id, t]));
  const rulesCandidates = (placed: Placement[]) =>
    companies.map((c) => {
      const evidence = evidenceOf(c, placed, offsets.get(c.slug)!);
      const cands = buildCandidates({ company: { name: c.name, category: c.industry, city: null, industryText: c.industry }, evidence, offers: FIXTURE_OFFERS, topicsById: topicMap, contacts: [] }, now);
      return { company: c, evidence, candidates: cands.map((k) => ({ offerId: k.offerId, key: k.problemKey, problem: k.problem, evidence: k.evidenceIds.map((id) => Number(id.split("#")[1])) })) };
    });
  const rulesCands = rulesCandidates(rulesPlaced);
  const rulesProblems = problemScore(rulesCands);
  const heldProblems = problemScore(rulesCands.filter((_, k) => k % 2 === 1));

  const rows: Row[] = [];
  const row = (step: string, metric: string, rules: string | number) => {
    const r: Row = { step, metric, rules: String(rules) };
    rows.push(r);
    return r;
  };
  const tPlaced = row("Topics", "placed under a specific topic", rulesTopics.specific);
  const tP = row("Topics", "placement precision %", rulesTopics.precision);
  const tW = row("Topics", "wrong placements", rulesTopics.wrong);
  const tR = row("Topics", "recall % (of labelled)", rulesTopics.recall);
  row("Topics", "tuning half: precision % / recall %", `${rulesTuning.precision} / ${rulesTuning.recall}`);
  row("Topics", "held-out half: precision % / recall %", `${rulesHeld.precision} / ${rulesHeld.recall}`);
  row("Topics", "held-out half: right / placed / labelled", `${rulesHeld.right} / ${rulesHeld.specific} / ${rulesHeld.labelled}`);
  const tE = row("Topics", "by e5 (right / all)", "n/a");
  const pC = row("Problems", "candidates (companies)", `${rulesProblems.candidates} (${rulesProblems.companies})`);
  const pP = row("Problems", "precision %", rulesProblems.precision);
  const pF = row("Problems", "false opportunities (no offer)", `${rulesProblems.falseOpp} (${rulesProblems.noOffer})`);
  const pR = row("Problems", "recall % (company and offer)", rulesProblems.recall);
  row("Problems", "held-out half: precision % / recall %", `${heldProblems.precision} / ${heldProblems.recall}`);
  const pQ = row("Problems", "Qwen's own: added (right)", "n/a");
  const pMs = row("Problems", "Qwen ms per company", "n/a");
  const debug: Record<string, unknown>[] = [];
  const qwenDebug: Record<string, unknown>[] = [];
  let e5Placed: Placement[] | null = null;

  for (const tier of TIERS) {
    const models = cliModels(BIN, MODELS, tier, { DYLD_FRAMEWORK_PATH: join(REPO, "apps/mac/vendor/Sparkle") });
    console.error(`tier ${tier}: embed=${models.has.embed} llm=${models.has.llm}`);
    try {
      // Topics: the same e5 on every tier, so it is measured once.
      if (models.has.embed && !e5Placed) {
        const specific = topics.filter((t) => t.kind !== "category");
        const tv = await models.embed(specific.map(topicPassage));
        const topicVectors = specific.map((t, i) => ({ id: t.id, vector: tv[i]! }));
        // As the worker: where the rules found only a category (by kind or by its keywords) or nothing.
        const weak = rulesPlaced.map((p, i) => ({ p, i })).filter((x) => !x.p.topic || x.p.by === "kind" || byId.get(x.p.topic)?.kind === "category");
        const vecs = await models.embed(weak.map((x) => signalQuery(items[x.i]!.text)));
        e5Placed = rulesPlaced.map((p) => ({ ...p }));
        weak.forEach((x, k) => {
          const near = nearestTopic(vecs[k]!, topicVectors);
          const ranked = topicVectors.map((t) => ({ id: t.id, s: cosine(vecs[k]!, t.vector) })).sort((a, b) => b.s - a.s);
          debug.push({ text: items[x.i]!.text, labels: items[x.i]!.topics, rules: x.p.topic, e5: near?.topicId ?? null, top: ranked.slice(0, 3).map((r) => `${r.id} ${r.s.toFixed(3)}`) });
          if (near) e5Placed![x.i] = { topic: near.topicId, by: "e5" };
        });
      }
      if (e5Placed) {
        const s = topicScore(items, e5Placed, byId);
        tPlaced[tier] = String(s.specific);
        tP[tier] = String(s.precision);
        tW[tier] = String(s.wrong);
        tR[tier] = String(s.recall);
        tE[tier] = `${s.e5Right} / ${s.byE5}`;
      }

      // Problems: the rules on the topics this tier has, then Qwen's next to them (as the worker adds them).
      const placed = e5Placed ?? rulesPlaced;
      const base = rulesCandidates(placed);
      if (!models.has.llm) {
        const s = problemScore(base);
        pC[tier] = `${s.candidates} (${s.companies})`;
        pP[tier] = String(s.precision);
        pF[tier] = `${s.falseOpp} (${s.noOffer})`;
        pR[tier] = String(s.recall);
        pQ[tier] = "no language model";
        pMs[tier] = "no language model";
        continue;
      }
      let ms = 0;
      let added = 0;
      let addedRight = 0;
      const withQwen = [];
      for (const b of base) {
        const t0 = performance.now();
        const local = await suggestProblems(models, { company: b.company.name, evidence: b.evidence.slice(0, 10).map((e) => ({ id: e.id, text: e.text, date: e.at.slice(0, 10) })), offers: FIXTURE_OFFERS.map((o) => o.name) });
        ms += performance.now() - t0;
        const cands = [...b.candidates];
        for (const p of local ?? []) {
          const offer = FIXTURE_OFFERS.find((o) => o.name === p.offer) ?? null;
          const key = problemKey(offer?.id ?? null, p.problem);
          if (cands.some((x) => x.key === key)) continue;
          const evidence = p.evidenceIds.map((id) => Number(id.split("#")[1]));
          if (!evidence.length) continue;
          cands.push({ offerId: offer?.id ?? null, key, problem: p.problem, evidence });
          added += 1;
          const ok = Boolean(offer && evidence.some((i) => offerFits(offer, b.company.headlines[i]!)));
          if (ok) addedRight += 1;
          qwenDebug.push({ tier, slug: b.company.slug, problem: p.problem, offer: p.offer, evidence: evidence.map((i) => b.company.headlines[i]!.text), right: ok });
        }
        withQwen.push({ company: b.company, candidates: cands });
        process.stderr.write(".");
      }
      process.stderr.write("\n");
      const s = problemScore(withQwen);
      pC[tier] = `${s.candidates} (${s.companies})`;
      pP[tier] = String(s.precision);
      pF[tier] = `${s.falseOpp} (${s.noOffer})`;
      pR[tier] = String(s.recall);
      pQ[tier] = `${added} (${addedRight})`;
      pMs[tier] = String(Math.round(ms / companies.length));
    } finally {
      models.close();
    }
  }

  const header = ["Step", "Metric", "Rules", ...TIERS.map((t) => `Models (${t})`)];
  const lines = [`| ${header.join(" | ")} |`, `|${header.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${[r.step, r.metric, r.rules, ...TIERS.map((t) => r[t] ?? "")].join(" | ")} |`)];
  console.log(`${companies.length} companies in ${industries.size} industries, ${items.length} headlines (${rulesTopics.labelled} with a fitting topic); e5 threshold ${E5_MIN}, margin ${E5_MARGIN}\n`);
  console.log(lines.join("\n"));
  writeFileSync(OUT, `${JSON.stringify({ at: new Date().toISOString(), companies: companies.length, industries: industries.size, headlines: items.length, labelled: rulesTopics.labelled, e5: { min: E5_MIN, margin: E5_MARGIN }, rows, rulesTuning: tuningPlacements, topics: debug, problems: qwenDebug }, null, 2)}\n`);
}


if (!process.env.VITEST) await main();
