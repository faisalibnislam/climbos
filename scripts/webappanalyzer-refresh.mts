// Refreshes climbOS's copy of the webappanalyzer technology fingerprints
// (https://github.com/enthec/webappanalyzer, GPL-3.0, the continuation of
// Wappalyzer's open rules) from a pinned commit.
//
//   node scripts/webappanalyzer-refresh.mts                 # the pinned commit below
//   node scripts/webappanalyzer-refresh.mts --commit <sha>  # another commit (then update PINNED and NOTICE)
//   node scripts/webappanalyzer-refresh.mts --from <dir>    # a local checkout instead of GitHub
//
// Writes packages/leads/data/webappanalyzer/technologies.json and LICENSE.
// Every technology is kept (all categories), with only the fields climbOS
// reads from a page it already fetched: html, scriptSrc, scripts (inline
// script text), meta, headers, cookies, js (globals, read only where static
// HTML shows them), url, and implies, excludes, requires, requiresCategory,
// plus the category ids and the website. Patterns are copied unchanged
// (including Wappalyzer's "\;version:" and "\;confidence:" tags, which
// packages/leads/src/tools.ts interprets). Descriptions, icons, prices, CPEs and
// the fields climbOS can't read without running the page (dom, xhr, css,
// probes) are left out. Patterns longer than 400 characters are dropped (a
// handful; they are slow and rarely specific). Nothing else is changed.
//
// Before switching to a new commit, check the licence is still GPL-3.0 (or
// another licence compatible with AGPL-3.0): the script refuses otherwise.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { convertUpstreamTech as convert } from "../packages/leads/src/fingerprints.ts";

export const PINNED = "7dba7bf3e8b4f25c6a5b4b2c9f5e7a0e73e6a1bf";
const REPO = "enthec/webappanalyzer";
const FILES = ["_", ..."abcdefghijklmnopqrstuvwxyz"].map((c) => `src/technologies/${c}.json`);

type Raw = Record<string, unknown>;

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const commit = opt("--commit") ?? PINNED;
const from = opt("--from");
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("--commit takes a full 40-character commit id.");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "packages/leads/data/webappanalyzer");

async function read(path: string): Promise<string> {
  if (from) return readFile(join(from, path), "utf8");
  const url = `https://raw.githubusercontent.com/${REPO}/${commit}/${path}`;
  const res = await fetch(url, { headers: { "user-agent": "climbOS rule refresh (+https://climbos.app/bot)" } });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.text();
}

async function main() {
  const licence = await read("LICENSE");
  if (!/GNU GENERAL PUBLIC LICENSE\s+Version 3/.test(licence)) throw new Error("The upstream licence is no longer GPL-3.0: check it is compatible with AGPL-3.0 before importing.");
  const categories = JSON.parse(await read("src/categories.json")) as Record<string, { name: string }>;
  const technologies: Record<string, Raw> = {};
  for (const f of FILES) {
    const data = JSON.parse(await read(f)) as Record<string, Raw>;
    for (const [name, t] of Object.entries(data)) {
      const c = convert(t);
      if (c) technologies[name] = c;
    }
  }
  const sorted = Object.fromEntries(Object.entries(technologies).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const doc = {
    source: `https://github.com/${REPO}`,
    commit,
    licence: "GPL-3.0-only",
    categories: Object.fromEntries(Object.entries(categories).map(([id, c]) => [id, c.name])),
    technologies: sorted,
  };
  await mkdir(outDir, { recursive: true });
  const json = JSON.stringify(doc);
  await writeFile(join(outDir, "technologies.json"), json);
  await writeFile(join(outDir, "LICENSE"), licence);
  console.log(`${Object.keys(sorted).length} technologies from ${REPO}@${commit.slice(0, 12)}, ${(json.length / 1024).toFixed(0)} KB`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
