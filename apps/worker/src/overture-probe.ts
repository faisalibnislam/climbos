// Times one map search (OpenStreetMap + Overture) and reports peak memory, to
// check Overture on the real machine:
//   fly ssh console -C "node --import tsx src/overture-probe.ts 'dentist' 'Leeds'"
// Reads public map data only; touches no database.

import { latestOvertureRelease, mergeCompanies, OSM_ATTRIBUTION, OVERTURE_ATTRIBUTION, resolveSearchArea, searchOpenStreetMap, searchOverture } from "@climbos/leads";
import { makeCombinedFind, OVERTURE_TIMEOUT_MS } from "./lead-sources";
import { makeOvertureQuery } from "./overture";

const [category = "dentist", place = "Leeds"] = process.argv.slice(2);
const query = makeOvertureQuery({ memoryLimit: `${process.env.OVERTURE_MEMORY_MB ?? 192}MB`, threads: Number(process.env.OVERTURE_THREADS ?? 2) });
let peak = 0;
setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 50).unref();
const ms: Record<string, number> = {};
const timed = async <T,>(name: string, p: Promise<T>) => {
  const t = Date.now();
  try {
    return await p;
  } finally {
    ms[name] = Date.now() - t;
  }
};
const find = makeCombinedFind({
  area: (i) => timed("area", resolveSearchArea(i)),
  osm: (c, a, l) => timed("openstreetmap", searchOpenStreetMap(c, a, l)),
  overture: async (c, b, l) => (await timed("overture", searchOverture(c, b, l, { query, release: () => latestOvertureRelease(), deadlineMs: OVERTURE_TIMEOUT_MS }))).companies,
  merge: mergeCompanies,
  attributions: { openstreetmap: OSM_ATTRIBUTION, overture: OVERTURE_ATTRIBUTION },
  overtureMaxBoxes: Number(process.env.OVERTURE_MAX_BOXES ?? 3),
  onSourceError: (s, e) => console.log(`${s} failed: ${e instanceof Error ? e.message : String(e)}`),
});
const started = Date.now();
const r = await find({ category, place, limit: 60 });
const fromOverture = r.companies.filter((c) => c.source.kind === "overture").length;
console.log(JSON.stringify({ category, place, totalMs: Date.now() - started, ms, sources: r.sources, areas: r.areas, companies: r.companies.length, fromOverture, withWebsite: r.companies.filter((c) => c.website).length, peakRssMb: Math.round(peak / 1e6) }));
process.exit(0);
