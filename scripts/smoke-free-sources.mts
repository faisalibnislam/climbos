// Live smoke test for the free public sources (plan stage 2c): reads a few
// real public companies' sites, then runs the phone check, DNS records,
// feeds, the Wayback Machine, crt.sh, government contracts and grants
// (USAspending.gov, Contracts Finder), GitHub and Hacker News against them,
// and prints what each found. Uses the live services, gently (one company at
// a time, the usual pacing; GitHub allows 60 unauthenticated requests an
// hour, about 6 per company). Not part of the test suite.
//
//   node --import tsx ../../scripts/smoke-free-sources.mts (from apps/worker, where tsx is installed) [domain|Name|CC ...]

import { ALL_SOURCES_ON, checkPhones, describePhoneCheck, enrichFromWebsite, memorySourceCache, phoneRegion, runCompanySources, siteInfoFromFacts } from "../packages/leads/src/index.ts";
import { detectStack } from "../packages/leads/src/tools.ts";

const DEFAULT = [
  { domain: "palantir.com", name: "Palantir Technologies", country: "US" },
  { domain: "plausible.io", name: "Plausible Analytics", country: "EE" },
  { domain: "gocardless.com", name: "GoCardless", country: "GB" },
  { domain: "livekit.io", name: "LiveKit", country: "US" },
  { domain: "buffer.com", name: "Buffer", country: "US" },
];

const args = process.argv.slice(2);
const companies = args.length
  ? args.map((a) => {
      const [domain, name, country] = a.split("|");
      return { domain: domain!, name: name ?? null, country: country ?? null };
    })
  : DEFAULT;
const cache = memorySourceCache();
let last = 0;
const pacer = (gapMs: number) => async () => {
  const wait = Math.max(0, last + gapMs - Date.now());
  last = Date.now() + wait;
  if (wait) await new Promise((r) => setTimeout(r, wait));
};

for (const c of companies) {
  const t0 = Date.now();
  console.log(`\n=== ${c.domain} ===`);
  let facts;
  try {
    facts = await enrichFromWebsite(`https://${c.domain}`, { detectStack, maxPages: 6, timeBudgetMs: 25_000 });
  } catch (e) {
    console.log(`  website: failed (${e instanceof Error ? e.message : e})`);
    continue;
  }
  const region = phoneRegion(c.country, c.domain);
  const phones = checkPhones(facts.phones.map((p) => p.number), region);
  console.log(`  phones:  ${describePhoneCheck(phones)} ${phones.valid.map((p) => `${p.display} (${p.type ?? "?"})`).join(", ")}`);
  console.log(`  pages:   team=${facts.teamPage ?? "-"} about=${facts.aboutPage ?? "-"} careers=${facts.careersPage ?? "-"} pricing=${facts.pricingPage ?? "-"} feeds=${(facts.feeds ?? []).join(" ") || "-"}`);
  console.log(`  github:  ${(facts.githubLinks ?? []).slice(0, 4).join(" ") || "-"}`);
  const out = await runCompanySources(siteInfoFromFacts(facts, c.domain, { name: c.name, country: c.country }), {
    enabled: ALL_SOURCES_ON,
    prev: {},
    deps: { cache, pace: { wayback: pacer(1_500), crtsh: pacer(3_000), gov_contracts: pacer(1_000), github: pacer(1_000), hackernews: pacer(500) } },
  });
  for (const l of out.log) console.log(`  ${l.source.padEnd(13)} ${l.ok ? "ok " : "ERR"} ${Math.round(l.ms / 100) / 10}s  ${l.note ?? l.error ?? ""}`);
  if (out.githubTech?.length) console.log(`  tech:    ${out.githubTech.map((t) => `${t.name} (github)`).join(", ")}`);
  for (const s of out.signals) {
    console.log(`  signal:  [${s.kind}] ${s.title}`);
    const d = s.detail as { before?: string; after?: string };
    if (d.before || d.after) console.log(`           before: ${d.before?.slice(0, 160)}\n           after:  ${d.after?.slice(0, 160)}`);
  }
  console.log(`  (${Math.round((Date.now() - t0) / 1000)} s)`);
}
