// Smart search's data for the Rust side (src-tauri/src/search/data/, read by search/lexicon.rs, places.rs and
// values.rs): the built word list (countries come from Intl's region names, which Rust doesn't have), the word sets
// and labels the rules use, each page's filters, the values the model may pick from, the labelled titles and
// industries the value indexer stores, and the place list behind "near X". Exported from the TypeScript that stays
// their one source.
//
// This test fails when a file is out of date. Rewrite them with:
//   UPDATE_SEARCH_DATA=1 pnpm vitest run apps/mac/src/engine/search/search-export.test.ts
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { DEPARTMENTS, DEPARTMENT_LABELS, INDUSTRIES, SENIORITIES, SENIORITY_LABELS } from "@climbos/leads/clean";
import { KIND_LABEL, SIGNAL_KINDS } from "@climbos/leads/intent";
import { labelledTitles } from "@climbos/leads/models";
import { baseLexicon, COUNTRY_NAME, FIELDS, FIELD_LABEL, fieldsFor, norm, PAGE_LABEL, PAGES } from "@climbos/leads/search";
import {
  COMMON_WORD_TECH,
  COMPANY_NOUNS,
  GENERIC_INDUSTRY_WORDS,
  NAMEISH_COUNTRIES,
  PEOPLE_NOUNS,
  SECTOR_JARGON,
  SIZE_WORDS,
  STATE_OR_CITY,
  STOPWORDS,
} from "../../../../../packages/leads/src/search/lexicon";
import { PLACES_GZ_BASE64 } from "../../../../../packages/leads/src/directory-fields/places-geonames";

const DIR = join(__dirname, "../../../src-tauri/src/search/data");
const NOTE = "Generated from TypeScript by apps/mac/src/engine/search/search-export.test.ts. Don't edit by hand.";

export function lexiconJson(): string {
  const lx = baseLexicon();
  const data = {
    note: NOTE,
    maxWords: lx.maxWords,
    // In insertion order: the technology index takes the last technology spelling of a key, as the Map does.
    entries: [...lx.map.entries()],
    countryName: [...COUNTRY_NAME.entries()],
  };
  return `${JSON.stringify(data)}\n`;
}

export function tablesJson(): string {
  baseLexicon();
  const data = {
    note: NOTE,
    fields: FIELDS,
    fieldLabel: FIELD_LABEL,
    pages: PAGES,
    pageLabel: PAGE_LABEL,
    pageFields: Object.fromEntries(PAGES.map((p) => [p, FIELDS.filter((f) => fieldsFor(p).has(f))])),
    stopwords: [...STOPWORDS],
    companyNouns: [...COMPANY_NOUNS],
    peopleNouns: [...PEOPLE_NOUNS],
    genericIndustryWords: [...GENERIC_INDUSTRY_WORDS],
    sectorJargon: [...SECTOR_JARGON],
    nameishCountries: [...NAMEISH_COUNTRIES],
    stateOrCity: [...STATE_OR_CITY],
    commonWordTech: [...COMMON_WORD_TECH],
    // Size words by their normalised phrase (sizeWord in lexicon.ts compares norm(word) with the phrase).
    sizeWords: SIZE_WORDS.map(([words, s]) => ({ words: words.map(norm), range: s.range, label: s.label, conf: s.conf })),
    // What the model may answer with (llm.ts allowed()).
    seniorities: SENIORITIES.map((v) => [v, SENIORITY_LABELS[v]]),
    departments: DEPARTMENTS.filter((d) => d !== "other").map((v) => [v, DEPARTMENT_LABELS[v]]),
    industries: [...new Set(INDUSTRIES.map((i) => i.name))],
    signalKinds: SIGNAL_KINDS.map((v) => [v, KIND_LABEL[v]]),
  };
  return `${JSON.stringify(data, null, 1)}\n`;
}

/** What the value indexer stores first: the standard industries and the labelled titles, in their order. */
export function seedValuesJson(): string {
  return `${JSON.stringify({ note: NOTE, industries: INDUSTRIES.map((i) => i.name), titles: labelledTitles().map((t) => t.title) }, null, 0)}\n`;
}

/** The place list as directory-fields/places.ts reads it (GeoNames cities15000, CC BY 4.0, credited in NOTICE). */
export function placesTsv(): string {
  return gunzipSync(Buffer.from(PLACES_GZ_BASE64, "base64")).toString("utf8");
}

const FILES: [string, () => string][] = [
  ["lexicon.json", lexiconJson],
  ["tables.json", tablesJson],
  ["seed-values.json", seedValuesJson],
];

/** The place list's gzip as the TypeScript ships it (the Rust side unpacks it with flate2 when it is first needed). */
export function placesGz(): Buffer {
  return Buffer.from(PLACES_GZ_BASE64, "base64");
}

describe("smart search's data for the Rust side", () => {
  for (const [name, make] of FILES)
    it(`${name} is up to date with the TypeScript`, () => {
      const fresh = make();
      const file = join(DIR, name);
      if (process.env.UPDATE_SEARCH_DATA) writeFileSync(file, fresh);
      expect(readFileSync(file, "utf8") === fresh, `${name} is stale: run with UPDATE_SEARCH_DATA=1 to rewrite it`).toBe(true);
    });
  it("places.tsv.gz is up to date with the TypeScript", () => {
    const file = join(DIR, "places.tsv.gz");
    if (process.env.UPDATE_SEARCH_DATA) writeFileSync(file, placesGz());
    expect(readFileSync(file).equals(placesGz()), "places.tsv.gz is stale: run with UPDATE_SEARCH_DATA=1 to rewrite it").toBe(true);
    // What the Rust side reads once unpacked.
    expect(gunzipSync(readFileSync(file)).toString("utf8")).toBe(placesTsv());
  });
});
