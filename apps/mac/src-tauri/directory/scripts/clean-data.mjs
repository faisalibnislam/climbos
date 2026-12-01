#!/usr/bin/env node
// Writes src/clean/data.rs: the word lists and patterns of the TypeScript
// clean-up rules (packages/leads/src/clean, countryCode in directory.ts) as
// JSON the Rust port reads, so the two never drift apart. The values are read
// from the TypeScript sources themselves (also the constants the modules
// don't export), by evaluating each constant's initializer.
//
//   node apps/mac/src-tauri/directory/scripts/clean-data.mjs           writes the file
//   node apps/mac/src-tauri/directory/scripts/clean-data.mjs --check   fails when it is out of date
//
// clean-parity.test.ts runs the check too.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../../../../..");
const leads = join(repo, "packages/leads/src");
export const DATA_FILE = join(here, "../src/clean/data.rs");

/** The top-level constants of a TypeScript file, evaluated on demand (with the constants they use from the same file). */
function constantsOf(file) {
  const path = join(leads, file);
  const sf = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  const decls = new Map();
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st)) continue;
    for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.initializer) decls.set(d.name.text, d.initializer);
  }
  const done = new Map();
  const get = (name) => {
    if (done.has(name)) return done.get(name);
    const init = decls.get(name);
    if (!init) throw new Error(`${file} has no constant ${name}.`);
    const deps = new Set();
    const walk = (n) => {
      if (ts.isIdentifier(n) && n.text !== name && decls.has(n.text)) deps.add(n.text);
      ts.forEachChild(n, walk);
    };
    walk(init);
    const js = ts.transpileModule(`(${init.getText(sf)})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText.trim().replace(/;$/, "");
    const names = [...deps];
    const value = new Function(...names, `return ${js};`)(...names.map(get));
    done.set(name, value);
    return value;
  };
  return get;
}

// Records keep their order as [key, value] pairs (serde_json's maps would sort them).
const pairs = (o) => Object.entries(o);
const list = (s) => [...s];

/** The code points (surrogates aside) where `test` holds, as flat [first, last, first, last...] ranges. */
function ranges(test) {
  const out = [];
  let start = -1;
  for (let c = 0; c <= 0x110000; c++) {
    const ok = c <= 0x10ffff && (c < 0xd800 || c > 0xdfff) && test(String.fromCodePoint(c));
    if (ok && start < 0) start = c;
    else if (!ok && start >= 0) {
      out.push(start, c - 1);
      start = -1;
    }
  }
  return out;
}

/**
 * Node's Unicode data where the rules depend on it: the regex properties they use and the characters NFKD changes.
 * Rust's tables can be a Unicode version apart (Unicode 17 took ★ and ♭ out of Extended_Pictographic), so the Rust
 * port reads Node's. Regenerate after a Node upgrade (the check fails when the data moves).
 */
function unicode() {
  const prop = (p) => {
    const re = new RegExp(`^\\p{${p}}$`, "u");
    return ranges((s) => re.test(s));
  };
  return {
    version: process.versions.unicode,
    L: prop("L"),
    Ll: prop("Ll"),
    Lu: prop("Lu"),
    N: prop("N"),
    M: prop("M"),
    Extended_Pictographic: prop("Extended_Pictographic"),
    nfkd: ranges((s) => s.normalize("NFKD") !== s),
  };
}

/** The data, in the shape src/clean/tables.rs reads. */
export function cleanData() {
  const text = constantsOf("clean/text.ts");
  const names = constantsOf("clean/names.ts");
  const titles = constantsOf("clean/titles.ts");
  const companies = constantsOf("clean/companies.ts");
  const places = constantsOf("clean/places.ts");
  const states = constantsOf("us-states.ts");
  const directory = constantsOf("directory.ts");
  const industries = constantsOf("clean/industries.ts");
  const sizes = constantsOf("clean/sizes.ts");
  const rules = (r) => r.map(({ value, any, none }) => ({ value, any, none: none ?? [] }));
  const bands = (b) => b.map(({ id, min, max }) => ({ id, min, max }));
  return {
    cp1252: pairs(text("CP1252")),
    mojibake_hint: text("MOJIBAKE_HINT"),
    honorifics: pairs(names("HONORIFICS")),
    ambiguous_honorifics: list(names("AMBIGUOUS_HONORIFICS")),
    suffixes: pairs(names("SUFFIXES")),
    bare_suffixes: list(names("BARE_SUFFIXES")),
    name_particles: list(names("NAME_PARTICLES")),
    mac_names: list(names("MAC_NAMES")),
    title_abbreviations: pairs(titles("TITLE_ABBREVIATIONS")),
    at_end: pairs(titles("AT_END")),
    title_acronyms: list(titles("ACRONYMS")),
    area_words: list(titles("AREA_WORDS")),
    title_small_words: list(titles("SMALL_WORDS")),
    seniority_rules: rules(titles("SENIORITY_RULES")),
    department_rules: rules(titles("DEPARTMENT_RULES")),
    legal_suffixes: pairs(companies("LEGAL_SUFFIXES")),
    company_key_suffix: companies("COMPANY_KEY_SUFFIX"),
    company_acronyms: list(companies("COMPANY_ACRONYMS")),
    company_small: list(companies("SMALL")),
    us_states: pairs(states("US_STATES")),
    ca_provinces: pairs(places("CA_PROVINCES")),
    au_states: pairs(places("AU_STATES")),
    state_short: pairs(places("STATE_SHORT")),
    city_aliases: pairs(places("CITY_ALIASES")),
    city_small: list(places("CITY_SMALL")),
    iso2: list(directory("ISO2")),
    country_names: pairs(directory("COUNTRY_NAMES")),
    industry_table: industries("TABLE"),
    industry_keywords: industries("INDUSTRY_KEYWORDS").map(([re, name]) => {
      // The Rust port reads them as plain (non-Unicode, case-sensitive) JavaScript patterns.
      if (re.flags) throw new Error(`INDUSTRY_KEYWORDS: /${re.source}/${re.flags} has flags the Rust port doesn't read.`);
      return [re.source, name];
    }),
    industry_filler: industries("INDUSTRY_FILLER"),
    industry_singular: industries("INDUSTRY_SINGULAR"),
    size_currency: sizes("SIZE_CURRENCY"),
    size_units: pairs(sizes("SIZE_UNITS")),
    size_number: sizes("SIZE_NUMBER"),
    size_thousands: sizes("SIZE_THOUSANDS"),
    size_unit_after: sizes("SIZE_UNIT_AFTER"),
    size_shared_unit: sizes("SIZE_SHARED_UNIT"),
    size_plus: sizes("SIZE_PLUS"),
    size_under: sizes("SIZE_UNDER"),
    size_self_employed: sizes("SIZE_SELF_EMPLOYED"),
    employee_bands: bands(sizes("EMPLOYEE_BANDS")),
    revenue_bands: bands(sizes("REVENUE_BANDS")),
    unicode: unicode(),
  };
}

/** data.rs as it should read: the JSON, one table per line, in a raw string. */
export function dataFile() {
  const data = cleanData();
  const json = `{\n${Object.entries(data).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(",\n")}\n}`;
  let hashes = "#";
  while (json.includes(`"${hashes}`)) hashes += "#";
  return `// Generated by scripts/clean-data.mjs from the TypeScript clean-up rules (packages/leads/src/clean,
// countryCode in packages/leads/src/directory.ts). Don't edit it: change the TypeScript and run
// \`node apps/mac/src-tauri/directory/scripts/clean-data.mjs\`.

pub const JSON: &str = r${hashes}"${json}"${hashes};
`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const want = dataFile();
  if (process.argv.includes("--check")) {
    let have = "";
    try {
      have = readFileSync(DATA_FILE, "utf8");
    } catch {}
    if (have !== want) {
      console.error("src/clean/data.rs is out of date: run node apps/mac/src-tauri/directory/scripts/clean-data.mjs");
      process.exit(1);
    }
  } else writeFileSync(DATA_FILE, want);
}
