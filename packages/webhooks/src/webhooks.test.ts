import { createHmac } from "node:crypto";
import { createServer, type AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  checkWebhookUrl,
  deliverWebhook,
  isPrivateAddress,
  MAX_RESPONSE_BYTES,
  PinnedAddressError,
  pinnedHttpsTransport,
  pinnedLookup,
  signWebhook,
  webhookHeaders,
  webhookMessageId,
} from "./index";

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
  // Every delivery resolves the host first; tests answer without real DNS.
  const lookup = async () => ["93.184.216.34"];

  it("counts 2xx as delivered and does not follow redirects", async () => {
    let init: RequestInit | undefined;
    const ok = await deliverWebhook(delivery, {
      lookup,
      fetch: (async (_u: unknown, i?: RequestInit) => {
        init = i;
        return new Response(null, { status: 204 });
      }) as typeof fetch,
    });
    expect(ok).toMatchObject({ ok: true, statusCode: 204, error: null });
    expect(init?.redirect).toBe("manual");
    const moved = await deliverWebhook(delivery, { lookup, fetch: (async () => new Response(null, { status: 301 })) as typeof fetch });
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
      lookup,
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });
    expect(down).toMatchObject({ ok: false, statusCode: null, error: "Couldn't connect to the endpoint." });
  });
});

describe("address checks for SSRF", () => {
  it("refuses IPv4 hidden inside IPv6, Fly's private network and reserved ranges", () => {
    for (const ip of [
      "::ffff:a00:1", // ::ffff:10.0.0.1 in hex
      "::ffff:7f00:1",
      "0:0:0:0:0:ffff:169.254.169.254",
      "::127.0.0.1", // IPv4-compatible
      "::",
      "2002:0a00:0001::1", // 6to4 of 10.0.0.1
      "64:ff9b::a00:1", // NAT64
      "2001:0:4136:e378::1", // Teredo
      "fdaa:0:1::3", // Fly private network
      "fe80::1%eth0",
      "fec0::1",
      "ff02::1",
      "198.51.100.7",
      "203.0.113.9",
      "127.1", // not a full IPv4 address
      "not-an-ip",
    ]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    expect(isPrivateAddress("::ffff:5db8:d822")).toBe(false); // 93.184.216.34
    expect(isPrivateAddress("2002:5db8:d822::1")).toBe(false);
    expect(isPrivateAddress("2a03:2880:f12f:83:face:b00c::25de")).toBe(false);
  });

  it("refuses internal host names, with or without a trailing dot", () => {
    for (const u of [
      "https://climbos-worker.internal/x",
      "https://climbos-worker.internal./x",
      "https://printer.local/x",
      "https://app.localhost/x",
      "https://router.home.arpa/x",
      "https://[::ffff:a00:1]/x",
      "https://[fdaa::3]/x",
    ]) {
      expect(checkWebhookUrl(u), u).toMatch(/public/);
    }
  });
});

describe("pinned delivery", () => {
  const delivery = { id: "0b1c2d3e-0000-4000-8000-000000000000", url: "https://hooks.example.com/in", secret, payload: { type: "webhook.test" } };

  it("sends to the address it checked, not to a second DNS answer", async () => {
    let lookups = 0;
    let sentTo = "";
    const r = await deliverWebhook(delivery, {
      lookup: async () => {
        lookups++;
        return lookups === 1 ? ["93.184.216.34"] : ["10.0.0.1"];
      },
      transport: async (req) => {
        sentTo = req.address;
        expect(req.url.hostname).toBe("hooks.example.com");
        expect(req.maxBodyBytes).toBe(MAX_RESPONSE_BYTES);
        return { status: 200 };
      },
    });
    expect(r).toMatchObject({ ok: true, statusCode: 200 });
    expect(lookups).toBe(1);
    expect(sentTo).toBe("93.184.216.34");
  });

  it("refuses when any answer is private", async () => {
    let sent = false;
    const r = await deliverWebhook(delivery, {
      lookup: async () => ["93.184.216.34", "fdaa::2"],
      transport: async () => {
        sent = true;
        return { status: 200 };
      },
    });
    expect(r.error).toMatch(/private/);
    expect(sent).toBe(false);
  });

  it("the pinned lookup re-checks the address and only ever answers with it", () => {
    const answers: unknown[] = [];
    const ok = pinnedLookup("93.184.216.34", (ip) => !isPrivateAddress(ip)) as unknown as (h: string, o: unknown, cb: (...a: unknown[]) => void) => void;
    ok("hooks.example.com", { all: true }, (...a) => answers.push(a));
    ok("hooks.example.com", {}, (...a) => answers.push(a));
    expect(answers).toEqual([
      [null, [{ address: "93.184.216.34", family: 4 }]],
      [null, "93.184.216.34", 4],
    ]);
    const bad = pinnedLookup("10.0.0.1", (ip) => !isPrivateAddress(ip)) as unknown as (h: string, o: unknown, cb: (...a: unknown[]) => void) => void;
    let err: unknown;
    bad("hooks.example.com", {}, (e) => (err = e));
    expect(err).toBeInstanceOf(PinnedAddressError);
  });

  it("the HTTPS transport connects to the pinned address (a local socket here)", async () => {
    const connections: string[] = [];
    const server = createServer((socket) => {
      connections.push(socket.remoteAddress ?? "");
      socket.destroy();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as AddressInfo).port;
    try {
      const transport = pinnedHttpsTransport(() => true);
      await expect(
        transport({ url: new URL(`https://hooks.example.com:${port}/in`), address: "127.0.0.1", headers: {}, body: "{}", timeoutMs: 5000, maxBodyBytes: 1024 }),
      ).rejects.toBeTruthy();
      // hooks.example.com never resolves to 127.0.0.1: the connection came from the pin.
      expect(connections.length).toBe(1);
      const refused = pinnedHttpsTransport((ip) => !isPrivateAddress(ip));
      await expect(
        refused({ url: new URL(`https://hooks.example.com:${port}/in`), address: "127.0.0.1", headers: {}, body: "{}", timeoutMs: 5000, maxBodyBytes: 1024 }),
      ).rejects.toBeInstanceOf(PinnedAddressError);
      expect(connections.length).toBe(1);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("reads at most 64 KB of the answer", async () => {
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled++;
        if (pulled > 1000) c.close();
        else c.enqueue(new Uint8Array(16 * 1024));
      },
    });
    const r = await deliverWebhook(delivery, {
      lookup: async () => ["93.184.216.34"],
      fetch: (async () => new Response(stream, { status: 200 })) as typeof fetch,
    });
    expect(r.ok).toBe(true);
    expect(pulled).toBeLessThan(10);
  });

  it("a broken secret fails that delivery only, without throwing", async () => {
    let sent = false;
    const r = await deliverWebhook(
      { ...delivery, secret: null as unknown as string },
      {
        lookup: async () => ["93.184.216.34"],
        transport: async () => {
          sent = true;
          return { status: 200 };
        },
      },
    );
    expect(r).toMatchObject({ ok: false, statusCode: null });
    expect(r.error).toMatch(/signing secret/);
    expect(sent).toBe(false);
  });
});
