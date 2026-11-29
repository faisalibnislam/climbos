import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkWebhookUrl, deliverWebhook, isPrivateAddress, signWebhook, webhookHeaders, webhookMessageId } from "./index";

const secret = "whsec_" + Buffer.alloc(32, 7).toString("base64");

describe("signing", () => {
  it("matches the Standard Webhooks scheme", () => {
    const body = '{"type":"webhook.test"}';
    const expected = createHmac("sha256", Buffer.alloc(32, 7)).update(`msg_1.1700000000.${body}`).digest("base64");
    expect(signWebhook(secret, "msg_1", 1700000000, body)).toBe(`v1,${expected}`);
    const h = webhookHeaders(secret, "msg_1", body, new Date(1700000000_000));
    expect(h["webhook-timestamp"]).toBe("1700000000");
    expect(h["webhook-signature"]).toBe(`v1,${expected}`);
    expect(h["svix-signature"]).toBe(h["webhook-signature"]);
    expect(webhookMessageId("0b1c2d3e-0000-4000-8000-000000000000")).toBe("msg_0b1c2d3e000040008000000000000000");
  });
});

describe("addresses", () => {
  it("refuses private, local and non-https addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "::1", "fd00::1", "::ffff:10.0.0.1", "0.0.0.0"]) {
      expect(isPrivateAddress(ip)).toBe(true);
    }
    expect(isPrivateAddress("93.184.216.34")).toBe(false);
    expect(isPrivateAddress("2606:4700::1111")).toBe(false);
    expect(checkWebhookUrl("http://example.com")).toMatch(/https/);
    expect(checkWebhookUrl("https://localhost/x")).toMatch(/public/);
    expect(checkWebhookUrl("https://169.254.169.254/latest")).toMatch(/public/);
    expect(checkWebhookUrl("https://user:pw@example.com")).toMatch(/password/);
    expect(checkWebhookUrl("https://example.com:22")).toMatch(/port/);
    expect(checkWebhookUrl("https://hooks.example.com/climbos")).toBeNull();
  });
});

describe("deliverWebhook", () => {
  const delivery = { id: "0b1c2d3e-0000-4000-8000-000000000000", url: "https://hooks.example.com/in", secret, payload: { type: "webhook.test" } };

  it("counts 2xx as delivered and does not follow redirects", async () => {
    let init: RequestInit | undefined;
    const ok = await deliverWebhook(delivery, {
      fetch: (async (_u: unknown, i?: RequestInit) => {
        init = i;
        return new Response(null, { status: 204 });
      }) as typeof fetch,
    });
    expect(ok).toMatchObject({ ok: true, statusCode: 204, error: null });
    expect(init?.redirect).toBe("manual");
    const moved = await deliverWebhook(delivery, { fetch: (async () => new Response(null, { status: 301 })) as typeof fetch });
    expect(moved).toMatchObject({ ok: false, statusCode: 301 });
  });

  it("refuses hosts that resolve to private addresses and reports network errors", async () => {
    let called = false;
    const fetchSpy = (async () => {
      called = true;
      return new Response("");
    }) as typeof fetch;
    const r = await deliverWebhook(delivery, { fetch: fetchSpy, lookup: async () => ["192.168.0.10"] });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/private/);
    expect(called).toBe(false);
    const down = await deliverWebhook(delivery, {
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });
    expect(down).toMatchObject({ ok: false, statusCode: null, error: "Couldn't connect to the endpoint." });
  });
});
