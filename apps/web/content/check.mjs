// Checks the blog's posts: node apps/web/content/check.mjs [topic]
import { existsSync, readdirSync, readFileSync } from "node:fs";
const here = new URL("./blog/", import.meta.url), plan = readFileSync(new URL("../../../docs/blog/plan.md", import.meta.url), "utf8"), only = process.argv[2];
let topic = ""; const want = new Map();
for (const l of plan.split("\n")) { const h = /^## ([\w-]+)$/.exec(l); if (h) topic = h[1]; const r = /^\| ([\w-]+) \| (.+?) \| (.+?) \|/.exec(l); if (r && r[1] !== "slug" && !/^-+$/.test(r[1])) want.set(r[1], { topic, title: r[2] }); }
const pages = [...readFileSync(new URL("../src/site/pages.ts", import.meta.url), "utf8").matchAll(/path: "([^"]+)"/g)].map((m) => m[1]);
let bad = 0; const say = (slug, what) => { bad++; console.log(`${slug}: ${what}`); };
const words = (s) => s.replace(/\]\([^)]*\)/g, "]").replace(/^:::\w*/gm, "").split(/\s+/).filter((w) => /\w/.test(w)).length;
for (const f of readdirSync(here)) if (!want.has(f.replace(/\.md$/, ""))) say(f, "isn't in the plan");
for (const [slug, w] of want) {
  if (only && w.topic !== only) continue;
  const file = new URL(`${slug}.md`, w.topic === "compare" ? new URL("./compare/", import.meta.url) : here); if (!existsSync(file)) { say(slug, "missing"); continue; }
  const text = readFileSync(file, "utf8"), m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text); if (!m) { say(slug, "no head"); continue; }
  const head = Object.fromEntries(m[1].split("\n").map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1).trim()])), body = m[2];
  if (head.title.replace(/[’']/g, "'") !== w.title.replace(/[’']/g, "'")) say(slug, `title should be “${w.title}”`);
  if (head.topic !== w.topic) say(slug, "wrong topic");
  if (!(head.description?.length >= 100 && head.description.length <= 155)) say(slug, `description is ${head.description?.length} characters`);
  if (!head.search || !head.short) say(slug, "search or short is missing");
  for (const n of (head.next ?? "").split(",").map((x) => x.trim())) if (!want.has(n) || want.get(n).topic === "compare" || n === slug) say(slug, `next: ${n || "missing"}`);
  const n = words(body); if (n < 850 || n > 1700) say(slug, `${n} words`);
  for (const [, to] of body.matchAll(/\]\(([^)]+)\)/g)) { if (to.startsWith("/blog/") ? !want.has(to.slice(6)) : /^\/(compare|checklists|tools|glossary)(\/|$)/.test(to) ? false : to.startsWith("/") ? !pages.includes(to) : !/^https:\/\//.test(to)) say(slug, `link ${to}`); }
  const blocks = [...body.matchAll(/^:::(\w+) (.+)\n([\s\S]*?)^:::$/gm)]; if (blocks.length < 2) say(slug, `${blocks.length} drawn blocks`);
  if ((body.match(/^:::/gm) ?? []).length !== blocks.length * 2) say(slug, "a drawn block isn't closed or has no title");
  for (const [, kind, , inside] of blocks) { const rows = inside.trim().split("\n").filter((l) => !l.startsWith("Source:")); if (!["steps", "bars", "climb", "swap", "check", "note"].includes(kind)) say(slug, `no block called ${kind}`); if (["bars", "climb"].includes(kind) && rows.some((r) => !/^[^|]+\| *[\d.]+ *(\||$)/.test(r))) say(slug, `${kind}: every row needs a name and a number`); if (["steps", "swap"].includes(kind) && rows.some((r) => !r.includes("|"))) say(slug, `${kind}: every row needs a |`); }
  for (const [re, why] of [[/—|–(?!\d)| - /, "a dash joins words"], [/[A-Za-z]'[a-z]|"/, "straight quotes"], [/\b(crucial|seamless\w*|robust|delve|leverag\w*|unlock\w*|pivotal|testament|tapestry|game.?changer|elevate|landscape)\b/i, "machine word"], [/mac app|local mcp|webgrade|\b(opus|sonnet|haiku|fable|gpt-?\d)\b/i, "a name we never use"], [/\b(in our (tests|experience|data)|our customers|we(’ve| have) (seen|found))\b/i, "claims experience we don’t have"], [/\bnot (just|only|merely)\b/i, "not just X"], [/^# |<\w+|!\[/m, "markup that isn’t allowed"]]) { const hit = re.exec(body.replace(/\]\([^)]*\)/g, "]")); if (hit) say(slug, `${why}: “${body.replace(/\]\([^)]*\)/g, "]").slice(Math.max(0, hit.index - 25), hit.index + 30).replace(/\n/g, " ")}”`); }
}
console.log(bad ? `${bad} to fix` : "All good"); process.exit(bad ? 1 : 0);
