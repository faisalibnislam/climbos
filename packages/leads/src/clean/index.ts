// Clean-up rules for imported contacts (owner, 2026-11-30): pure functions,
// each tested on its own, applied by normaliseDirectoryRow() (web and
// previews) and, through lookup tables and SQL built from the same data, by
// the Mac app's DuckDB import. The original row is never changed: each
// cleaned row lists the rules that changed something (`cleaned`), and the
// import counts them for its summary.

export * from "./text";
export * from "./names";
export * from "./titles";
export * from "./emails";
export * from "./companies";
export * from "./links";
export * from "./phones";
export * from "./places";
export * from "./industries";
export * from "./sizes";
export * from "./nicknames";
export * from "./mail-hosts";

/** What a cleaned row's `cleaned` list can hold, with how the import summary says it ("fixed 12,431 email typos"). */
export const CLEAN_RULES = {
  junk: "cleared placeholder values (N/A, -, null…) in {n} rows",
  text: "repaired garbled text in {n} rows",
  name_case: "fixed name casing in {n} rows",
  name_parts: "moved titles or suffixes out of {n} names",
  name_split: "filled in names for {n} rows",
  title: "wrote out abbreviations in {n} job titles",
  email_typo: "fixed {n} email typos",
  role_email: "marked {n} team inboxes (info@, sales@…)",
  company_case: "fixed casing of {n} company names",
  website: "set aside {n} websites that weren't the business's own",
  social: "tidied social links in {n} rows",
  phone_code: "added country codes to {n} phone numbers",
  phone_fake: "removed {n} fake or impossible phone numbers",
  place: "standardised places in {n} rows",
  country: "filled in {n} missing countries",
  industry: "matched {n} industries to the standard list",
  size: "read company size or revenue in {n} rows",
  job_start: "read {n} job start dates written another way",
  job_start_bad: "left out {n} job start dates in the future, before 1950 or unreadable",
  level_value: "matched {n} seniority or department values to the standard list",
  geo_bad: "left out {n} unreadable geo locations",
  place_geo: "filled in {n} places from coordinates",
} as const;
export type CleanRule = keyof typeof CLEAN_RULES;
/** The rules in order: bit i of a `cleaned` mask is CLEAN_RULE_KEYS[i]. */
export const CLEAN_RULE_KEYS = Object.keys(CLEAN_RULES) as CleanRule[];
/** A list of rules as the bit mask the Mac import stores. */
export const cleanedMask = (rules: readonly CleanRule[]) => rules.reduce((m, r) => m | (1 << CLEAN_RULE_KEYS.indexOf(r)), 0) >>> 0;
/** The rules a `cleaned` bit mask names. */
export const cleanedRules = (mask: number) => CLEAN_RULE_KEYS.filter((_, i) => (mask >>> i) & 1);

/** Why a row was rejected, as the rejects file says it. */
export const REJECT_REASONS = {
  invalid_email: "The email address isn't valid.",
  no_key: "No email address or LinkedIn profile.",
  throwaway_email: "Throwaway email address (disposable inbox).",
  test_data: "Test or placeholder data.",
  suppressed: "On the suppression list (nothing kept)",
} as const;
export type RejectReason = keyof typeof REJECT_REASONS;

/** The counts an import keeps per rule, as one line: "fixed 12,431 email typos, rejected 3,002 throwaway emails". */
export function cleanupSummary(counts: Partial<Record<CleanRule | "throwaway_email" | "test_data", number>> | null | undefined): string {
  if (!counts) return "";
  const n = (v: number) => v.toLocaleString("en-GB");
  const parts: string[] = [];
  for (const [rule, label] of Object.entries(CLEAN_RULES) as [CleanRule, string][]) {
    const v = counts[rule];
    if (v) parts.push(label.replace("{n}", n(v)));
  }
  if (counts.throwaway_email) parts.push(`rejected ${n(counts.throwaway_email)} throwaway emails`);
  if (counts.test_data) parts.push(`rejected ${n(counts.test_data)} test or placeholder rows`);
  return parts.join(", ");
}
