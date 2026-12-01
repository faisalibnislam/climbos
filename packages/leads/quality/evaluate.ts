// The quality gate for the local models (docs/mac-architecture-plan.md 2b).
//
// Runs today's rules and each model step over the saved pages of ~200 real
// companies (companies/<slug>/: pages plus truth.json written down by hand),
// offline, and reports people recall and precision, title and industry
// accuracy, signal precision, latency and peak memory per memory tier.
//
//   node packages/leads/quality/run.mjs [--tiers 8gb,16gb,24gb] [--limit 50] [--models <folder>] [--bin <climbos-models>]
//
// The models folder holds <name>/<sha256>/<file> (as on updates.climbos.app);
// the CLI is apps/mac/src-tauri/target/release/climbos-models (cargo build
// --release --features models-cli).

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { extractPage } from "../src/extract";
import { standardIndustry } from "../src/clean/industries";
import { departmentOfTitle, seniorityOfTitle } from "../src/clean/titles";
import {
  companySummary,
  duplicateCandidates,
  findPeopleWithModels,
  IndustryClassifier,
  industryQuery,
  joinedText,
  pageText,
  rulesSignal,
  combinedSignal,
  SignalClassifier,
  TitleClassifier,
  type ModelTier,
} from "../src/models";
import { cliModels } from "./cli-models";

const HERE = new URL(".", import.meta.url).pathname;
const REPO = resolve(HERE, "../../..");
const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1]! : fallback;
};
const TIERS = arg("tiers", "8gb,16gb,24gb").split(",") as ModelTier[];
const LIMIT = Number(arg("limit", "100000"));
const MODELS = arg("models", join(homedir(), ".climbos-worktrees/stage2b-models/models"));
const BIN = arg("bin", join(REPO, "apps/mac/src-tauri/target/release/climbos-models"));
const OUT = arg("out", join(HERE, "results.json"));
/** even: the half used to set thresholds; odd: the held-out half; all (default). */
const SPLIT = arg("split", "all");

type Truth = {
  name: string;
  domain: string;
  country: string;
  industry: string;
  industryAlso?: string[];
  people: { name: string; title: string; seniority: string; department: string }[];
  signals?: { text: string; kind: string }[];
};
type Page = { url: string; finalUrl: string; file: string; kind: string; html: string };
type Company = { slug: string; truth: Truth; pages: Page[] };

function load(): Company[] {
  const root = join(HERE, "companies");
  return readdirSync(root)
    .sort()
    .filter((_, i) => SPLIT === "all" || (SPLIT === "even") === (i % 2 === 0))
    .slice(0, LIMIT)
    .map((slug) => {
      const truth = JSON.parse(readFileSync(join(root, slug, "truth.json"), "utf8")) as Truth;
      const index = JSON.parse(readFileSync(join(root, slug, "pages.json"), "utf8")) as Omit<Page, "html">[];
      const pages = index.map((p) => ({ ...p, html: gunzipSync(readFileSync(join(root, slug, "pages", p.file))).toString("utf8") }));
      return { slug, truth, pages };
    });
}

const key = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\b(dr|mr|mrs|ms|prof|phd|cpa|jr|sr)\b\.?/g, " ")
    .replace(/[^a-z ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

function sameName(a: string, b: string): boolean {
  const x = key(a);
  const y = key(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const xs = x.split(" ");
  const ys = y.split(" ");
  return xs.length >= 2 && ys.length >= 2 && xs[0] === ys[0] && xs[xs.length - 1] === ys[ys.length - 1];
}

type Counts = { tp: number; fp: number; fn: number };
function scorePeople(truth: { name: string }[], found: { name: string }[]): Counts {
  const used = new Set<number>();
  let tp = 0;
  for (const t of truth) {
    const i = found.findIndex((f, n) => !used.has(n) && sameName(t.name, f.name));
    if (i >= 0) {
      used.add(i);
      tp++;
    }
  }
  return { tp, fp: found.length - used.size, fn: truth.length - tp };
}
const add = (a: Counts, b: Counts): Counts => ({ tp: a.tp + b.tp, fp: a.fp + b.fp, fn: a.fn + b.fn });
const pct = (n: number, d: number) => (d ? Math.round((1000 * n) / d) / 10 : 0);
const precision = (c: Counts) => pct(c.tp, c.tp + c.fp);
const recall = (c: Counts) => pct(c.tp, c.tp + c.fn);

/** Pages a person would be read from: everything but news listings. */
const peoplePages = (c: Company) => c.pages.filter((p) => p.kind !== "news");

function rulesPeople(c: Company) {
  const people = new Map<string, { name: string; role: string | null; foundOn: string }>();
  for (const p of peoplePages(c)) {
    for (const person of extractPage(p.html, p.finalUrl, null).people) {
      const k = key(person.name);
      if (!people.has(k)) people.set(k, { name: person.name, role: person.role, foundOn: p.finalUrl });
    }
  }
  return [...people.values()];
}

function homeFacts(c: Company) {
  const home = c.pages.find((p) => p.kind === "home") ?? c.pages[0]!;
  const facts = extractPage(home.html, home.finalUrl, null);
  const about = c.pages.find((p) => p.kind === "about") ?? home;
  return { title: facts.title, description: facts.description, text: joinedText(pageText(about.html), 1500) };
}

const industryOk = (t: Truth, name: string | null | undefined, lenient: boolean) => Boolean(name && (name === t.industry || (lenient && t.industryAlso?.includes(name))));

type Row = { step: string; metric: string; rules: string; [tier: string]: string };

async function main() {
  const companies = load();
  const people = companies.reduce((n, c) => n + c.truth.people.length, 0);
  const headlines = companies.flatMap((c) => (c.truth.signals ?? []).map((s) => ({ ...s, slug: c.slug })));
  console.error(`${companies.length} companies, ${people} people, ${headlines.length} headlines`);

  // Today's rules.
  let rulesCounts: Counts = { tp: 0, fp: 0, fn: 0 };
  const rulesByCompany = new Map<string, ReturnType<typeof rulesPeople>>();
  let rulesMs = 0;
  for (const c of companies) {
    const t0 = performance.now();
    const found = rulesPeople(c);
    rulesMs += performance.now() - t0;
    rulesByCompany.set(c.slug, found);
    rulesCounts = add(rulesCounts, scorePeople(c.truth.people, found));
  }
  const titled = companies.flatMap((c) => c.truth.people.filter((p) => p.title.trim()));
  const rulesTitles = titled.map((p) => ({ s: seniorityOfTitle(p.title), d: departmentOfTitle(p.title) }));
  const titleAcc = (pred: { s: string | null; d: string | null }[]) => ({
    seniority: pct(pred.filter((x, i) => x.s === titled[i]!.seniority).length, titled.length),
    department: pct(pred.filter((x, i) => x.d === titled[i]!.department).length, titled.length),
    both: pct(pred.filter((x, i) => x.s === titled[i]!.seniority && x.d === titled[i]!.department).length, titled.length),
  });
  const rulesTitle = titleAcc(rulesTitles);
  const facts = new Map(companies.map((c) => [c.slug, homeFacts(c)]));
  const rulesIndustry = companies.map((c) => standardIndustry(facts.get(c.slug)!.description ?? facts.get(c.slug)!.title)?.name ?? null);
  const indStrict = (pred: (string | null)[]) => pct(pred.filter((p, i) => industryOk(companies[i]!.truth, p, false)).length, companies.length);
  const indLenient = (pred: (string | null)[]) => pct(pred.filter((p, i) => industryOk(companies[i]!.truth, p, true)).length, companies.length);
  const sigScore = (pred: (string | null)[]) => {
    const flagged = pred.map((p, i) => ({ p, t: headlines[i]!.kind })).filter((x) => x.p);
    const real = headlines.filter((h) => h.kind !== "other");
    return {
      flagged: flagged.length,
      precision: pct(flagged.filter((x) => x.p === x.t).length, flagged.length),
      falseAlarms: flagged.filter((x) => x.t === "other").length,
      recall: pct(pred.filter((p, i) => p && p === headlines[i]!.kind).length, real.length),
    };
  };
  const rulesSig = sigScore(headlines.map((h) => rulesSignal(h.text).kind));

  const rows: Row[] = [];
  const row = (step: string, metric: string, rules: string | number) => {
    const r: Row = { step, metric, rules: String(rules) };
    rows.push(r);
    return r;
  };
  const rPeopleP = row("People", "precision %", precision(rulesCounts));
  const rPeopleR = row("People", "recall %", recall(rulesCounts));
  const rPeopleN = row("People", "found per company", (rulesCounts.tp + rulesCounts.fp) / companies.length);
  const rPeopleMs = row("People", "ms per company", Math.round(rulesMs / companies.length));
  const rTitleS = row("Titles", "seniority accuracy %", rulesTitle.seniority);
  const rTitleD = row("Titles", "department accuracy %", rulesTitle.department);
  const rTitleB = row("Titles", "both right %", rulesTitle.both);
  const rIndS = row("Industry", "top-1 exact %", indStrict(rulesIndustry));
  const rIndL = row("Industry", "top-1 fair %", indLenient(rulesIndustry));
  const rInd3 = row("Industry", "top-3 has it %", "n/a");
  const rIndCE = row("Industry", "rules, else model: exact %", indStrict(rulesIndustry));
  const rIndC = row("Industry", "rules, else model: fair %", indLenient(rulesIndustry));
  const rSigP = row("Signals", "precision %", rulesSig.precision);
  const rSigF = row("Signals", "false alarms", rulesSig.falseAlarms);
  const rSigR = row("Signals", "recall %", rulesSig.recall);
  const rSigCP = row("Signals", "rules, else model: precision %", rulesSig.precision);
  const rSigCF = row("Signals", "rules, else model: false alarms", rulesSig.falseAlarms);
  const rSigCR = row("Signals", "rules, else model: recall %", rulesSig.recall);
  const rDup = row("Duplicates", "variants found % / false pairs", "n/a");
  const rSum = row("Summaries", "ms per company", "n/a");
  const rMem = row("Memory", "peak MB", "n/a");
  const examples: Record<string, unknown> = {};
  const signalDebug: Record<string, unknown>[] = [];
  const titleDebug: Record<string, unknown>[] = [];
  const added: { tier: string; slug: string; name: string; role: string | null; source: string; confidence: number; right: boolean; dupOf?: string | null }[] = [];

  for (const tier of TIERS) {
    const models = cliModels(BIN, MODELS, tier, { DYLD_FRAMEWORK_PATH: join(REPO, "apps/mac/vendor/Sparkle") });
    console.error(`tier ${tier}: embed=${models.has.embed} entities=${models.has.entities} llm=${models.has.llm}`);
    try {
      // People: rules, then GLiNER (and Qwen above 8 GB) on thin pages.
      let counts: Counts = { tp: 0, fp: 0, fn: 0 };
      let ms = 0;
      let qwenPages = 0;
      let glinerPages = 0;
      const sources = { gliner: 0, qwen: 0 };
      for (const c of companies) {
        const rules = rulesByCompany.get(c.slug)!;
        const t0 = performance.now();
        const out = await findPeopleWithModels(models, peoplePages(c).map((p) => ({ url: p.finalUrl, html: p.html })), rules, { useLlm: tier !== "8gb", companyName: c.truth.name });
        ms += performance.now() - t0;
        glinerPages += out.read.filter((r) => r.gliner).length;
        qwenPages += out.read.filter((r) => r.qwen).length;
        for (const a of out.added) sources[a.source as "gliner" | "qwen"]++;
        counts = add(counts, scorePeople(c.truth.people, [...rules, ...out.added]));
        for (const a of out.added) {
          const truth = c.truth.people.find((t) => sameName(t.name, a.name));
          const dupOf = truth ? rules.find((r) => sameName(truth.name, r.name))?.name ?? null : null;
          added.push({ tier, slug: c.slug, name: a.name, role: a.role, source: a.source, confidence: a.confidence, right: Boolean(truth), dupOf });
        }
        if (out.added.length && Object.keys(examples).length < 40) examples[`people:${tier}:${c.slug}`] = out.added.slice(0, 6);
        process.stderr.write(".");
      }
      process.stderr.write("\n");
      rPeopleP[tier] = String(precision(counts));
      rPeopleR[tier] = String(recall(counts));
      rPeopleN[tier] = String(Math.round(((counts.tp + counts.fp) / companies.length) * 10) / 10);
      rPeopleMs[tier] = `${Math.round(ms / companies.length)} (GLiNER ${glinerPages} pages, Qwen ${qwenPages}; +${sources.gliner}/${sources.qwen})`;

      // Titles: rules, then the nearest labelled title for unmatched ones.
      const tc = new TitleClassifier(models);
      const verdicts = await tc.classify(titled.map((p) => p.title));
      const tt = titleAcc(verdicts.map((v) => ({ s: v.seniority, d: v.department ?? "other" })));
      rTitleS[tier] = String(tt.seniority);
      rTitleD[tier] = String(tt.department);
      rTitleB[tier] = `${tt.both} (${verdicts.filter((v) => v.source === "e5").length} by e5)`;
      if (process.argv.includes("--sweep")) {
        const all = await new TitleClassifier(models, 0).classify(titled.map((p) => p.title));
        titleDebug.push(...all.map((v, i) => ({ title: titled[i]!.title, truthS: titled[i]!.seniority, truthD: titled[i]!.department, rulesS: rulesTitles[i]!.s, rulesD: rulesTitles[i]!.d, ...v })));
      }

      // Industry: top 3 by meaning.
      const ic = new IndustryClassifier(models);
      const tops = [];
      for (const c of companies) tops.push(await ic.top(industryQuery(facts.get(c.slug)!), 3));
      const top1 = tops.map((t) => t[0]?.name ?? null);
      rIndS[tier] = String(indStrict(top1));
      rIndL[tier] = String(indLenient(top1));
      rInd3[tier] = String(pct(tops.filter((t, i) => t.some((g) => industryOk(companies[i]!.truth, g.name, true))).length, companies.length));
      rIndCE[tier] = String(indStrict(rulesIndustry.map((r, i) => r ?? top1[i]!)));
      rIndC[tier] = String(indLenient(rulesIndustry.map((r, i) => r ?? top1[i]!)));

      // Signals: prototypes.
      const sc = new SignalClassifier(models);
      const sv = await sc.classify(headlines.map((h) => h.text));
      const ms2 = sigScore(sv.map((v) => v.kind));
      signalDebug.push(...sv.map((v, i) => ({ tier, text: headlines[i]!.text, truth: headlines[i]!.kind, rules: rulesSignal(headlines[i]!.text).kind, ...v })));
      rSigP[tier] = String(ms2.precision);
      rSigF[tier] = String(ms2.falseAlarms);
      rSigR[tier] = String(ms2.recall);
      const comb = sigScore(sv.map((v, i) => combinedSignal(rulesSignal(headlines[i]!.text), v).kind));
      rSigCP[tier] = String(comb.precision);
      rSigCF[tier] = String(comb.falseAlarms);
      rSigCR[tier] = String(comb.recall);

      // Duplicates (synthetic): each company and a re-typed copy of it should pair; different companies shouldn't.
      if (tier === TIERS[0]) {
        const base = companies.map((c) => ({ id: c.slug, name: c.truth.name, country: c.truth.country, domain: c.truth.domain, description: facts.get(c.slug)!.description }));
        const variants = base.map((b) => ({ ...b, id: `${b.id}~copy`, name: `${b.name.toUpperCase()} ${/ltd|inc|gmbh/i.test(b.name) ? "" : "Ltd"}`.trim(), domain: `www.${b.domain}` }));
        const pairs = await duplicateCandidates(models, [...base, ...variants]);
        const right = pairs.filter((p) => p.a.replace("~copy", "") === p.b.replace("~copy", "")).length;
        rDup[tier] = `${pct(right, base.length)} / ${pairs.length - right}`;
      } else rDup[tier] = rDup[TIERS[0]!] ?? "";

      // One-line summaries (Qwen tiers): latency on a sample, examples kept for reading.
      if (models.has.llm) {
        const sample = companies.filter((_, i) => i % 10 === 0);
        const t0 = performance.now();
        for (const c of sample) {
          const f = facts.get(c.slug)!;
          const s = await companySummary(models, { name: c.truth.name, ...f });
          examples[`summary:${tier}:${c.slug}`] = s;
        }
        rSum[tier] = String(Math.round((performance.now() - t0) / sample.length));
      } else rSum[tier] = "no language model";

      const st = await models.status();
      rMem[tier] = String(Math.round(Number(st.peakMemory) / 1024 / 1024));
    } finally {
      models.close();
    }
  }

  const header = ["Step", "Metric", "Rules", ...TIERS.map((t) => `Models (${t})`)];
  const lines = [`| ${header.join(" | ")} |`, `|${header.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${[r.step, r.metric, r.rules, ...TIERS.map((t) => r[t] ?? "")].join(" | ")} |`)];
  console.log(`${companies.length} companies, ${people} people (${titled.length} with titles), ${headlines.length} headlines\n`);
  console.log(lines.join("\n"));
  writeFileSync(OUT, `${JSON.stringify({ at: new Date().toISOString(), companies: companies.length, people, titled: titled.length, headlines: headlines.length, rows, examples, added, signalDebug, titleDebug }, null, 2)}\n`);
}

await main();
