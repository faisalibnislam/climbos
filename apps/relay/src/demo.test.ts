// "Request a demo" on the relay (demo.ts) on node:sqlite in place of a Durable Object's storage: the honeypot and the
// time check, validation, one waiting request per email, the address and overall hourly limits, the waiting cap,
// pulls and acknowledgements, expiry, and the allowed origins.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { SqlLike } from "./site";
import { DEMO_LIMITS, DEMO_ORIGINS, DemoQueueCore, allowedOrigins, demoCors } from "./demo";

function sqlite(): { sql: SqlLike; db: DatabaseSync } {
  const db = new DatabaseSync(":memory:");
  return {
    db,
    sql: {
      exec(query: string, ...bindings: unknown[]) {
        const st = db.prepare(query);
        const rows = /^\s*select/i.test(query) ? (st.all(...(bindings as never[])) as Record<string, unknown>[]) : (st.run(...(bindings as never[])), []);
        return { toArray: () => rows as never[] };
      },
    },
  };
}

type Item = { seq: number; id: string; name: string; email: string; company: string | null; website: string | null; message: string | null; createdAt: number; updatedAt: number; asked: number };
const pull = async (q: DemoQueueCore, limit?: number) => (await q.manage("demo_requests", limit ? { limit } : {}).json()) as { items: Item[]; more: boolean };

function setup(start = 1_800_000_000_000) {
  const clock = { t: start };
  let n = 0;
  const { sql, db } = sqlite();
  const q = new DemoQueueCore(sql, () => clock.t, () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  const form = (over: Record<string, unknown> = {}) => JSON.stringify({ name: "Ada Lovelace", email: "Ada@Example.com", company: "Engines Ltd", website: "engines.example", message: "More leads\nplease", company_url: "", t: clock.t - 10_000, ...over });
  return { q, clock, form, db };
}

describe("demo requests on the relay", () => {
  it("keeps a good request with cleaned fields and the Mac pulls and acknowledges it", async () => {
    const { q, form } = setup();
    const r = await q.submit(form({ name: "  Ada\u0007 Lovelace " }), "203.0.113.9");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    const page = await pull(q);
    expect(page.more).toBe(false);
    expect(page.items).toHaveLength(1);
    const it0 = page.items[0]!;
    expect(it0).toMatchObject({ seq: 1, name: "Ada  Lovelace", email: "ada@example.com", company: "Engines Ltd", website: "engines.example", message: "More leads\nplease", asked: 1 });
    expect(it0.id).toMatch(/^[0-9a-f-]{36}$/);
    expect((await q.manage("demo_requests_ack", { upTo: it0.seq }).json())).toEqual({ ok: true });
    expect((await pull(q)).items).toEqual([]);
    expect(q.manage("demo_requests_ack", { upTo: "x" }).status).toBe(400);
  });

  it("answers bots that fill the hidden field like people, and keeps nothing", async () => {
    const { q, form } = setup();
    const r = await q.submit(form({ company_url: "https://spam.example" }), "203.0.113.9");
    expect(r.status).toBe(200);
    expect((await pull(q)).items).toEqual([]);
  });

  it("refuses forms sent too fast, too late, or without the time", async () => {
    const { q, form, clock } = setup();
    const fast = await q.submit(form({ t: clock.t - 1_000 }), "a");
    expect(fast.status).toBe(400);
    expect(((await fast.json()) as { error: string }).error).toMatch(/quick/);
    const late = await q.submit(form({ t: clock.t - DEMO_LIMITS.maxFillMs - 1 }), "a");
    expect(((await late.json()) as { error: string }).error).toMatch(/open a long time/);
    expect((await q.submit(form({ t: undefined }), "a")).status).toBe(400);
    expect((await q.submit("not json", "a")).status).toBe(400);
    expect((await pull(q)).items).toEqual([]);
  });

  it("checks the name, the email and the lengths", async () => {
    const { q, form } = setup();
    const err = async (over: Record<string, unknown>) => ((await (await q.submit(form(over), "a")).json()) as { error?: string }).error;
    expect(await err({ name: "  " })).toBe("Enter your name.");
    expect(await err({ email: "nope" })).toBe("Enter a valid email address.");
    expect(await err({ message: "x".repeat(2001) })).toMatch(/shorten/);
    expect((await pull(q)).items).toEqual([]);
  });

  it("keeps one waiting request per email: asking again updates it and queues it again", async () => {
    const { q, form, clock } = setup();
    await q.submit(form(), "a");
    clock.t += 60_000;
    await q.submit(form({ email: "ada@example.com", message: "Actually, bookings" }), "b");
    const page = await pull(q);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ seq: 2, id: "00000000-0000-4000-8000-000000000003", message: "Actually, bookings", asked: 2, createdAt: 1_800_000_000_000, updatedAt: 1_800_000_060_000 });
  });

  it("limits one address to 5 an hour and everyone to 60 an hour, and the address is never stored", async () => {
    const { q, form, clock, db } = setup();
    for (let i = 0; i < DEMO_LIMITS.perAddressHour; i++) expect((await q.submit(form({ email: `p${i}@example.com` }), "198.51.100.1")).status).toBe(200);
    const sixth = await q.submit(form({ email: "p9@example.com" }), "198.51.100.1");
    expect(sixth.status).toBe(429);
    expect((await q.submit(form({ email: "other@example.com" }), "198.51.100.2")).status).toBe(200);
    const dump = JSON.stringify(db.prepare("select * from demo_hits").all()) + JSON.stringify(db.prepare("select * from demo_requests").all());
    expect(dump).not.toContain("198.51.100");
    for (let i = 0; i < DEMO_LIMITS.perHour; i++) await q.submit(form({ email: `bulk${i}@example.com` }), `10.0.${Math.floor(i / 5)}.${i % 5}`);
    const busy = await q.submit(form({ email: "late@example.com" }), "10.9.9.9");
    expect(busy.status).toBe(429);
    expect(((await busy.json()) as { error: string }).error).toMatch(/a lot of requests/);
    // An hour later the limits are back.
    clock.t += 3_600_001;
    expect((await q.submit(form({ email: "p9@example.com" }), "198.51.100.1")).status).toBe(200);
  });

  it("pulls in pages and drops requests nobody pulled for 90 days", async () => {
    const { q, form, clock } = setup();
    for (let i = 0; i < 3; i++) await q.submit(form({ email: `x${i}@example.com` }), `a${i}`);
    const first = await pull(q, 2);
    expect(first.items.map((i) => i.email)).toEqual(["x0@example.com", "x1@example.com"]);
    expect(first.more).toBe(true);
    clock.t += DEMO_LIMITS.keepMs + 1;
    await q.submit(form({ email: "new@example.com" }), "z");
    expect((await pull(q)).items.map((i) => i.email)).toEqual(["new@example.com"]);
  });

  it("allows the landing page's origins and the extra ones set on the relay", () => {
    expect(allowedOrigins(undefined)).toEqual(DEMO_ORIGINS);
    expect(allowedOrigins("http://localhost:3000, https://preview.example.com/, javascript:alert(1)")).toEqual([...DEMO_ORIGINS, "http://localhost:3000", "https://preview.example.com"]);
    expect(demoCors("https://climbos.app")["access-control-allow-origin"]).toBe("https://climbos.app");
  });
});
