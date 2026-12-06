// Company facts as stored on companies.facts: each field with where it came
// from. Shared by the registry lookups (registry.ts) and scoring.

import type { Director } from "./companies-house";

export type FactSource = "wikidata" | "companies_house" | "sec_edgar" | "gleif" | NationalRegister | "pdl" | "directory";

/** The national registers added in 1.1.02: Norway (Brønnøysund), France (Recherche d'entreprises), Finland (PRH), Australia (ABN Lookup). */
export type NationalRegister = "brreg" | "recherche_entreprises" | "prh" | "abr";
export const NATIONAL_REGISTERS: readonly NationalRegister[] = ["brreg", "recherche_entreprises", "prh", "abr"];

export type FactField = { value: string; source: FactSource; at: string; url?: string; confidence?: number };

export type CompanyFacts = {
  /** A range like "51-200", with the count it came from. */
  employees?: FactField & { count: number; min: number; max: number | null; as_of?: string | null };
  founded?: FactField & { year: number };
  industry?: FactField;
  /** A revenue band like "1M-10M" (US dollars a year), with the amount it came from (the Directory's import). */
  revenue?: FactField & { amount?: number };
  /** The company's LinkedIn page (the Directory's import). */
  linkedin?: FactField;
  hq?: FactField;
  registered_office?: FactField;
  country?: FactField;
  /** Companies House status (active, dissolved, liquidation, ...) or GLEIF's (active, inactive). */
  status?: FactField;
  /** The registered legal name: "TESCO PLC", "Apple Inc.". */
  legal_name?: FactField;
  /** The legal form, by name ("Private Limited Company"), with its ISO 20275 (ELF) code from GLEIF. */
  legal_form?: FactField & { code?: string };
  /** The register GLEIF says holds the company (a GLEIF RA code like "RA000585"), with its number there. */
  registration_authority?: FactField & { number: string | null };
  /** The parent companies (GLEIF): value is the parent's legal name. */
  direct_parent?: FactField & { lei: string };
  ultimate_parent?: FactField & { lei: string };
  /**
   * France only: the company asked for its register data not to be reused for commercial prospecting
   * (opposition_diffusion_commerciale). climbOS then keeps only its SIREN and this marker.
   */
  register_opt_out?: FactField;
  /** Registry ids by source: { wikidata: "Q95", companies_house: "01234567", sec_edgar: "0000320193", gleif: "HWUPKR0MPOU8FGXBT394" }. */
  registry_ids?: { value: Partial<Record<FactSource, string>>; at: string };
};

export type SourceResult = { facts: CompanyFacts; id: string | null; directors?: Director[]; confidence: number };

const EMPLOYEE_BANDS: [number, number | null][] = [
  [1, 10],
  [11, 50],
  [51, 200],
  [201, 500],
  [501, 1000],
  [1001, 5000],
  [5001, 10000],
  [10001, null],
];

/** 120 -> { label: "51-200", min: 51, max: 200 }. */
export function employeeRange(count: number): { label: string; min: number; max: number | null } {
  const n = Math.max(1, Math.round(count));
  const [min, max] = EMPLOYEE_BANDS.find(([lo, hi]) => n >= lo && (hi === null || n <= hi)) ?? EMPLOYEE_BANDS[0]!;
  return { label: max === null ? `${min.toLocaleString("en")}+` : `${min}-${max}`, min, max };
}

// Which source wins a field. The primary registers first: Companies House
// and SEC EDGAR are where a company files, and are current. GLEIF next: its
// records are checked against those same registers, but only when the LEI is
// renewed (yearly, and not at all once it lapses). Wikidata, edited by
// anyone, last.
// The national registers are where those companies file, like Companies House. People Data
// Labs (provider-reported, 1.1.02) and the climbOS Directory (copied on Add to my leads) come last: they only fill what no register or Wikidata gave.
export const FACT_PRIORITY: Record<FactSource, number> = { companies_house: 4, brreg: 4, recherche_entreprises: 4, prh: 4, abr: 4, sec_edgar: 3, gleif: 2, wikidata: 1, pdl: 0, directory: 0 };

/**
 * Merges facts: for each field the higher-priority source wins, a newer
 * reading from the same source replaces an older one, and fields a new
 * lookup didn't find are kept from before. Registry ids are combined.
 */
export function mergeFacts(...parts: (CompanyFacts | null | undefined)[]): CompanyFacts {
  const out: CompanyFacts = {};
  const o = out as Record<string, FactField | undefined>;
  for (const part of parts) {
    if (!part) continue;
    for (const [k, v] of Object.entries(part)) {
      if (!v || k === "registry_ids") continue;
      const f = v as FactField;
      const prev = o[k];
      if (!prev || (FACT_PRIORITY[f.source] ?? 0) >= (FACT_PRIORITY[prev.source] ?? 0)) o[k] = f;
    }
    if (part.registry_ids) {
      out.registry_ids = {
        value: { ...(out.registry_ids?.value ?? {}), ...part.registry_ids.value },
        at: part.registry_ids.at,
      };
    }
  }
  return out;
}
