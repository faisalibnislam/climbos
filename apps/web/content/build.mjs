// Turns the posts in content/ into the data the site reads: node content/build.mjs. A test fails when it's forgotten.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const at = (p) => new URL(p, import.meta.url), DATE = "2026-12-23";
const read = (dir) => readdirSync(at(`./${dir}/`)).filter((f) => f.endsWith(".md")).sort().map((f) => {
  const [, head, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(readFileSync(at(`./${dir}/${f}`), "utf8")), h = Object.fromEntries(head.split("\n").map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1).trim()]));
  return { slug: f.slice(0, -3), title: h.title, description: h.description, topic: h.topic, short: h.short, date: h.date ?? DATE, next: h.next.split(",").map((x) => x.trim()), minutes: Math.max(3, Math.round(body.split(/\s+/).length / 220)), body: body.trim() };
});
export const made = () => ({ posts: read("blog"), compare: read("compare") });
if (process.argv[1] === fileURLToPath(import.meta.url)) { const m = made(); writeFileSync(at("../src/site/blog/posts.json"), `${JSON.stringify(m, null, 1)}\n`); console.log(m.posts.length, "posts,", m.compare.length, "comparisons"); }
