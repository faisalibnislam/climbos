// The practice money. Every call to Claude goes through here, is priced as Anthropic prices it, and is refused once the total could pass the limit.
// The list of calls is kept on disk, so the limit holds across days and restarts.
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, closeSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cost } from "@climbos/cloud/money";
import type { Usage } from "@climbos/engine";
import type { Cloud, Gateway } from "../src/gateway.ts";

/** Dollars, approved by the owner on 2026-12-20. */
export const LIMIT = 100;
export const FOLDER = fileURLToPath(new URL("./results/", import.meta.url));

type Line = { at: string; ref: string; model: string; cost: number; for: string };
export class Budget {
  spent = 0; private held = new Map<string, number>(); private file: string; private lock: string;
  /** What the calls from now on are for. Shown in the list. */
  purpose = "";
  constructor(private limit = LIMIT, folder = FOLDER) {
    mkdirSync(folder, { recursive: true });
    this.file = `${folder}spending.jsonl`; this.lock = `${folder}spending.lock`;
    try { closeSync(openSync(this.lock, "wx")); } catch { throw new Error(`Another practice run is going on, or the last one crashed. If none is running, delete ${this.lock}`); }
    if (existsSync(this.file)) for (const l of readFileSync(this.file, "utf8").split("\n")) if (l) this.spent += (JSON.parse(l) as Line).cost;
  }
  get left() { return this.limit - this.spent - [...this.held.values()].reduce((a, b) => a + b, 0); }
  /** Spends no more than this from here on, even if the limit would allow it. */
  only(dollars: number) { this.limit = Math.min(this.limit, this.spent + dollars); }
  close() { rmSync(this.lock, { force: true }); }

  /** Stands in for the cloud's credit: the same two calls, against this list. */
  gateway(key: string, baseURL?: string): Gateway {
    const cloud = (async (name: string, a: { ref: string; model: string; estimate?: number; usage?: Usage | null }) => {
      if (name === "credits.reserve") {
        const most = a.estimate! / 1_000_000;
        if (most > this.left) return { ok: false, reason: "limit" };
        this.held.set(a.ref, most);
        return { ok: true, key: null, own: false };
      }
      if (name !== "credits.settle") throw new Error(`The practice run doesn't know ${name}`);
      const most = this.held.get(a.ref) ?? 0;
      this.held.delete(a.ref);
      // Without a count from Anthropic the whole estimate is taken, so a mistake never makes room.
      const paid = a.usage ? cost(a.model, a.usage) / 1_000_000 : most;
      this.spent += paid;
      appendFileSync(this.file, `${JSON.stringify({ at: new Date().toISOString(), ref: a.ref, model: a.model, cost: paid, for: this.purpose } satisfies Line)}\n`);
      return { charged: Math.ceil(paid * 1_000_000), total: Math.ceil(this.spent * 1_000_000) };
    }) as unknown as Cloud;
    return { cloud, key, ...(baseURL ? { baseURL } : {}) };
  }
}
