import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { lit, rows } from "../directory/duck";
import type { LocalDirectory } from "../directory";
import { searchBase } from "../directory/search";
import type { ValueSources } from "./values";

// The Directory's distinct job titles for the title vectors, a page at a time
// (docs/intelligence-reference.md "Search"). The first page writes them, most
// common first, to a Parquet file under the heavy-job memory cap; later pages
// read slices of that file, so the engine never holds millions of titles and
// DuckDB runs one short query a page. The file goes when the pass is done.

export function directoryTitles(dir: LocalDirectory, dataDir: string): Required<Pick<ValueSources, "titles" | "version">> {
  const file = join(dataDir, "search", "directory-titles.parquet");
  const version = () => `${dir.model.search.manifest.version}:${dir.store.manifest.totals?.people ?? 0}`;
  return {
    version,
    titles: async (after, limit) => {
      if (!dir.store.manifest.version) return { values: [], next: null };
      if (after === 0) {
        mkdirSync(join(dataDir, "search"), { recursive: true });
        await dir.store.duck.heavy(async () => {
          const c = await dir.model.connect();
          try {
            await c.run(
              `copy (select title, count(*) as n from ${searchBase(dir.store, dir.model, [], false)} where title is not null and length(title) between 2 and 120 group by title order by n desc, title) to ${lit(file)} (format parquet)`,
            );
          } finally {
            c.closeSync();
          }
        });
      }
      if (!existsSync(file)) return { values: [], next: null };
      const c = await dir.model.connect();
      try {
        const got = await rows<{ title: string }>(c, `select title from read_parquet(${lit(file)}) limit ${limit} offset ${after}`);
        if (got.length < limit) rmSync(file, { force: true });
        return { values: got.map((r) => r.title), next: got.length < limit ? null : after + limit };
      } finally {
        c.closeSync();
      }
    },
  };
}
