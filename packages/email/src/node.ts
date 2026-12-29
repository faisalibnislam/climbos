// The real DNS for the runner (Node only). Tests use a fake Dns instead.
import { Resolver } from "node:dns/promises";
import type { Dns } from "./auth.ts";

export { authChecks, orgDomain, type Dns } from "./auth.ts";

const EMPTY = new Set(["ENOTFOUND", "ENODATA"]);

export function nodeDns(o: { timeoutMs?: number } = {}): Dns {
  const r = new Resolver({ timeout: o.timeoutMs ?? 5000, tries: 2 });
  const quiet = async <T,>(f: () => Promise<T[]>): Promise<T[]> => {
    try { return await f(); } catch (e) { if (EMPTY.has((e as { code?: string }).code ?? "")) return []; throw e; }
  };
  return {
    txt: (name) => quiet(async () => (await r.resolveTxt(name)).map((parts) => parts.join(""))),
    mx: (name) => quiet(() => r.resolveMx(name)),
    // Either kind of address will do. One that isn't there says nothing about the other.
    a: async (name) => { const four = await quiet(() => r.resolve4(name)); return four.length ? four : await quiet(() => r.resolve6(name)); },
  };
}
