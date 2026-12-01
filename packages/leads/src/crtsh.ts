// New subdomains from Certificate Transparency logs, through crt.sh's free
// JSON endpoint (https://crt.sh, run by Sectigo; no key). Every public TLS
// certificate is logged, so a certificate for shop.acme.com or
// careers.acme.com shows a new shop or careers site, often before it's
// linked anywhere.
//
// crt.sh is often slow and sometimes answers 502 or 503: requests have a long
// timeout, a couple of retries with growing waits, answers are cached for a
// day (failures for an hour, so a struggling server isn't asked again at
// once), and the caller paces requests (at least a few seconds apart). Only
// unexpired certificates are listed (smaller answers); the names seen are kept
// so a later certificate for a known name isn't news.

import { safeFetch, type FetchLike } from "./http";
import type { SignalDraft } from "./hiring";
import { bareDomain, cachedLookup, DAY_MS, HOUR_MS, type SourceCache } from "./source-cache";

export const CRTSH_URL = "https://crt.sh/";
export const CRTSH_GAP_MS = 3_000;
/** On the first look, a name first certified this recently is new. */
export const CRTSH_FIRST_DAYS = 30;
/** Most subdomain names kept between looks. */
export const CRTSH_KEEP = 300;

export type CertName = { name: string; first: string };

export class CrtShError extends Error {
  override name = "CrtShError";
}

/** The query: every unexpired certificate for the domain and its subdomains, de-duplicated. */
export function crtShUrl(domain: string): string {
  return `${CRTSH_URL}?q=${encodeURIComponent(`%.${domain}`)}&output=json&exclude=expired&deduplicate=Y`;
}

const DATE = (s: unknown) => (typeof s === "string" && Number.isFinite(Date.parse(s.endsWith("Z") ? s : `${s}Z`)) ? new Date(Date.parse(s.endsWith("Z") ? s : `${s}Z`)).toISOString() : null);

/** Subdomain names in crt.sh's JSON, each with the earliest certificate date seen (wildcards and the bare domain left out). */
export function parseCrtSh(body: string, domain: string): CertName[] {
  let rows: unknown;
  try {
    rows = JSON.parse(body.trim() || "[]");
  } catch {
    throw new CrtShError("crt.sh sent an answer that isn't JSON (it may be overloaded).");
  }
  if (!Array.isArray(rows)) return [];
  const d = domain.toLowerCase();
  const first = new Map<string, string>();
  for (const r of rows as Record<string, unknown>[]) {
    const at = DATE(r.not_before) ?? DATE(r.entry_timestamp);
    if (!at) continue;
    const names = [String(r.name_value ?? ""), String(r.common_name ?? "")].join("\n").split(/\s+/);
    for (const raw of names) {
      const n = raw.trim().toLowerCase().replace(/\.$/, "");
      if (!n || n.startsWith("*.") || n === d || !n.endsWith(`.${d}`) || !/^[a-z0-9.-]+$/.test(n)) continue;
      const prev = first.get(n);
      if (!prev || at < prev) first.set(n, at);
    }
  }
  return [...first].map(([name, f]) => ({ name, first: f })).sort((a, b) => a.name.localeCompare(b.name));
}

export type CrtShDeps = {
  fetch?: FetchLike;
  cache?: SourceCache | null;
  pace?: () => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  /** Retries after a 429/5xx or a timeout (default 2: waits of 2 s and 6 s). */
  retries?: number;
};

/** The subdomains certified for a domain (cached a day; a failure is remembered for an hour and re-thrown). */
export async function readCrtSh(domainOrUrl: string, deps: CrtShDeps = {}): Promise<CertName[]> {
  const domain = bareDomain(domainOrUrl);
  if (!domain) throw new CrtShError("No domain to look up.");
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const retries = deps.retries ?? 2;
  const { value } = await cachedLookup<{ names: CertName[] } | { error: string }>(
    deps.cache,
    `crtsh:v1:${domain}`,
    DAY_MS,
    async () => {
      let last = "crt.sh didn't answer.";
      for (let attempt = 0; attempt <= retries; attempt++) {
        if (attempt > 0) await sleep(attempt === 1 ? 2_000 : 6_000);
        await deps.pace?.();
        try {
          const res = await safeFetch(crtShUrl(domain), { fetch: deps.fetch, timeoutMs: deps.timeoutMs ?? 30_000, maxBytes: 8_000_000, accept: "application/json", trustedEndpoint: !deps.fetch });
          if (res.status === 429 || res.status >= 500) {
            last = `crt.sh is busy (${res.status}).`;
            continue;
          }
          if (res.status >= 400) return { error: `crt.sh refused the request (${res.status}).` };
          return { names: parseCrtSh(res.body, domain) };
        } catch (e) {
          last = e instanceof Error && /abort/i.test(e.name + e.message) ? "crt.sh took too long to answer." : e instanceof Error ? e.message.slice(0, 200) : "crt.sh failed.";
        }
      }
      return { error: last };
    },
    (v) => ("error" in v ? HOUR_MS : DAY_MS),
  );
  if ("error" in value) throw new CrtShError(value.error);
  return value.names;
}

type Meaning = { kind: SignalDraft["kind"]; strength: number; what: string };

/** First labels that mean something new: a shop, an app, careers, docs, an API. Others are kept but not signalled. */
const MEANING: [RegExp, Meaning][] = [
  [/^(shop|store|checkout|pay|payments|buy|order|orders)$/, { kind: "expansion", strength: 0.6, what: "an online shop" }],
  [/^(careers?|jobs|hiring|talent|recruiting|join)$/, { kind: "hiring", strength: 0.6, what: "a careers site" }],
  [/^(app|apps|dashboard|portal|my|account|platform|console|beta)$/, { kind: "news", strength: 0.55, what: "a web app or customer portal" }],
  [/^(api|developers?|dev-portal|docs|sdk)$/, { kind: "news", strength: 0.55, what: "an API or developer docs" }],
  [/^(status|help|support|community|academy|learn|university|partners?|affiliates?|events?|investors?|ir)$/, { kind: "website_change", strength: 0.45, what: "a new public site" }],
];

/** What a subdomain means, by its first label ("shop.acme.com" -> an online shop); null for internal-looking ones. */
export function subdomainMeaning(name: string, domain: string): Meaning | null {
  const label = name.slice(0, name.length - domain.length - 1).split(".").pop() ?? "";
  if (name.slice(0, name.length - domain.length - 1).includes(".")) return null; // deeper names are usually internal
  for (const [re, m] of MEANING) if (re.test(label)) return m;
  return null;
}

export type CrtShState = { names: string[]; at: string };

/**
 * Signals for subdomains not seen before (on the first look, those first
 * certified in the last CRTSH_FIRST_DAYS days), only the ones that mean
 * something (a shop, careers, an app, docs). At most 3.
 */
export function crtShSignals(names: readonly CertName[], prev: CrtShState | null, opts: { domain: string; now?: number }): SignalDraft[] {
  const now = opts.now ?? Date.now();
  const known = new Set(prev?.names ?? []);
  const out: SignalDraft[] = [];
  for (const n of names) {
    if (known.has(n.name)) continue;
    if (!prev && now - Date.parse(n.first) > CRTSH_FIRST_DAYS * DAY_MS) continue;
    const m = subdomainMeaning(n.name, opts.domain);
    if (!m) continue;
    out.push({
      kind: m.kind,
      title: `New subdomain ${n.name}: likely ${m.what} (first certificate ${n.first.slice(0, 10)}, crt.sh)`,
      reason: `New subdomain: ${n.name}`,
      detail: { subdomain: n.name, first_certificate: n.first, meaning: m.what, domain: opts.domain },
      strength: m.strength,
      eventAt: n.first,
      source: "crtsh",
      sourceUrl: `${CRTSH_URL}?q=${encodeURIComponent(n.name)}`,
      dedupeKey: `crtsh:${n.name}`,
    });
  }
  return out.sort((a, b) => (b.strength ?? 0) - (a.strength ?? 0) || String(b.eventAt).localeCompare(String(a.eventAt))).slice(0, 3);
}

/** The names to keep: every name seen so far (old ones first), capped at CRTSH_KEEP. */
export function crtShState(names: readonly CertName[], prev: CrtShState | null, at: string): CrtShState {
  let all = [...new Set([...(prev?.names ?? []), ...names.map((n) => n.name)])].slice(-CRTSH_KEEP);
  // The check row holds at most 16 KB: drop the oldest names until it fits with room to spare.
  while (all.length && JSON.stringify(all).length > 12_000) all = all.slice(Math.ceil(all.length / 10));
  return { names: all, at };
}

export function describeCrtSh(names: readonly CertName[], fresh: number): string {
  if (!names.length) return "No subdomains in certificate logs.";
  const shown = names.slice(0, 6).map((n) => n.name.split(".")[0]).join(", ");
  return `${names.length} subdomain${names.length === 1 ? "" : "s"} in certificate logs (${shown}${names.length > 6 ? ", …" : ""})${fresh ? `, ${fresh} new` : ""}.`;
}
