// People for a country, in two steps with a writer between them.
//   node tools/world.mjs plan <code> <folder>    writes <code>-1.rows.json and <code>-2.rows.json, fifty people each to write
//   node tools/world.mjs join <code> <folder>    checks <code>-1.json and <code>-2.json, and makes shared/world/<code>.json
//   node tools/world.mjs relink <folder>         the same for the built-in groups whose traits were tied: relink.rows.json
//   node tools/world.mjs relinked <folder>       checks relink.json and puts the new traits and habits in place
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { countryOf, planPeople, seeded } from "../src/world.ts";
import { spread, spreadTraits } from "../src/spread.ts";
import { withFaces } from "../src/faces.ts";
import { lookFor } from "./looks.mjs";
import { TOPICS } from "../src/types.ts";
import { wrongWords } from "../src/wording.ts";
const [what, a, b] = process.argv.slice(2), here = (p) => new URL(`../shared/${p}`, import.meta.url), json = (p) => JSON.parse(readFileSync(p, "utf8"));
const lines = (list) => `[\n${list.map((x) => JSON.stringify(x)).join(",\n")}\n]\n`;
/** engine.json as the Mac app first wrote it: keys in order, a space before each colon. */
const spaced = (v, pad = "") => (v && typeof v === "object" ? (Array.isArray(v) ? (v.length ? `[\n${v.map((x) => `${pad}  ${spaced(x, `${pad}  `)}`).join(",\n")}\n${pad}]` : "[\n\n" + pad + "]") : `{\n${Object.keys(v).sort().map((k) => `${pad}  ${JSON.stringify(k)} : ${spaced(v[k], `${pad}  `)}`).join(",\n")}\n${pad}}`) : JSON.stringify(v));
const problems = []; const need = (ok, who, why) => { if (!ok) problems.push(`${who}: ${why}`); return ok; };
const text = (who, field, t, least, most) => { if (need(typeof t === "string" && t.trim() === t && t.length >= least && t.length <= most, who, `${field} needs ${least} to ${most} characters, has ${t?.length}`)) { const w = wrongWords(t); need(!w, who, `${field} ${w}`); need(!/[—;]/.test(t), who, `${field} has a dash or a semicolon`); } };
const done = (said) => { if (problems.length) { console.log(problems.slice(0, 60).join("\n")); console.log(problems.length, "problems"); process.exit(1); } console.log(said); };

if (what === "plan") for (const part of [1, 2]) {
  const c = countryOf(a), rows = planPeople(c, 50, seeded(`${a}-${part}`), (part - 1) * 50);
  writeFileSync(`${b}/${a}-${part}.rows.json`, lines(rows.map(({ pays: _, traits, ...r }, i) => ({ n: i + 1, ...r, ...traits })))); console.log(`${a}-${part}.rows.json`, "ways to pay:", c.detail.pays.map(([p, s]) => `${p} ${s}%`).join(", "));
}
if (what === "join") {
  const c = countryOf(a), names = new Set(), groups = [1, 2].map((part) => {
    const rows = planPeople(c, 50, seeded(`${a}-${part}`), (part - 1) * 50), wrote = new Map(json(`${b}/${a}-${part}.json`).map((w) => [w.n, w])), jobs = new Map(), id = `${a}-${part}`;
    const people = rows.map((r, i) => {
      const w = wrote.get(i + 1) ?? {}, who = `${id} #${i + 1} ${w.name ?? "missing"}`;
      if (r.language === "Other") need(typeof w.language === "string" && w.language.length > 2 && w.language !== "Other", who, "language: the row says Other, so say which");
      text(who, "name", w.name, 3, 60); text(who, "occupation", w.occupation, 3, 60); text(who, "temperament", w.temperament, 50, 220); text(who, "home", w.home, 4, 90); need(typeof w.region === "string" && w.region.length > 1 && w.region.length <= 80, who, "region is missing");
      need(!names.has(w.name), who, "this name is taken"); names.add(w.name); need(!/^[A-Z][a-z]/.test(w.occupation ?? ""), who, "occupation starts with a capital"); need(!/\b(?:son|daughter)\b/i.test(w.occupation ?? ""), who, "occupation says their gender"); jobs.set(w.occupation, (jobs.get(w.occupation) ?? 0) + 1); need(jobs.get(w.occupation) <= 2, who, `third ${w.occupation}`);
      need(Array.isArray(w.pays) && w.pays.length >= 1 && w.pays.length <= 3 && w.pays.every((p) => r.pays.includes(p)), who, `pays must be 1 to 3 of: ${r.pays.join(", ")}`); need(!/^You\b/.test(w.home ?? ""), who, "home goes after a comma");
      for (const [k, h] of Object.entries(w.habits ?? {})) { need(TOPICS.includes(k), who, `no topic ${k}`); text(who, k, h, 15, 200); need(/^You(r|'re|'ve|'d)?\b/.test(h), who, `${k} starts with You`); }
      const life = { place: r.place, region: w.region, home: w.home, net: r.net, schooling: r.schooling, pays: w.pays, ...(w.speaks?.length ? { speaks: w.speaks.slice(0, 3) } : {}), ...(r.faith ? { faith: r.faith } : {}), ...(w.habits && Object.keys(w.habits).length ? { habits: Object.fromEntries(TOPICS.filter((t) => w.habits[t]).map((t) => [t, w.habits[t]])) } : {}) };
      return { id: `${id}-${String(i + 1).padStart(2, "0")}`, name: w.name, age: r.age, gender: r.gender, country: c.name, language: r.language === "Other" ? w.language : r.language, english: r.english, occupation: w.occupation, income: r.income, temperament: w.temperament, device: r.device, need: r.need, ...r.traits, life };
    });
    const topics = TOPICS.map((t) => people.filter((p) => p.life.habits?.[t]).length), first = new Map(); for (const p of people) { const f = (p.temperament ?? "").split(" ").slice(0, 2).join(" "); first.set(f, (first.get(f) ?? 0) + 1); }
    for (const [f, n] of first) need(n <= 4, id, `${n} temperaments start with “${f}”`);
    TOPICS.forEach((t, i) => need(topics[i] >= 8, id, `only ${topics[i]} people have a habit for ${t}; at least 8`));
    const ages = people.map((p) => p.age), langs = new Set(people.map((p) => p.language)).size;
    return { id, name: part === 1 ? c.name : `${c.name} 2`, about: `Fifty${part === 1 ? "" : " more"} people aged ${Math.min(...ages)} to ${Math.max(...ages)} across ${/^United/.test(c.name) ? "the " : ""}${c.name}${langs > 1 ? `, with ${langs} first languages` : ""}. ${Math.round((100 * people.filter((p) => p.device === "phone").length) / 50)}% on phones. One in five has an access need.`, people };
  });
  done(`${a}: ${groups.map((g) => g.about).join(" | ")}`);
  mkdirSync(here("world/"), { recursive: true });
  writeFileSync(here(`world/${a}.json`), `{"code":"${a}","groups":[\n${groups.map((g) => `{"id":${JSON.stringify(g.id)},"name":${JSON.stringify(g.name)},"about":${JSON.stringify(g.about)},"people":${lines(withFaces(g.people, g.people.map((p) => lookFor(a, p)))).trim()}}`).join(",\n")}\n]}\n`);
}
const linked = () => { const engine = json(here("engine.json")), us = json(here("us.json")); return { engine, us, groups: [{ id: "built-in", name: "Everyday people", people: engine.personas }, ...us] }; };
// Traits dealt out at random can contradict a job or a reading difficulty. Those people swap that one trait with someone in the group it suits, so the group's spread stays as it was.
const TECHNICAL = /\b(?:IT|software|developer|programmer|engineering technician|data (?:scientist|analyst|engineer)|computer science|UX|network|product manager|online .*(?:owner|seller))\b/i;
const fitted = (g, turn = 0) => {
  const t = spreadTraits(g.people.length, seeded(`relink-${g.id}${turn || ""}`)), dyslexic = (p) => /dyslex/i.test(p.need ?? ""), technical = (p) => TECHNICAL.test(p.occupation);
  const swap = (is, k, wrong, right) => { g.people.forEach((p, i) => {
    if (!is(p) || !wrong(t[i][k])) return;
    const j = g.people.map((_, x) => x).filter((x) => !is(g.people[x]) && right(t[x][k]) && !(k === "techSkill" && (g.people[x].age < 30 || /engineer|electric|pilot|architect/i.test(g.people[x].occupation)))).sort((x, y) => g.people[y].age - g.people[x].age)[0];
    if (j !== undefined) [t[i][k], t[j][k]] = [t[j][k], t[i][k]];
  }); };
  swap(technical, "techSkill", (v) => v < 60, (v) => v >= 65); swap(dyslexic, "reading", (v) => v > 45, (v) => v <= 35);
  // Swaps can tie two traits together in a small group. Then deal that group again.
  return turn < 40 && spread(g.people.map((p, i) => ({ ...p, ...t[i] }))).tied.length ? fitted(g, turn + 1) : t;
};
if (what === "relink") {
  const out = linked().groups.flatMap((g) => { const t = fitted(g); return g.people.map((p, i) => ({ id: p.id, group: g.name, age: p.age, country: p.country, occupation: p.occupation, language: p.language, english: p.english, device: p.device, need: p.need, was: p.temperament, ...t[i] })); });
  writeFileSync(`${a}/relink.rows.json`, lines(out)); console.log(out.length, "people");
}
if (what === "relinked") {
  const { engine, us, groups } = linked(), wrote = new Map(json(`${a}/relink.json`).map((w) => [w.id, w.temperament]));
  for (const g of groups) {
    const t = fitted(g);
    g.people.forEach((p, i) => { const w = wrote.get(p.id); text(p.id, "temperament", w, 50, 220); need(w !== p.temperament, p.id, "temperament is the old one"); Object.assign(p, t[i], { temperament: w, id: `${p.id}b` }); });
    need(g.people.length < 10 || !spread(g.people).tied.length, g.id, "traits are still tied");
  }
  done(`${groups.length} groups`);
  // Only the people: the order of everything else is part of the prompts' mark.
  const before = readFileSync(here("engine.json"), "utf8"), from = before.indexOf('"personas" : ['), to = before.indexOf("\n  ]", from) + 4;
  writeFileSync(here("engine.json"), `${before.slice(0, from)}"personas" : ${spaced(engine.personas, "  ")}${before.slice(to)}`); writeFileSync(here("us.json"), JSON.stringify(us));
}
