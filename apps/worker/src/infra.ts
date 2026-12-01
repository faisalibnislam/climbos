// The Infrastructure tab's reading for one company (packages/leads/src/infra.ts):
// what the home page fetch already gave (address after redirects, headers,
// the redirect chain), one TLS handshake and one HEAD request to http://, and
// subdomains from the crt.sh, DNS and Wayback readings the intent watch
// stored (no new requests for those). Written to public.company_infra; the
// signals (certificate expiring, no HTTPS, CDN change) go with the rest.

import type { SignalDraft } from "@climbos/leads";
import { checkTls, infraFromHome, infraSignals, probeHttpRedirect, subdomainsFrom, type InfraReading, type TlsInfo } from "@climbos/leads/infra";
import type { Queryable } from "./db";

export type HomeAnswer = { url: string; status: number; headers: Record<string, string>; redirects: { url: string; status: number }[] };

export type InfraDeps = {
  tls?: (host: string) => Promise<TlsInfo | null>;
  httpRedirects?: (host: string) => Promise<boolean | null>;
  /** Waits between the home page and the http:// probe (the site's crawl delay; at least a second). */
  sleep?: (ms: number) => Promise<void>;
  gapMs?: number;
};

/** The live checks for a home page that answered: the certificate, and whether http:// redirects (only when the chain didn't already show it). */
export async function readInfra(home: HomeAnswer, deps: InfraDeps = {}): Promise<Omit<InfraReading, "subdomains">> {
  const host = new URL(home.url).hostname;
  const tls = await (deps.tls ?? ((h: string) => checkTls(h)))(host).catch(() => null);
  const first = home.redirects[0]?.url ?? home.url;
  let httpRedirects: boolean | null;
  if (first.startsWith("http://")) {
    // The chain began at http:// already: it shows the answer.
    httpRedirects = home.url.startsWith("https://");
  } else {
    await (deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(deps.gapMs ?? 1_000);
    httpRedirects = await (deps.httpRedirects ?? ((h: string) => probeHttpRedirect(h)))(host).catch(() => null);
  }
  const { subdomains: _s, ...reading } = infraFromHome(home, { tls, httpRedirects, subdomains: [] });
  return reading;
}

type Check = { detector: string; state: Record<string, unknown> | null };

/** Saves the reading (with subdomains from the stored readings and the certificate) and returns its signals. */
export async function recordInfra(q: Queryable, t: { workspace_id: string; company_id: string; domain: string | null; website: string }, reading: Omit<InfraReading, "subdomains">): Promise<SignalDraft[]> {
  const prev = (await q.query<{ cdn: string | null }>("select cdn from public.company_infra where company_id = $1 and workspace_id = $2", [t.company_id, t.workspace_id])).rows[0] ?? null;
  const checks = (await q.query<Check>("select detector, state from public.company_intent_checks where company_id = $1 and workspace_id = $2 and detector in ('crtsh', 'dns', 'wayback')", [t.company_id, t.workspace_id])).rows;
  const state = (d: string) => checks.find((c) => c.detector === d)?.state ?? {};
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const wayback = Object.values((state("wayback").pages ?? {}) as Record<string, { url?: string }>).map((p) => p?.url ?? "").filter(Boolean);
  const domain = t.domain ?? new URL(reading.url ?? t.website).hostname;
  const subdomains = subdomainsFrom(domain, { crtsh: strings(state("crtsh").names), dns: strings(state("dns").hosts), wayback, certificate: reading.tls?.sans ?? [] });
  const full: InfraReading = { ...reading, subdomains };
  const at = new Date().toISOString();
  const cdnChanged = !!(prev?.cdn && full.cdn && prev.cdn !== full.cdn);
  await q.query(
    `insert into public.company_infra (company_id, workspace_id, checked_at, url, https, http_redirects, hsts, server, cdn, previous_cdn, cdn_changed_at, redirects, tls, subdomains, error)
     values ($1, $2, now(), $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11::jsonb, $12::jsonb, $13::jsonb, $14)
     on conflict (company_id) do update set checked_at = now(), url = excluded.url, https = excluded.https, http_redirects = excluded.http_redirects,
       hsts = excluded.hsts, server = excluded.server,
       -- A reading without a CDN keeps the last one known for the change history only.
       previous_cdn = case when $15 then company_infra.cdn else company_infra.previous_cdn end,
       cdn_changed_at = case when $15 then now() else company_infra.cdn_changed_at end,
       cdn = excluded.cdn, redirects = excluded.redirects, tls = excluded.tls, subdomains = excluded.subdomains, error = excluded.error`,
    [
      t.company_id,
      t.workspace_id,
      full.url && /^https?:\/\//.test(full.url) ? full.url.slice(0, 2000) : null,
      full.https,
      full.http_redirects,
      full.hsts ? JSON.stringify(full.hsts) : null,
      full.server?.slice(0, 120) ?? null,
      full.cdn,
      null,
      null,
      JSON.stringify(full.redirects.map((h) => ({ url: h.url.slice(0, 500), status: h.status })).slice(-10)),
      full.tls ? JSON.stringify(full.tls) : null,
      JSON.stringify(full.subdomains.slice(0, 200)),
      full.error?.slice(0, 300) ?? null,
      cdnChanged,
    ],
  );
  return infraSignals(prev, full, { at });
}
