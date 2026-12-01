// The Infrastructure tab's readings (infra.ts): TLS certificates recorded from
// real hosts on 2026-12-01, HSTS, the CDN from headers, subdomains from the
// stored crt.sh, DNS and Wayback readings, the http:// probe, and the signals.
import { describe, expect, it } from "vitest";
import certs from "./fixtures/tech/tls-certificates-2026-12-01.json" with { type: "json" };
import { cdnOf, checkTls, infraFromHome, infraSignals, parseHsts, parsePeerCertificate, parseSans, probeHttpRedirect, subdomainsFrom } from "./infra";
import { dnsHosts } from "./dns-tools";

const rec = certs.hosts;

describe("TLS certificates", () => {
  it("reads issuer, subject, names and dates from a real certificate", () => {
    const p = rec["plausible.io"];
    expect(parsePeerCertificate(p.cert, p.authorized, p.authorizationError, p.protocol)).toEqual({
      issuer: "Let's Encrypt",
      subject: "plausible.io",
      valid_from: "2026-11-18T12:41:41.000Z",
      valid_to: "2027-02-16T12:41:40.000Z",
      sans: ["plausible.io"],
      authorized: true,
      error: null,
      protocol: "TLSv1.3",
    });
  });

  it("keeps a certificate that doesn't verify for the host, with why", () => {
    const w = rec["wrong.host.badssl.com"];
    const t = parsePeerCertificate(w.cert, w.authorized, w.authorizationError, w.protocol)!;
    expect(t).toMatchObject({ authorized: false, error: "ERR_TLS_CERT_ALTNAME_INVALID", sans: ["*.badssl.com", "badssl.com"] });
    expect(parsePeerCertificate({}, false, null, null)).toBeNull();
    expect(parseSans("DNS:a.example, IP Address:1.2.3.4, DNS:A.example")).toEqual(["a.example"]);
  });

  it("checks the TLS handshake through an injected connection, and refuses private hosts", async () => {
    const p = rec["plausible.io"];
    const tls = await checkTls("Plausible.io.", { connect: async (o) => (o.servername === "plausible.io" ? { cert: p.cert, authorized: true, error: null, protocol: "TLSv1.3" } : { cert: null, authorized: false, error: null, protocol: null }) });
    expect(tls?.issuer).toBe("Let's Encrypt");
    expect(await checkTls("nothing.test", { connect: async () => Promise.reject(new Error("ECONNREFUSED")) })).toBeNull();
    await expect(checkTls("localhost", { connect: async () => ({ cert: null, authorized: false, error: null, protocol: null }) })).rejects.toThrow(/Internal hostname/);
  });
});

describe("headers and redirects", () => {
  it("HSTS, the CDN and the server", () => {
    expect(parseHsts("max-age=63072000; includeSubDomains; preload")).toEqual({ max_age: 63072000, include_subdomains: true, preload: true });
    expect(parseHsts("includeSubDomains")).toBeNull();
    expect(cdnOf({ "cf-ray": "8f1-LHR", server: "cloudflare" })).toBe("Cloudflare");
    expect(cdnOf({ "X-Amz-Cf-Id": "abc", via: "1.1 x.cloudfront.net (CloudFront)" })).toBe("Amazon CloudFront");
    expect(cdnOf({ "x-served-by": "cache-lhr7351-LHR" })).toBe("Fastly");
    expect(cdnOf({ server: "nginx/1.18.0" })).toBeNull();
  });

  it("the reading from the home page's answer: redirect chain, HTTPS only when the certificate verifies", () => {
    const p = rec["plausible.io"];
    const tls = parsePeerCertificate(p.cert, true, null, "TLSv1.3");
    const r = infraFromHome(
      { url: "https://plausible.io/", status: 200, headers: { server: "nginx", "strict-transport-security": "max-age=31536000", "cf-ray": "x" }, redirects: [{ url: "http://plausible.io/", status: 301 }] },
      { tls, httpRedirects: true, subdomains: [] },
    );
    expect(r).toMatchObject({ https: true, http_redirects: true, server: "nginx", cdn: "Cloudflare", hsts: { max_age: 31536000, include_subdomains: false, preload: false } });
    expect(r.redirects).toEqual([{ url: "http://plausible.io/", status: 301 }, { url: "https://plausible.io/", status: 200 }]);
    const bad = infraFromHome({ url: "https://x.test/", status: 200, headers: {} }, { tls: { ...tls!, authorized: false, error: "CERT_HAS_EXPIRED" }, httpRedirects: null, subdomains: [] });
    expect(bad.https).toBe(false);
  });

  it("the http:// probe: one HEAD request, no redirects followed", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const f = (async (url: string, init?: RequestInit) => {
      calls.push([url, init]);
      return new Response(null, { status: 301, headers: { location: "https://acme.example/" } });
    }) as unknown as typeof fetch;
    expect(await probeHttpRedirect("acme.example", { fetch: f })).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]![1]).toMatchObject({ method: "HEAD", redirect: "manual" });
    const plain = (async () => new Response("ok", { status: 200 })) as unknown as typeof fetch;
    expect(await probeHttpRedirect("acme.example", { fetch: plain })).toBe(false);
  });
});

describe("subdomains", () => {
  it("from crt.sh, DNS and Wayback, without wildcards, other domains or the bare domain", () => {
    const dns = dnsHosts("acme.com", { mx: ["mail.acme.com", "aspmx.l.google.com"], txt: ["v=spf1 include:_spf.acme.com include:_spf.google.com ~all", "google-site-verification=x"] });
    expect(dns).toEqual(["mail.acme.com", "_spf.acme.com"]);
    expect(subdomainsFrom("www.acme.com", { crtsh: ["shop.acme.com", "*.acme.com", "acme.com", "evil.com"], dns, wayback: ["https://careers.acme.com/jobs", "https://shop.acme.com/"] })).toEqual([
      { name: "careers.acme.com", sources: ["wayback"] },
      { name: "mail.acme.com", sources: ["dns"] },
      { name: "shop.acme.com", sources: ["crtsh", "wayback"] },
    ]);
  });
});

describe("signals", () => {
  const p = rec["plausible.io"];
  const tls = parsePeerCertificate(p.cert, true, null, "TLSv1.3")!;
  const reading = (over: Partial<ReturnType<typeof infraFromHome>> = {}) => ({ ...infraFromHome({ url: "https://plausible.io/", status: 200, headers: { "cf-ray": "x" } }, { tls, httpRedirects: true, subdomains: [] }), ...over });

  it("a certificate expiring within 21 days, or expired", () => {
    expect(infraSignals(null, reading(), { at: "2026-12-01T00:00:00Z" })).toEqual([]);
    const soon = infraSignals(null, reading(), { at: "2027-02-01T00:00:00Z" });
    expect(soon.map((s) => [s.kind, s.detail.change, s.dedupeKey])).toEqual([["tool_change", "certificate_expiring", "infra:cert:expiring:2027-02-16"]]);
    expect(infraSignals(null, reading(), { at: "2027-03-01T00:00:00Z" })[0]!.detail.change).toBe("certificate_expired");
  });

  it("no HTTPS, and a CDN change keyed like a tool replacement", () => {
    const http = reading({ url: "http://acme.example/", tls: null, https: false });
    expect(infraSignals(null, http, { at: "2026-12-01T00:00:00Z" }).map((s) => s.detail.change)).toEqual(["no_https"]);
    expect(infraSignals(null, reading(), { at: "2026-12-01T00:00:00Z" })).toEqual([]);
    const moved = infraSignals({ cdn: "Fastly" }, reading(), { at: "2026-12-01T00:00:00Z" });
    expect(moved.map((s) => s.dedupeKey)).toEqual(["tool:replace:fastly:cloudflare"]);
  });
});
