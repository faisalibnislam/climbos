import { isLicenceDatasetUrl, type Company } from "@climbos/leads";

// Checks the companies a browser posts back from the search results before they
// are saved: the page sends them as JSON, so nothing in them can be trusted.

export const MAX_PICKED_COMPANIES = 60;

const str = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
};

const coord = (v: unknown, limit: number): number | null => (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= limit ? v : null);

/** An http(s) address with a public-looking host, else null. */
export function httpUrl(v: unknown, max = 500): string | null {
  const raw = str(v, max);
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password || !u.hostname.includes(".")) return null;
    return u.toString();
  } catch {
    return null;
  }
}

export function domainOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url.startsWith("http") ? url : `https://${url}`).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
}

function source(v: unknown): Company["source"] {
  const s = (v ?? {}) as Record<string, unknown>;
  if (s.kind === "openstreetmap") {
    const id = str(s.id, 60);
    const url = httpUrl(s.url);
    if (id && /^[a-z]+\/\d+$/.test(id) && url && new URL(url).hostname.endsWith("openstreetmap.org")) return { kind: "openstreetmap", id, url };
  }
  if (s.kind === "overture") {
    const id = str(s.id, 64);
    const url = httpUrl(s.url);
    if (id && /^[A-Za-z0-9-]{8,64}$/.test(id) && url && new URL(url).hostname === "explore.overturemaps.org") return { kind: "overture", id, url };
  }
<<<<<<< ours
  if (s.kind === "sec_form_d") {
    // An SEC Form D filing: the page's link is rebuilt from the accession number and CIK, never taken from the browser.
    const id = str(s.id, 20);
    const cik = str(s.cik, 10);
    const filed = str(s.filed, 10);
    if (id && /^\d{10}-\d{2}-\d{6}$/.test(id) && cik && /^\d{10}$/.test(cik) && filed && /^\d{4}-\d{2}-\d{2}$/.test(filed)) {
      const url = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${id.replace(/-/g, "")}/${id}-index.htm`;
      return { kind: "sec_form_d", id, url, cik, filed };
    }
=======
  if (s.kind === "npi") {
    const id = str(s.id, 10);
    const url = httpUrl(s.url);
    if (id && /^\d{10}$/.test(id) && url === `https://npiregistry.cms.hhs.gov/provider-view/${id}`) return { kind: "npi", id, url };
  }
  if (s.kind === "licence") {
    const id = str(s.id, 120);
    const url = httpUrl(s.url);
    const issued = str(s.issued, 10);
    if (id && /^[a-z-]+\/[A-Za-z0-9._:-]{1,100}$/.test(id) && url && isLicenceDatasetUrl(url))
      return { kind: "licence", id, url, issued: issued && /^\d{4}-\d{2}-\d{2}$/.test(issued) ? issued : null };
>>>>>>> theirs
  }
  if (s.kind === "website" || s.kind === "web") {
    const url = httpUrl(s.url);
    if (url) return { kind: s.kind, url };
  }
  return { kind: "manual" };
}

/** Parses and cleans the posted companies. At most MAX_PICKED_COMPANIES; rows without a name are dropped. */
export function cleanPickedCompanies(values: unknown[]): Company[] {
  const out: Company[] = [];
  for (const raw of values.slice(0, MAX_PICKED_COMPANIES)) {
    let c: Record<string, unknown>;
    try {
      const parsed: unknown = typeof raw === "string" ? JSON.parse(raw) : null;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      c = parsed as Record<string, unknown>;
    } catch {
      continue;
    }
    const name = str(c.name, 200);
    if (!name) continue;
    const website = httpUrl(c.website);
    const email = str(c.email, 254);
    out.push({
      name,
      website,
      domain: domainOf(website),
      phone: str(c.phone, 40),
      email: email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email.toLowerCase() : null,
      address: str(c.address, 300),
      city: str(c.city, 120),
      postcode: str(c.postcode, 20),
      country: str(c.country, 60),
      lat: coord(c.lat, 90),
      lon: coord(c.lon, 180),
      category: str(c.category, 80),
      source: source(c.source),
    });
  }
  return out;
}
