import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { Memfs2OpfsFS } from "@electric-sql/pglite/memfs2opfs";
import { runBench } from "./bench";

// The OPFS variant of the window benchmark: OPFS sync access handles only exist in workers.
self.onmessage = async (e: MessageEvent<{ migrations: { name: string; sql: string }[]; name: string }>) => {
  try {
    const result = await runBench(
      "window: OPFS in a worker (memfs2opfs)",
      () => PGlite.create({ fs: new Memfs2OpfsFS(e.data.name), extensions: { pg_trgm } }),
      e.data.migrations,
      (m) => self.postMessage({ log: m }),
    );
    self.postMessage({ result });
  } catch (err) {
    self.postMessage({ error: err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : String(err) });
  }
};
