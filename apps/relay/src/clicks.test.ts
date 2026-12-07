// The relay's click tracking (clicks.ts) on node:sqlite in place of a Durable
// Object's storage: only tokens signed with a registered click key redirect,
// forged or changed ones get an error page (never an open redirect), GET
// queues and HEAD doesn't, scanners are marked, pulls and acks, key rotation.
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { SqlLike } from "./site";
import { CLICK_LIMITS, ClickQueueCore, clickMac, readClickToken } from "./clicks";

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

const KEY = "a".repeat(64);
const OTHER = "b".repeat(64);
/** As the Macs' content.rs tracking_token writes it, with the click key as the secret. */
function token(key: string, url: string, message = "<climbos.item-1.0@acme.test>"): string {
  const body = Buffer.from(JSON.stringify([message, "c", url])).toString("base64url");
  return `${body}.${createHmac("sha256", `${key}:outreach-tracking`).update(body).digest("base64url").slice(0, 22)}`;
}
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15 Safari/605.1.15";
const pull = async (q: ClickQueueCore) => (await q.manage("clicks", {}).json()) as { items: { id: number; token: string; at: number; bot: boolean }[]; more: boolean };

describe("click tracking", () => {
  it("signs exactly as the Macs do (fixture token from outreach-send.json)", async () => {
    const body = "WyI8Y2xpbWJvcy5pdGVtLTEuMEBhY21lLnRlc3Q-IiwiYyIsImh0dHBzOi8vYWNtZS50ZXN0L3BhZ2U_YT0xJmI9dHdvIl0";
    expect(await clickMac(KEY, body)).toBe(createHmac("sha256", `${KEY}:outreach-tracking`).update(body).digest("base64url").slice(0, 22));
  });

  it("redirects a signed link and queues the click once per GET", async () => {
    let t = 1_000;
    const q = new ClickQueueCore(sqlite(), () => t);
    expect(q.manage("click_key", { key: KEY }).status).toBe(200);
    const tok = token(KEY, "https://acme.test/page?a=1&b=two");
    const r = await q.request("GET", tok, UA);
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("https://acme.test/page?a=1&b=two");
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
    t = 2_000;
    await q.request("GET", tok, UA);
    const p = await pull(q);
    expect(p.items.map((i) => [i.token, i.at, i.bot])).toEqual([
      [tok, 1_000, false],
      [tok, 2_000, false],
    ]);
    expect(q.manage("clicks_ack", { upTo: p.items[1]!.id }).status).toBe(200);
    expect((await pull(q)).items).toEqual([]);
  });

  it("never redirects a forged, changed or unsigned link", async () => {
    const q = new ClickQueueCore(sqlite());
    const tok = token(KEY, "https://acme.test/");
    // No key registered yet: nothing is trusted.
    expect((await q.request("GET", tok, UA)).status).toBe(400);
    q.manage("click_key", { key: KEY });
    expect((await q.request("GET", token(OTHER, "https://evil.test/"), UA)).status).toBe(400);
    const [body, mac] = tok.split(".") as [string, string];
    const changed = Buffer.from(JSON.stringify(["<climbos.item-1.0@acme.test>", "c", "https://evil.test/"])).toString("base64url");
    expect((await q.request("GET", `${changed}.${mac}`, UA)).status).toBe(400);
    expect((await q.request("GET", `${body}.${"x".repeat(22)}`, UA)).status).toBe(400);
    expect((await q.request("GET", "not-a-token", UA)).status).toBe(400);
    // A signed javascript: link (can't come from the Macs, which only rewrite http(s)) is still refused.
    expect((await q.request("GET", token(KEY, "javascript:alert(1)"), UA)).status).toBe(400);
    expect((await pull(q)).items).toEqual([]);
  });

  it("HEAD redirects without queueing; scanners are queued as bots", async () => {
    const q = new ClickQueueCore(sqlite());
    q.manage("click_key", { key: KEY });
    const tok = token(KEY, "https://acme.test/");
    expect((await q.request("HEAD", tok, UA)).status).toBe(302);
    expect((await pull(q)).items).toEqual([]);
    await q.request("GET", tok, "Mozilla/5.0 (compatible; Proofpoint URL Defense)");
    await q.request("GET", tok, null);
    expect((await pull(q)).items.map((i) => i.bot)).toEqual([true, true]);
    expect((await q.request("POST", tok, UA)).status).toBe(405);
  });

  it("keeps the newest three keys so older emails' links still work after a key change", async () => {
    let t = 1;
    const q = new ClickQueueCore(sqlite(), () => t);
    const keys = ["1", "2", "3", "4"].map((d) => d.repeat(64));
    for (const k of keys) {
      t++;
      q.manage("click_key", { key: k });
    }
    expect((await q.request("GET", token(keys[0]!, "https://a.test/"), UA)).status).toBe(400);
    for (const k of keys.slice(1)) expect((await q.request("GET", token(k, "https://a.test/"), UA)).status).toBe(302);
    expect(q.manage("click_key", { key: "short" }).status).toBe(400);
    expect(CLICK_LIMITS.keys).toBe(3);
  });

  it("reads the destination only from a good signature", async () => {
    expect(await readClickToken([KEY], token(KEY, "https://acme.test/x?y=1"))).toBe("https://acme.test/x?y=1");
    expect(await readClickToken([], token(KEY, "https://acme.test/x"))).toBeNull();
  });
});
