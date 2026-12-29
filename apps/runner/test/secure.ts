// A website over https on this Mac, with a certificate made for the test. What climbOS shows a site's owner's firewall only ever goes over https.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import type { Browser } from "playwright";
import type { Answer } from "./site.ts";

/** Names of this Mac that the certificate is for besides its own: a shop, its twin with "www.", a part of it, and another company. Every browser takes the first three for one site, and the last for another. */
export const NAMES = ["shop.localhost", "www.shop.localhost", "pay.shop.localhost", "other.localhost"] as const;
let made: { key: Buffer; cert: Buffer } | null = null;
/** One certificate for every site of a test file. The runner's own reads trust it; the browser is told to by `trusting`. */
function certificate() {
  if (made) return made;
  const at = mkdtempSync(join(tmpdir(), "climbos-cert-")), key = join(at, "key.pem"), cert = join(at, "cert.pem");
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2", "-subj", "/CN=localhost", "-addext", `subjectAltName=${["localhost", ...NAMES].map((n) => `DNS:${n}`).join(",")},IP:127.0.0.1`, "-keyout", key, "-out", cert], { stdio: "ignore" });
    made = { key: readFileSync(key), cert: readFileSync(cert) };
  } finally { rmSync(at, { recursive: true, force: true }); }
  // In Node since 24.5, and not in its types yet.
  const own = tls as unknown as { getCACertificates(of: string): string[]; setDefaultCACertificates(list: string[]): void };
  own.setDefaultCACertificates([...own.getCACertificates("default"), made.cert.toString()]);
  return made;
}
/** The certificate in a file, for a process of its own to trust (NODE_EXTRA_CA_CERTS). Whoever gives the folder takes it away again. */
export function certificateIn(folder: string): string { const at = join(folder, "cert.pem"); writeFileSync(at, certificate().cert); return at; }
export type Asked = { method: string; path: string; headers: Record<string, string>; body: string };
export async function secure(handler: (r: Asked) => Answer, name = "localhost") {
  const seen: Asked[] = [];
  const s = https.createServer(certificate(), (req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (d: Buffer) => parts.push(d)).on("end", () => {
      const r = { method: req.method!, path: req.url!, headers: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)])), body: Buffer.concat(parts).toString("utf8") };
      seen.push(r);
      const a = handler(r);
      setTimeout(() => res.writeHead(a.status ?? 200, { "content-type": a.type ?? "text/html; charset=utf-8", ...a.headers }).end(a.body), a.wait ?? 0);
    });
  });
  await new Promise<void>((done) => s.listen(0, done));
  const host = `${name}:${(s.address() as AddressInfo).port}`;
  return { host, base: `https://${host}`, seen, to: (path: string) => seen.filter((r) => r.path.split("?")[0] === path), close: () => { s.closeAllConnections(); s.close(); } };
}
/** The browser as the runner starts it, except that it takes the test's certificate. */
export const trusting = (engine: Browser): Browser => new Proxy(engine, { get(of, name) { const v = Reflect.get(of, name) as unknown; return name === "newContext" ? (o: object) => of.newContext({ ...o, ignoreHTTPSErrors: true }) : typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(of) : v; } });
