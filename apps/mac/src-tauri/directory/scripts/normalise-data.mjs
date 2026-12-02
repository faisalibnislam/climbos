#!/usr/bin/env node
// Writes the data the Rust import clean-up (src/local/normalise.rs, fields.rs, places.rs) reads, from the
// TypeScript it was ported from, so the two never drift apart:
//
//   src/local/data/normalise.json   the lists and patterns normalise.ts builds its SQL and lookup tables from
//                                   (packages/leads/src/clean, directory.ts, directory-fields), with the answers of
//                                   phonePrefixInfo, countryFromDomain and nameVariants worked out for every key
//   src/local/data/places.tsv       GeoNames' place list (directory-fields/places-geonames.ts, unzipped)
//   src/local/data/normalise-expected.json
//                                   normalise.test.ts's rows and what normaliseDirectoryRow makes of them (the
//                                   Rust tests hold the SQL to these answers)
//   src/local/data/normalise-sql.txt
//                                   the SQL normalise.ts builds for those rows' columns (the Rust tests check
//                                   normalise.rs builds the same text); left as it is once normalise.ts is gone
//
// It runs the TypeScript, so it needs tsx (apps/worker has it):
//
//   (cd apps/worker && node --import tsx ../mac/src-tauri/directory/scripts/normalise-data.mjs)           writes them
//   (cd apps/worker && node --import tsx ../mac/src-tauri/directory/scripts/normalise-data.mjs --check)   fails when out of date

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import ts from "typescript";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../../../../..");
const leads = join(repo, "packages/leads/src");
const out = join(here, "../src/local/data");

const C = await import(join(leads, "clean/index.ts"));
const D = await import(join(leads, "directory.ts"));
const F = await import(join(leads, "directory-fields/index.ts"));
const T = await import(join(leads, "clean/titles.ts"));
const G = await import(join(leads, "directory-fields/places-geonames.ts"));

/** A top-level constant a module doesn't export, evaluated from its source (self-contained literals only). */
function privateConstant(file, name) {
  const path = join(leads, file);
  const sf = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st)) continue;
    for (const d of st.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && d.name.text === name && d.initializer) {
        const js = ts.transpile(`(${d.initializer.getText(sf)})`, { target: ts.ScriptTarget.ES2022 });
        return new Function(`return ${js}`)();
      }
    }
  }
  throw new Error(`${file} has no constant ${name}.`);
}

const list = (xs) => [...xs];
const pairs = (o) => (o instanceof Map ? [...o.entries()] : Object.entries(o));

// Every five-digit start a phone number can have, as runs of starts with the same answer (normalise.ts fills geo_ph5).
function phoneRuns() {
  const runs = [];
  for (let i = 0; i < 100_000; i++) {
    const p = String(i).padStart(5, "0");
    const info = C.phonePrefixInfo(p);
    const row = [info.country, !!D.blockedDialCode(`+${p}`), info.type, info.minDigits, info.maxDigits, info.dialLength];
    const last = runs[runs.length - 1];
    if (last && JSON.stringify(last.slice(2)) === JSON.stringify(row)) last[1]++;
    else runs.push([i, 1, ...row]);
  }
  return runs;
}

function tlds() {
  const all = new Set(D.BLOCKED_TLDS);
  const a = "abcdefghijklmnopqrstuvwxyz";
  for (const x of a) for (const y of a) all.add(x + y);
  return [...all].map((t) => [t, D.countryFromDomain(`x.${t}`), D.BLOCKED_TLDS.has(t)]);
}

const data = {
  directory_fields: list(D.DIRECTORY_FIELDS),
  directory_extra_fields: list(D.DIRECTORY_EXTRA_FIELDS),
  strict_fields: list(D.STRICT_FIELDS),
  blocked_countries: list(D.BLOCKED_COUNTRIES),
  geo_fill_km: D.GEO_FILL_KM,
  invisible_class: C.INVISIBLE_CLASS,
  junk_any: list(C.JUNK_ANY),
  junk_strict: list(C.JUNK_STRICT),
  postcode_rules: C.POSTCODE_RULES,
  handle_of_url: C.HANDLE_OF_URL,
  url_parts: C.URL_PARTS,
  host_prefixes: C.HOST_PREFIXES,
  tld_typos: pairs(C.TLD_TYPOS),
  social_nets: list(C.SOCIAL_NETS),
  social_specs: C.SOCIAL_NETS.map((n) => {
    const s = C.SOCIAL_SPECS[n];
    return [n, { hosts: s.hosts, bare: s.bare ?? null, bare_url: s.bareUrl ?? null, reserved: list(s.reserved), rules: s.rules.map((r) => ({ path: r.path, query: r.query ?? null, lower: !!r.lower, url: r.url })) }];
  }),
  clean_rule_keys: list(C.CLEAN_RULE_KEYS),
  company_key_suffix: C.COMPANY_KEY_SUFFIX,
  mash_prefixes: list(C.MASH_PREFIXES),
  mash_sql: C.MASH_SQL,
  placeholder_names: list(C.PLACEHOLDER_NAMES),
  test_tlds: list(C.TEST_TLDS),
  reject_reasons: pairs(C.REJECT_REASONS),
  dial_plans: pairs(C.DIAL_PLANS).map(([cc, d]) => [cc, d.dial, d.trunk, d.min, d.max]),
  phone_prefixes: phoneRuns(),
  tlds: tlds(),
  email_typos: pairs(C.EMAIL_DOMAIN_TYPOS),
  role_locals: list(C.ROLE_LOCALS),
  test_domains: list(C.TEST_DOMAINS),
  placeholder_locals: list(C.PLACEHOLDER_LOCALS),
  throwaway_domains: list(C.THROWAWAY_DOMAINS),
  website_kinds: pairs(C.WEBSITE_KINDS),
  free_mail_domains: list(C.FREE_MAIL_DOMAINS),
  nick_vars: [...C.NICKNAME_LINKS.keys()].map((n) => [n, C.nameVariants(n)]),
  seniorities: list(T.SENIORITIES),
  seniority_labels: pairs(T.SENIORITY_LABELS),
  departments: list(T.DEPARTMENTS),
  department_labels: pairs(T.DEPARTMENT_LABELS),
  seniority_words: pairs(privateConstant("directory-fields/values.ts", "SENIORITY_WORDS")),
  department_words: pairs(privateConstant("directory-fields/values.ts", "DEPARTMENT_WORDS")),
  months: pairs(privateConstant("directory-fields/job-start.ts", "MONTHS")),
  job_start_min_year: F.JOB_START_MIN_YEAR,
};

// normalise.test.ts's fixture and what the TypeScript makes of it.
function expected() {
  const src = readFileSync(join(repo, "apps/mac/src/engine/directory/normalise.test.ts"), "utf8");
  const sf = ts.createSourceFile("t.ts", src, ts.ScriptTarget.Latest, true);
  const consts = {};
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st)) continue;
    for (const d of st.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && ["HEADERS", "BASE"].includes(d.name.text)) consts[d.name.text] = new Function(`return ${ts.transpile(`(${d.initializer.getText(sf)})`)}`)();
    }
  }
  const { HEADERS, BASE } = consts;
  const rows = BASE.map((r) => Array.from({ length: HEADERS.length }, (_, i) => JSON.parse(`"${(r[i] ?? "").replace(/"/g, '\\"')}"`)));
  const mapping = D.guessDirectoryMapping(HEADERS);
  const people = rows.map((cells) => {
    const js = D.normaliseDirectoryRow(cells, mapping, HEADERS);
    if (!js.ok) return { reason: js.code };
    const r = js.row;
    const fallback = r.company_domain ?? (r.email_domain && !C.isPersonalEmail(`x@${r.email_domain}`) ? r.email_domain : null);
    return { ...r, company_domain: fallback, domain_from_email: !r.company_domain && !!fallback, cleaned: C.cleanedMask(r.cleaned) };
  });
  const execHeaders = ["Name", "Email", "Title"];
  return { headers: HEADERS, rows, mapping, people, exec_headers: execHeaders, exec_mapping: D.guessDirectoryMapping(execHeaders) };
}

// The SQL text normalise.ts builds for the fixture's columns, while normalise.ts is still there.
async function sqlText(e) {
  const path = join(repo, "apps/mac/src/engine/directory/normalise.ts");
  try {
    readFileSync(path);
  } catch {
    return null;
  }
  const N = await import(path);
  const plan = N.planColumns(e.mapping, e.headers);
  const plan2 = N.planColumns(e.exec_mapping, e.exec_headers);
  return [N.cleanMacros(), N.tidySql("raw", plan), N.normaliseSql("(x)", plan), N.normaliseSql("(y)", plan2), N.rejectReasonSql("r")].join("\n=====\n");
}

await F.loadPlaces();
const exp = expected();
const sql = await sqlText(exp);
const files = {
  "normalise.json": `${JSON.stringify(data)}\n`,
  "places.tsv": gunzipSync(Buffer.from(G.PLACES_GZ_BASE64, "base64")).toString("utf8"),
  "normalise-expected.json": `${JSON.stringify(exp, null, 1)}\n`,
  ...(sql === null ? {} : { "normalise-sql.txt": sql }),
};

const check = process.argv.includes("--check");
let stale = [];
mkdirSync(out, { recursive: true });
for (const [name, text] of Object.entries(files)) {
  const path = join(out, name);
  let old = null;
  try {
    old = readFileSync(path, "utf8");
  } catch {}
  if (old === text) continue;
  if (check) stale.push(name);
  else writeFileSync(path, text);
}
if (stale.length) {
  console.error(`Out of date: ${stale.join(", ")}. Run (cd apps/worker && node --import tsx ../mac/src-tauri/directory/scripts/normalise-data.mjs).`);
  process.exit(1);
}
console.log(check ? "The normalise data is up to date." : `Wrote ${Object.keys(files).join(", ")} to ${out}.`);
