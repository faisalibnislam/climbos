// French company facts from the API Recherche d'entreprises (DINUM, the data
// behind annuaire-entreprises.data.gouv.fr): free, open, no key. It combines
// INSEE's Sirene register and INPI's national company register (RNE).
//
// Checked 2026-12-01 against https://recherche-entreprises.api.gouv.fr/docs/
// and its OpenAPI description:
//   - GET /search?q=<name or SIREN>&per_page=n (up to 25). A SIREN returns that
//     company alone. No separate lookup endpoint.
//   - At most 7 requests a second per address (30 per network); 429 with
//     Retry-After when over. A descriptive User-Agent is asked for. climbOS
//     sends one request a second.
//   - Data under the Licence Ouverte / Etalab 2.0 (commercial reuse allowed,
//     source and date of update credited).
//   - Prospecting: a company can oppose the reuse of its register data for
//     commercial prospecting (opposition_diffusion_commerciale, Code de
//     commerce R.123-320). For those, climbOS keeps only the SIREN and that
//     marker: no facts, no officer roles, no register signals.
//   - No website field, so a match needs the name and the postcode or town
//     (registry-match.ts). Sole traders (entrepreneurs individuels) are skipped:
//     their name is a person's.
//   - Officers (dirigeants) name people: only their role is kept, the holder hashed.

import { sourceClient, type SourceAdapterInfo, type SourceClient, type SourceClientDeps } from "./intel-sources/adapter";
import type { CompanyFacts, SourceResult } from "./facts";
import { officerHash, pickRegisterMatch, type MatchCompany, type RegisterCandidate, type RegisterReading } from "./registry-match";

export const RECHERCHE_ENTREPRISES: SourceAdapterInfo = {
  id: "recherche_entreprises",
  name: "Recherche d'entreprises (France)",
  homepage: "https://recherche-entreprises.api.gouv.fr/docs/",
  auth: { kind: "none" },
  rateLimit: { requests: 1, perMs: 1_000, published: "7 requests a second per address, 30 per network; climbOS sends one a second." },
  retry: { attempts: 3, baseMs: 2_000, maxWaitMs: 30_000 },
  cost: "Free, no key.",
  terms:
    "Licence Ouverte / Etalab 2.0: reuse, including commercial, with the source and update date credited. Companies that oppose commercial prospecting keep only their SIREN in climbOS. Officers' names never kept.",
  attribution: "Source: Annuaire des Entreprises (INSEE Sirene, INPI RNE), Licence Ouverte 2.0",
  checked: "2026-12-01",
};

export const RECHERCHE_API = "https://recherche-entreprises.api.gouv.fr";
export const annuaireUrl = (siren: string) => `https://annuaire-entreprises.data.gouv.fr/entreprise/${encodeURIComponent(siren)}`;

export const rechercheClient = (deps: SourceClientDeps = {}): SourceClient => sourceClient(RECHERCHE_ENTREPRISES, deps);

type Dirigeant = { nom?: string | null; prenoms?: string | null; denomination?: string | null; siren?: string | null; qualite?: string | null; type_dirigeant?: string | null };
export type RechercheResult = {
  siren?: string;
  nom_complet?: string;
  nom_raison_sociale?: string | null;
  sigle?: string | null;
  siege?: { code_postal?: string | null; libelle_commune?: string | null; etat_administratif?: string | null; date_fermeture?: string | null };
  activite_principale?: string | null;
  section_activite_principale?: string | null;
  date_creation?: string | null;
  date_fermeture?: string | null;
  etat_administratif?: string | null;
  tranche_effectif_salarie?: string | null;
  annee_tranche_effectif_salarie?: string | null;
  nature_juridique?: string | null;
  opposition_diffusion_commerciale?: boolean | null;
  statut_diffusion?: string | null;
  dirigeants?: Dirigeant[];
  complements?: { est_entrepreneur_individuel?: boolean | null } | null;
};

// NACE (and so NAF) sections.
const SECTIONS: Record<string, string> = {
  A: "Agriculture, forestry and fishing",
  B: "Mining and quarrying",
  C: "Manufacturing",
  D: "Electricity, gas, steam and air conditioning supply",
  E: "Water supply, sewerage and waste management",
  F: "Construction",
  G: "Wholesale and retail trade",
  H: "Transportation and storage",
  I: "Accommodation and food services",
  J: "Information and communication",
  K: "Financial and insurance activities",
  L: "Real estate activities",
  M: "Professional, scientific and technical activities",
  N: "Administrative and support services",
  O: "Public administration and defence",
  P: "Education",
  Q: "Human health and social work",
  R: "Arts, entertainment and recreation",
  S: "Other service activities",
  T: "Households as employers",
  U: "Extraterritorial organisations",
};

// INSEE's headcount bands (tranche d'effectif salarié).
const BANDS: Record<string, [number, number | null]> = {
  "01": [1, 2],
  "02": [3, 5],
  "03": [6, 9],
  "11": [10, 19],
  "12": [20, 49],
  "21": [50, 99],
  "22": [100, 199],
  "31": [200, 249],
  "32": [250, 499],
  "41": [500, 999],
  "42": [1000, 1999],
  "51": [2000, 4999],
  "52": [5000, 9999],
  "53": [10000, null],
};

const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase());

export function rechercheStatus(r: RechercheResult): { status: string; closing: boolean } {
  return r.etat_administratif === "C" ? { status: "Ceased", closing: true } : { status: "Active", closing: false };
}

export function rechercheCandidates(body: unknown): (RegisterCandidate & { result: RechercheResult })[] {
  return ((body as { results?: RechercheResult[] })?.results ?? [])
    .filter((r) => r.siren && (r.nom_raison_sociale || r.nom_complet) && !r.complements?.est_entrepreneur_individuel)
    .map((r) => ({
      id: r.siren!,
      name: (r.nom_raison_sociale ?? r.nom_complet)!,
      otherNames: [r.nom_complet, r.sigle].filter((x): x is string => !!x),
      postcode: r.siege?.code_postal ?? null,
      city: r.siege?.libelle_commune ?? null,
      active: r.etat_administratif !== "C",
      result: r,
    }));
}

/** The facts to keep: only the SIREN and the marker when the company opposes commercial prospecting. */
export function parseRecherche(r: RechercheResult, at: string, confidence: number): CompanyFacts {
  const siren = r.siren ?? "";
  const src = { source: "recherche_entreprises" as const, at, url: annuaireUrl(siren), confidence };
  const facts: CompanyFacts = { registry_ids: { value: { recherche_entreprises: siren }, at } };
  if (r.opposition_diffusion_commerciale) {
    facts.register_opt_out = { ...src, value: "Opposes commercial prospecting with its register data (France)" };
    return facts;
  }
  const name = r.nom_raison_sociale ?? r.nom_complet;
  if (name?.trim()) facts.legal_name = { ...src, value: name.trim() };
  facts.status = { ...src, value: rechercheStatus(r).status };
  if (r.date_creation && /^\d{4}-\d{2}-\d{2}$/.test(r.date_creation)) facts.founded = { ...src, value: r.date_creation, year: Number(r.date_creation.slice(0, 4)) };
  if (r.activite_principale) {
    const section = r.section_activite_principale ? SECTIONS[r.section_activite_principale] : null;
    facts.industry = { ...src, value: `${section ?? "Activity"} (NAF ${r.activite_principale})` };
  }
  const band = r.tranche_effectif_salarie ? BANDS[r.tranche_effectif_salarie] : undefined;
  if (band) {
    const [min, max] = band;
    facts.employees = { ...src, value: max === null ? `${min.toLocaleString("en")}+` : `${min}-${max}`, count: min, min, max, as_of: r.annee_tranche_effectif_salarie ?? null };
  }
  const office = [r.siege?.libelle_commune ? titleCase(r.siege.libelle_commune) : null, r.siege?.code_postal, "FR"].filter((x): x is string => !!x?.trim()).join(", ");
  facts.registered_office = { ...src, value: office };
  facts.country = { ...src, value: "FR" };
  return facts;
}

/** Officer roles held now ("Président:hash"); legal-person officers by their SIREN. */
export function rechercheOfficers(r: RechercheResult): string[] {
  const siren = r.siren ?? "";
  const out = new Set<string>();
  for (const d of r.dirigeants ?? []) {
    const role = (d.qualite ?? "").trim();
    const holder = d.type_dirigeant === "personne morale" ? (d.siren ?? d.denomination ?? "") : [d.prenoms, d.nom].filter(Boolean).join(" ");
    if (!role || !holder.trim() || /PROT[ÉE]G[ÉE]/i.test(holder)) continue;
    out.add(`${role.replace(/:/g, " ").slice(0, 60)}:${officerHash(siren, holder)}`);
  }
  return [...out].sort();
}

export function rechercheReading(r: RechercheResult): RegisterReading {
  const s = rechercheStatus(r);
  return {
    status: s.status,
    closing: s.closing,
    address: [r.siege?.code_postal, r.siege?.libelle_commune ? titleCase(r.siege.libelle_commune) : null].filter(Boolean).join(" ") || null,
    officers: r.dirigeants ? rechercheOfficers(r) : null,
    url: annuaireUrl(r.siren ?? ""),
  };
}

export async function rechercheLookup(company: MatchCompany, opts: { client?: SourceClient; at: string }): Promise<SourceResult | null> {
  if (!company.name?.trim() || !(company.postcode?.trim() || company.city?.trim())) return null;
  const client = opts.client ?? rechercheClient();
  const { body } = await client.json({ url: `${RECHERCHE_API}/search?${new URLSearchParams({ q: company.name.slice(0, 160), per_page: "25" })}` });
  const match = pickRegisterMatch(company, rechercheCandidates(body));
  if (!match) return null;
  return { facts: parseRecherche(match.candidate.result, opts.at, match.confidence), id: match.candidate.id, confidence: match.confidence };
}

/** Today's reading by SIREN. Null when not found, or when the company opposes commercial prospecting (no register signals). */
export async function rechercheRead(siren: string, opts: { client?: SourceClient }): Promise<RegisterReading | null> {
  if (!/^\d{9}$/.test(siren)) return null;
  const client = opts.client ?? rechercheClient();
  const { body } = await client.json<{ results?: RechercheResult[] }>({ url: `${RECHERCHE_API}/search?${new URLSearchParams({ q: siren, per_page: "1" })}` });
  const r = body?.results?.find((x) => x.siren === siren);
  if (!r || r.opposition_diffusion_commerciale) return null;
  return rechercheReading(r);
}
