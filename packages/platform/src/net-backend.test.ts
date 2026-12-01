// The window's DNS and pinned fetch (dns.ts, pinned-fetch.ts) over a fake shell backend:
// every hop resolved and checked before connecting, the checked address is the one connected to.
import { afterEach, describe, expect, it } from "vitest";
import { setNetBackend, type NetBackend, type PinnedRequest } from "./backend";
import * as dns from "./dns";
import { BlockedAddressError, pinnedFetch, pinnedHttpsTransport } from "./pinned-fetch";

const PRIVATE = /^(10\.|127\.|192\.168\.|169\.254\.|::1$)/;
const publicOnly = (ip: string) => !PRIVATE.test(ip);

function fake(hosts: Record<string, string[]>, answer: (r: PinnedRequest) => { status: number; headers?: [string, string][]; body?: string }) {
  const sent: PinnedRequest[] = [];
  const backend: NetBackend = {
    lookup: async (host) => (hosts[host] ?? []).map((address) => ({ address, family: address.includes(":") ? 6 : 4 })),
    resolve: async (name, type) => {
      if (name === "nx.example") throw Object.assign(new Error(`query${type} ENOTFOUND ${name}`), { code: "ENOTFOUND" });
      return type === "MX" ? [{ exchange: `mx.${name}`, priority: 10 }] : [["v=spf1 -all"]];
    },
    fetchPinned: async (r) => {
      sent.push(r);
      const a = answer(r);
      return { status: a.status, statusText: "", headers: a.headers ?? [], body: new TextEncoder().encode(a.body ?? ""), url: r.url };
    },
  };
  setNetBackend(backend);
  return sent;
}

afterEach(() => setNetBackend(null));

describe("dns in the window", () => {
  it("answers through the backend with Node's shapes and codes", async () => {
    fake({ "a.example": ["93.184.216.34", "2606:2800::1"] }, () => ({ status: 200 }));
    expect(await dns.lookup("a.example")).toEqual({ address: "93.184.216.34", family: 4 });
    expect(await dns.lookup("a.example", { all: true })).toHaveLength(2);
    expect(await dns.lookup("1.2.3.4")).toEqual({ address: "1.2.3.4", family: 4 });
    await expect(dns.lookup("missing.example")).rejects.toMatchObject({ code: "ENOTFOUND" });
    expect(await dns.resolveMx("b.example")).toEqual([{ exchange: "mx.b.example", priority: 10 }]);
    expect(await new dns.Resolver({ timeout: 3000, tries: 2 }).resolveTxt("b.example")).toEqual([["v=spf1 -all"]]);
    await expect(dns.promises.resolveMx("nx.example")).rejects.toMatchObject({ code: "ENOTFOUND" });
  });

  it("says plainly when no backend is set", async () => {
    await expect(dns.resolveMx("b.example")).rejects.toMatchObject({ code: "ENOTSUP" });
  });
});

describe("pinned fetch in the window", () => {
  it("connects to the checked address and keeps the name in the URL", async () => {
    const sent = fake({ "site.example": ["93.184.216.34"] }, () => ({ status: 200, headers: [["content-type", "text/html"]], body: "<p>hi</p>" }));
    const res = await pinnedFetch(publicOnly)("https://site.example/a?b=1", { headers: { "user-agent": "ClimbosBot/1.0" } });
    expect(await res.text()).toBe("<p>hi</p>");
    expect(res.headers.get("content-type")).toBe("text/html");
    expect(sent[0]).toMatchObject({ url: "https://site.example/a?b=1", address: "93.184.216.34", method: "GET", refusePrivate: true });
    expect(sent[0]!.headers).toContainEqual(["user-agent", "ClimbosBot/1.0"]);
  });

  it("refuses a name with any private address, before connecting", async () => {
    const sent = fake({ "rebind.example": ["93.184.216.34", "127.0.0.1"], "inside.example": ["10.0.0.5"] }, () => ({ status: 200 }));
    await expect(pinnedFetch(publicOnly)("http://rebind.example/")).rejects.toBeInstanceOf(BlockedAddressError);
    await expect(pinnedFetch(publicOnly)("http://inside.example/")).rejects.toBeInstanceOf(BlockedAddressError);
    await expect(pinnedFetch(publicOnly)("http://169.254.169.254/latest")).rejects.toBeInstanceOf(BlockedAddressError);
    await expect(pinnedFetch(publicOnly)("http://nowhere.example/")).rejects.toBeInstanceOf(BlockedAddressError);
    expect(sent).toHaveLength(0);
  });

  it("checks every redirect hop again, and leaves manual redirects to the caller", async () => {
    const sent = fake({ "a.example": ["93.184.216.34"], "b.example": ["93.184.216.35"], "evil.example": ["192.168.1.1"] }, (r) =>
      r.url.startsWith("https://a.example") ? { status: 302, headers: [["location", "https://b.example/next"]] } : r.url.startsWith("https://b.example") ? { status: 301, headers: [["location", "http://evil.example/"]] } : { status: 200 },
    );
    await expect(pinnedFetch(publicOnly)("https://a.example/")).rejects.toBeInstanceOf(BlockedAddressError);
    expect(sent.map((s) => s.address)).toEqual(["93.184.216.34", "93.184.216.35"]);
    const manual = await pinnedFetch(publicOnly)("https://a.example/", { redirect: "manual" });
    expect(manual.status).toBe(302);
    expect(manual.headers.get("location")).toBe("https://b.example/next");
  });

  it("turns a redirected POST into a GET as fetch does", async () => {
    const sent = fake({ "a.example": ["93.184.216.34"] }, (r) => (r.url.endsWith("/form") ? { status: 303, headers: [["location", "/done"]] } : { status: 200, body: "ok" }));
    const res = await pinnedFetch(publicOnly)("https://a.example/form", { method: "POST", body: "x=1", headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(await res.text()).toBe("ok");
    expect(sent[1]).toMatchObject({ method: "GET", body: null, url: "https://a.example/done" });
    expect(res.redirected).toBe(true);
  });

  it("stops at once when aborted", async () => {
    setNetBackend({
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      resolve: async () => [],
      fetchPinned: () => new Promise(() => {}),
    });
    const abort = new AbortController();
    const t0 = Date.now();
    const p = pinnedFetch(publicOnly)("https://slow.example/", { signal: abort.signal });
    setTimeout(() => abort.abort(), 20);
    await expect(p).rejects.toThrow(/abort/i);
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it("sends webhook POSTs to the checked address only", async () => {
    const sent = fake({}, () => ({ status: 204 }));
    const send = pinnedHttpsTransport(publicOnly);
    expect(await send({ url: new URL("https://hooks.example/x"), address: "93.184.216.34", headers: { "content-type": "application/json" }, body: "{}", timeoutMs: 5000, maxBodyBytes: 1024 })).toEqual({ status: 204 });
    expect(sent[0]).toMatchObject({ address: "93.184.216.34", method: "POST", maxBytes: 1024, refusePrivate: true });
    await expect(send({ url: new URL("https://hooks.example/x"), address: "127.0.0.1", headers: {}, body: "{}", timeoutMs: 5000, maxBodyBytes: 1024 })).rejects.toThrow(/isn't allowed/);
  });
});
