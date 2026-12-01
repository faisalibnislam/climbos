// Live smoke test for plan stage 2c items 6 and 7: the Chrome UX Report
// (real visitors' Core Web Vitals) and Common Crawl (the archived copy of a
// site through the website reader, and the domain's link rank). Uses the live
// services, gently. Not part of the test suite.
//
//   node --import tsx ../../scripts/smoke-crux-commoncrawl.mts (from apps/worker, where tsx is installed) [domain ...]
//
// Environment:
//   CRUX_API_KEY or PAGESPEED_API_KEY  a Google key (CrUX is skipped without one)
//   COMMONCRAWL_DIR                    where the rank index goes (skipped without one; the first run downloads 2.5 GB,
//                                      as the Admin control does)
//   SMOKE_SKIP=crux,archive,rank       parts to leave out

import { describeArchive, memorySourceCache, readArchivedSite } from "../packages/leads/src/index.ts";
import { formatVital, passesCoreWebVitals, readCrux, RankStore, VITAL_METRICS, type CruxRecord } from "../packages/seo/src/index.ts";

const DEFAULT = ["basecamp.com", "plausible.io", "monzo.com", "gocardless.com", "buffer.com"];
const domains = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT;
const skip = new Set((process.env.SMOKE_SKIP ?? "").split(",").filter(Boolean));
const key = process.env.CRUX_API_KEY?.trim() || process.env.PAGESPEED_API_KEY?.trim() || "";
const cache = memorySourceCache();

const line = (r: CruxRecord | null) => (r ? VITAL_METRICS.map((m) => `${m.toUpperCase()} ${formatVital(m, r.metrics[m]?.p75 ?? null)} (${Math.round((r.metrics[m]?.good ?? 0) * 100)}% good)`).join(", ") + ` | passes CWV: ${passesCoreWebVitals(r)}` : "no data");

const store = process.env.COMMONCRAWL_DIR && !skip.has("rank") ? new RankStore({ dir: process.env.COMMONCRAWL_DIR }) : null;
if (store) {
  const t0 = Date.now();
  console.log("Preparing the Common Crawl rank index (downloads once)...");
  const timer = setInterval(async () => {
    const s = await store.status();
    if (s.state === "downloading" || s.state === "building") console.log(`  ${s.detail} (${s.percent}%)`);
  }, 30_000);
  await store.download();
  clearInterval(timer);
  console.log(`  ready after ${Math.round((Date.now() - t0) / 1000)} s:`, JSON.stringify(await store.status()));
}

for (const domain of domains) {
  console.log(`\n== ${domain}`);
  if (key && !skip.has("crux")) {
    const t0 = Date.now();
    try {
      const r = await readCrux(domain, { apiKey: key, cache });
      console.log(`CrUX via ${r.via} (${Date.now() - t0} ms), origin ${r.origin}`);
      console.log(`  phone:   ${line(r.originRecords.phone)}`);
      console.log(`  desktop: ${line(r.originRecords.desktop)}`);
      for (const u of r.urls) console.log(`  ${u.url} phone: ${line(u.records.phone)}`);
      if (r.trend.phone) console.log(`  trend: ${r.trend.phone.periods.length} weeks, LCP p75 ${r.trend.phone.p75.lcp?.slice(-4).join(" -> ")}`);
      for (const n of r.notes) console.log(`  note: ${n}`);
    } catch (e) {
      console.log(`CrUX failed: ${e instanceof Error ? e.message : e}`);
    }
  }
  if (!skip.has("archive")) {
    const t0 = Date.now();
    try {
      const a = await readArchivedSite(domain, "blocked", { cache, maxPages: 5 });
      if (!a) console.log("Common Crawl: no copy in the last three crawls");
      else {
        console.log(`Common Crawl (${Date.now() - t0} ms): ${describeArchive(a.archive)}`);
        console.log(`  captured ${a.archive.capturedAt}; pages ${a.archive.pages.map((p) => p.url).join(", ")}`);
        console.log(`  title "${a.facts.title}"; ${a.facts.emails.length} emails, ${a.facts.phones.length} phones, ${a.facts.people.length} people, ${a.facts.tech.length} tech, ${a.facts.socials.length} socials`);
      }
    } catch (e) {
      console.log(`Common Crawl failed: ${e instanceof Error ? e.message : e}`);
    }
  }
  if (store) {
    const r = await store.lookup(domain);
    console.log("Rank:", r.state === "ready" ? (r.rank ? `${r.rank.name} #${r.rank.rank.toLocaleString("en")} of ${r.rank.of.toLocaleString("en")} (top ${r.rank.topPercent}%)` : "not in the graph") : JSON.stringify(r));
  }
}
process.exit(0);
