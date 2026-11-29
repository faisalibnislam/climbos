// deliver_webhooks against a fake database: the batch stays inside the claim's
// lease, and one delivery's problem never stops the rest.
import { describe, expect, it } from "vitest";
import type { Database, Queryable } from "../db";
import { createLog } from "../log";
import { makeDeliverWebhooks, WEBHOOK_BATCH_SIZE, WEBHOOK_LEASE_MS, WEBHOOK_START_DEADLINE_MS, WEBHOOK_TIMEOUT_MS } from "./deliver-webhooks";
import { LOOKUP_TIMEOUT_MS } from "@climbos/webhooks";

const quiet = createLog({ level: "error", write: () => {} });
const ctx = { log: quiet, attempts: 1, maxAttempts: 1 };
const secret = "whsec_" + Buffer.alloc(32, 7).toString("base64");

function fakeDb(count: number, opts: { failRecordFor?: string; badSecretFor?: string } = {}) {
  const recorded: { id: string; ok: boolean; error: string | null }[] = [];
  let claimSize = 0;
  const q: Queryable = {
    async query<R>(text: string, params: unknown[] = []) {
      if (text.includes("claim_webhook_deliveries")) {
        claimSize = params[0] as number;
        const rows = Array.from({ length: Math.min(count, claimSize) }, (_, i) => ({
          id: `d${i}`,
          url: "https://hooks.example.com/in",
          secret: `d${i}` === opts.badSecretFor ? "" : secret,
          payload: { type: "webhook.test" },
          event_type: "webhook.test",
        }));
        return { rows: rows as R[] };
      }
      if (text.includes("record_webhook_attempt")) {
        if (params[0] === opts.failRecordFor) throw new Error("database went away");
        recorded.push({ id: params[0] as string, ok: params[1] as boolean, error: params[3] as string | null });
      }
      return { rows: [] as R[] };
    },
  };
  const db: Database = { asService: (fn) => fn(q), asUser: () => Promise.reject(new Error("not used")) };
  return { db, recorded, claimSize: () => claimSize };
}

describe("deliver_webhooks", () => {
  it("keeps the worst-case batch inside the 2 minute lease", () => {
    expect(WEBHOOK_START_DEADLINE_MS + WEBHOOK_TIMEOUT_MS + LOOKUP_TIMEOUT_MS).toBeLessThan(WEBHOOK_LEASE_MS * 0.8);
    expect(WEBHOOK_BATCH_SIZE).toBeLessThanOrEqual(16);
  });

  it("claims a small batch and starts nothing after the deadline", async () => {
    let t = 0;
    const fake = fakeDb(10);
    const sent: string[] = [];
    await makeDeliverWebhooks({
      db: fake.db,
      concurrency: 1,
      clock: () => t,
      lookup: async () => ["93.184.216.34"],
      transport: async (req) => {
        sent.push(req.address);
        t += 30_000; // each send takes 30 s of the lease
        return { status: 200 };
      },
    })({}, ctx);
    expect(fake.claimSize()).toBe(WEBHOOK_BATCH_SIZE);
    // Started at 0, 30 s and 60 s; the 4th would start at 90 s, past 75 s.
    expect(fake.recorded.map((r) => r.id)).toEqual(["d0", "d1", "d2"]);
  });

  it("a bad secret or a failed record affects only that delivery", async () => {
    const fake = fakeDb(4, { failRecordFor: "d2", badSecretFor: "d1" });
    await makeDeliverWebhooks({
      db: fake.db,
      concurrency: 1,
      lookup: async () => ["93.184.216.34"],
      transport: async () => ({ status: 200 }),
    })({}, ctx);
    expect(fake.recorded.map((r) => `${r.id}:${r.ok}`)).toEqual(["d0:true", "d1:false", "d3:true"]);
  });
});
