// Makes shared/countries.json from public statistics.   node tools/countries.mjs <folder>
// The folder holds: wb.json (World Bank Open Data, CC BY 4.0: ages, urban, internet users), ti.json, ln.json and tn.json (Unicode CLDR: languages by territory,
// and names), and stats/<code>.json for the countries with people of their own, each with the addresses its figures came from.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const dir = process.argv[2], json = (f) => JSON.parse(readFileSync(`${dir}/${f}`, "utf8"));
const wb = json("wb.json"), land = json("ti.json").supplemental.territoryInfo, names = json("ln.json").main.en.localeDisplayNames.languages, places = json("tn.json").main.en.localeDisplayNames.territories;
/** Languages as people call them. CLDR counts speakers, so second languages are in it too: English is kept as a first language only where it is one. */
const CALLED = { Bangla: "Bengali", Chinese: "Mandarin" }, ENGLISH = new Set(["us", "gb", "ca", "au", "nz", "ie", "jm", "bb", "bs", "tt", "gy", "bz", "bm", "ky", "gi", "im", "je", "gg", "ag", "dm", "gd", "kn", "lc", "vc", "vi", "ai", "ms", "vg", "tc", "fk"]);
/** Languages many learn at school or at work, kept only where they are a first language. */
const LEARNED = {
  English: ENGLISH, French: new Set("fr be ch ca lu mc gp mq gf re nc pf bl mf wf pm".split(" ")),
  Spanish: new Set("es mx gt hn sv ni cr pa cu do pr co ve ec pe bo py cl ar uy us gq ad gi bz".split(" ")), Portuguese: new Set("pt br ao mz cv st gw lu ch ad".split(" ")),
  German: new Set("de at ch li lu be it".split(" ")), Russian: new Set("ru by kz ua lv ee kg md il".split(" ")), Italian: new Set("it ch sm va".split(" ")), Hindi: new Set(["in", "fj", "np"]),
};
const languages = (code) => {
  const spoken = Object.entries(land[code.toUpperCase()]?.languagePopulation ?? {}).map(([k, v]) => [names[k.replace("_", "-")] ?? names[k.split("_")[0]], Number(v._populationPercent)]).filter(([n, v]) => n && v >= 1), first = spoken.filter(([n]) => !(LEARNED[n] && !LEARNED[n].has(code)));
  // Where only a learned language is on record, it is better than none.
  const all = first.length ? first : spoken.length ? spoken : [["English", 100]];
  const each = new Map(); for (const [n, v] of all) each.set(CALLED[n] ?? n, (each.get(CALLED[n] ?? n) ?? 0) + v);
  const own = [...each].sort((a, b) => b[1] - a[1]).slice(0, 8), total = own.reduce((s, [, v]) => s + v, 0);
  return own.map(([n, v]) => [n, Math.round((1000 * v) / total) / 10]);
};
const out = Object.entries(wb).filter(([, c]) => c.pop > 50_000).map(([code, c]) => {
  const base = { code, name: places[code.toUpperCase()] ?? c.name, ages: c.ages, urban: c.urban, internet: c.internet ?? 80, languages: languages(code) }, f = `stats/${code}.json`;
  if (!existsSync(`${dir}/${f}`)) return base;
  const s = json(f);
  if (s.languages?.length) base.languages = s.languages;
  return { ...base, detail: { regions: s.regions, faiths: s.faiths, phone: s.phone, net: s.net, schooling: s.schooling, pays: s.pays, english: s.english, ...(s.nationalities ? { origins: s.nationalities } : {}), ...(["us", "ca", "gb", "au", "de", "br"].includes(code) ? { nonBinary: 2 } : {}), sources: s.sources, ...(s.notes ? { notes: s.notes } : {}) } };
}).sort((a, b) => a.name.localeCompare(b.name, "en"));
writeFileSync(new URL("../shared/countries.json", import.meta.url), `[\n${out.map((c) => JSON.stringify(c)).join(",\n")}\n]\n`);
console.log(out.length, "countries,", out.filter((c) => c.detail).length, "in detail;", out.filter((c) => !c.languages.length).map((c) => c.name).join(", ") || "all have languages");
