// Live smoke test for the free public sources (plan stage 2c): reads a few
// real public companies' sites, then runs the phone check, DNS records,
// feeds, the Wayback Machine and crt.sh against them, and prints what each
// found. Uses the live services, gently (one company at a time, the usual
// pacing). Not part of the test suite.
//
//   node --import tsx scripts/smoke-free-sources.mts (from apps/worker, where tsx is installed) [domain ...]

import { checkPhones, describePhoneCheck, enrichFromWebsite, memorySourceCache, phoneRegion, runCompanySources, siteInfoFromFacts } from "../packages/leads/src/index.ts";
import { detectStack } from "../packages/leads/src/tools.ts";

const DEFAULT = [
  { domain: "basecamp.com", country: "US" },
  { domain: "plausible.io", country: "EE" },
  { domain: "monzo.com", country: "GB" },
  { domain: "gocardless.com", country: "GB" },
  { domain: "buffer.com", country: "US" },
];

const args = process.argv.slice(2);
const companies = args.length ? args.map((domain) => ({ domain, country: null as string | null })) : DEFAULT;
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
  const out = await runCompanySources(siteInfoFromFacts(facts, c.domain), {
    enabled: { dns: true, feeds: true, wayback: true, crtsh: true },
    prev: {},
    deps: { cache, pace: { wayback: pacer(1_500), crtsh: pacer(3_000) } },
  });
  for (const l of out.log) console.log(`  ${l.source.padEnd(8)} ${l.ok ? "ok " : "ERR"} ${Math.round(l.ms / 100) / 10}s  ${l.note ?? l.error ?? ""}`);
  for (const s of out.signals) {
    console.log(`  signal:  [${s.kind}] ${s.title}`);
    const d = s.detail as { before?: string; after?: string };
    if (d.before || d.after) console.log(`           before: ${d.before?.slice(0, 160)}\n           after:  ${d.after?.slice(0, 160)}`);
  }
  console.log(`  (${Math.round((Date.now() - t0) / 1000)} s)`);
}
