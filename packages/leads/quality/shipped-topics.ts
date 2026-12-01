// The built-in intent topics as the migrations leave them: the seed in 20261202100000_intelligence.sql,
// then every later migration's keyword changes in order. The quality gate and the cross-industry tests
// score these, so they measure what ships (the worker loads the same rows from public.intent_topics).

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Topic, TopicKind } from "../src/intel";

const SEED = "20261202100000_intelligence.sql";
const unquote = (s: string) => s.replace(/''/g, "'");
const listOf = (body: string) => [...body.matchAll(/'((?:[^']|'')*)'/g)].map((k) => unquote(k[1]!));

/** The seeded rows of one migration's `with seed(slug, parent, kind, name, description, keywords)`. */
export function seededTopics(sql: string, idPrefix = ""): Topic[] {
  const rows = [...sql.matchAll(/^\s*\('([a-z0-9-]+)', (null|'[a-z0-9-]+'), '([a-z]+)', '((?:[^']|'')*)', (?:null|'(?:[^']|'')*'), array\[([^\]]*)\]\)/gm)];
  return rows.map((m) => ({
    id: `${idPrefix}${m[1]}`,
    slug: m[1]!,
    parentId: m[2] === "null" ? null : `${idPrefix}${m[2]!.slice(1, -1)}`,
    kind: m[3] as TopicKind,
    name: unquote(m[4]!),
    keywords: listOf(m[5]!),
    workspaceId: null,
  }));
}

/** Applies `update public.intent_topics ... from (values ('slug', array[...]), ...) as v(slug, keywords)` statements. */
export function applyKeywordUpdates(topics: Topic[], sql: string): void {
  const bySlug = new Map(topics.map((t) => [t.slug, t]));
  for (const block of sql.matchAll(/update public\.intent_topics[\s\S]*?from \(values([\s\S]*?)\n\) as v\(slug, keywords\)/g)) {
    for (const m of block[1]!.matchAll(/\('([a-z0-9-]+)', array\[([^\]]*)\]\)/g)) {
      const t = bySlug.get(m[1]!);
      if (!t) throw new Error(`A keyword update names an unknown topic: ${m[1]}`);
      t.keywords = listOf(m[2]!);
    }
  }
}

export function shippedTopics(migrations: string, idPrefix = ""): Topic[] {
  const topics = seededTopics(readFileSync(join(migrations, SEED), "utf8"), idPrefix);
  for (const f of readdirSync(migrations).filter((x) => x.endsWith(".sql") && x > SEED).sort()) applyKeywordUpdates(topics, readFileSync(join(migrations, f), "utf8"));
  return topics;
}
