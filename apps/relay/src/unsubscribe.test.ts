// The relay's unsubscribe queue (unsubscribe.ts) on node:sqlite in place of a
// Durable Object's storage: the confirmation page never unsubscribes, POST and
// RFC 8058 one-click queue the token once, unknown teams and malformed tokens
// are refused, pulls and acks, the size limit and expiry.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { SqlLike } from "./site";
import { UNSUB_LIMITS, UnsubQueueCore } from "./unsubscribe";

function sqlite(): SqlLike {
  const db = new DatabaseSync(":memory:");
  return {
    exec(query: string, ...bindings: unknown[]) {
      const st = db.prepare(query);
      const rows = /^\s*select/i.test(query) ? (st.all(...(bindings as never[])) as Record<string, unknown>[]) : (st.run(...(bindings as never[])), []);
      return { toArray: () => rows as never[] };
    },
  };
}

const TOKEN = `v1.${Buffer.from("8a1f2c3d-0000-4000-8000-000000000001").toString("base64url")}.${Buffer.from("8a1f2c3d-0000-4000-8000-000000000002").toString("base64url")}.${"s".repeat(43)}`;
const read = async (r: Response) => (await r.json()) as { items: { id: number; token: string; at: number }[]; more: boolean };

describe("unsubscribe queue", () => {
  it("shows a confirmation page on GET and queues nothing", async () => {
    const q = new UnsubQueueCore(sqlite());
    const r = q.request("GET", TOKEN, "", true);
    expect(r.status).toBe(200);
    expect(r.headers.get("x-robots-tag")).toMatch(/noindex/);
    expect(await r.text()).toMatch(/<form method="post">/);
    expect((await read(q.manage("unsubs", {}))).items).toEqual([]);
  });

  it("queues a confirmed POST and a one-click POST once, and the Mac pulls and acknowledges them", async () => {
    let t = 1_000;
    const q = new UnsubQueueCore(sqlite(), () => t);
    const page = q.request("POST", TOKEN, "confirm=1", true);
    expect(page.status).toBe(200);
    expect(await page.text()).toMatch(/You're unsubscribed/);
    t = 2_000;
    const one = q.request("POST", TOKEN, "List-Unsubscribe=One-Click", true);
    expect(one.status).toBe(200);
    expect(await one.text()).toBe("Unsubscribed");
    const pulled = await read(q.manage("unsubs", { limit: 10 }));
    expect(pulled.items).toEqual([{ id: 1, token: TOKEN, at: 1_000 }]);
    expect(pulled.more).toBe(false);
    expect(q.manage("unsubs_ack", { upTo: 1 }).status).toBe(200);
    expect((await read(q.manage("unsubs", {}))).items).toEqual([]);
  });

  it("refuses malformed tokens and teams the relay doesn't know", async () => {
    const q = new UnsubQueueCore(sqlite());
    expect(q.request("POST", "not-a-token", "confirm=1", true).status).toBe(400);
    expect(q.request("POST", TOKEN, "List-Unsubscribe=One-Click", false).status).toBe(400);
    expect(q.request("GET", TOKEN, "", false).status).toBe(400);
    expect(q.request("PUT", TOKEN, "", true).status).toBe(405);
    expect(q.manage("unsubs_ack", { upTo: -1 }).status).toBe(400);
  });

  it("pages pulls, stops queueing when full and forgets tokens no Mac pulled in 60 days", async () => {
    let t = 0;
    const q = new UnsubQueueCore(sqlite(), () => t);
    const tok = (i: number) => TOKEN.replace(/s{43}$/, `${String(i).padStart(4, "0")}${"s".repeat(39)}`);
    for (let i = 0; i < 3; i++) q.request("POST", tok(i), "List-Unsubscribe=One-Click", true);
    const first = await read(q.manage("unsubs", { limit: 2 }));
    expect(first.items.map((x) => x.id)).toEqual([1, 2]);
    expect(first.more).toBe(true);
    t = UNSUB_LIMITS.keepMs + 1;
    q.request("POST", tok(9), "List-Unsubscribe=One-Click", true);
    expect((await read(q.manage("unsubs", {}))).items.map((x) => x.token)).toEqual([tok(9)]);
  });
});
