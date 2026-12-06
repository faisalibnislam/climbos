// Saved Companies and People filtered like Find (gap G5): the company's country,
// industry, size and revenue bands, and email status. Kept in the address as
// strings and read by lead_facts_match() in
// supabase/migrations/20261227100200_lead_fact_filters.sql.

import { EMAIL_STATUSES, EMPLOYEE_BANDS, REVENUE_BANDS, countryLabel, emailStatusLabel } from "@/lib/directory-search";

export const LEAD_FACT_KEYS = ["country", "industry", "size", "revenue", "email_status"] as const;
export type LeadFactKey = (typeof LEAD_FACT_KEYS)[number];

export const LEAD_FACT_LABEL: Record<LeadFactKey, string> = {
  country: "Country",
  industry: "Industry",
  size: "Employees",
  revenue: "Revenue",
  email_status: "Email status",
};

const list = (v: string) =>
  v
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
const BANDS = { size: EMPLOYEE_BANDS.map((b) => b.value), revenue: REVENUE_BANDS.map((b) => b.value) };
const STATUSES = EMAIL_STATUSES.map((s) => s.value);

/** A value is kept only when every part of it means something (so a stray param isn't a filter). */
export function validLeadFact(k: LeadFactKey, v: string): boolean {
  const parts = list(v);
  if (!parts.length) return false;
  switch (k) {
    case "country":
      return parts.length <= 20 && parts.every((x) => /^[A-Za-z]{2}$/.test(x));
    case "industry":
      return v.trim().length <= 80;
    case "size":
    case "revenue":
      return parts.every((x) => BANDS[k].includes(x));
    case "email_status":
      return parts.every((x) => STATUSES.includes(x));
  }
}

/** The value as the database reads it: lists trimmed, countries upper case. */
export function tidyLeadFact(k: LeadFactKey, v: string): string {
  if (k === "industry") return v.trim().replace(/\s+/g, " ");
  const parts = list(v);
  return (k === "country" ? parts.map((x) => x.toUpperCase()) : parts).join(",");
}

/** "Country: United Kingdom", "Employees: 11 to 50", "Email status: Catch-all". */
export function leadFactText(k: LeadFactKey, v: string): string {
  const parts = list(v);
  const words = (() => {
    switch (k) {
      case "country":
        return parts.map((x) => countryLabel(x.toUpperCase())).join(" or ");
      case "industry":
        return v.trim();
      case "size":
        return parts.map((x) => EMPLOYEE_BANDS.find((b) => b.value === x)?.label ?? x).join(" or ");
      case "revenue":
        return parts.map((x) => REVENUE_BANDS.find((b) => b.value === x)?.label ?? x).join(" or ");
      case "email_status":
        return parts.map(emailStatusLabel).join(" or ");
    }
  })();
  return `${LEAD_FACT_LABEL[k]}: ${words}`;
}

type Params = Record<string, string | string[] | undefined> | URLSearchParams;
const get = (sp: Params, k: string): string => {
  const v = sp instanceof URLSearchParams ? sp.get(k) : sp[k];
  return (Array.isArray(v) ? v[0] : v)?.trim().slice(0, 200) ?? "";
};

/** The filters in the address: f for the database, and one chip per filter. */
export function leadFactsFilter(sp: Params): { f: Partial<Record<LeadFactKey, string>>; chips: { key: LeadFactKey; label: string }[] } {
  const f: Partial<Record<LeadFactKey, string>> = {};
  const chips: { key: LeadFactKey; label: string }[] = [];
  for (const k of LEAD_FACT_KEYS) {
    const v = get(sp, k);
    if (!v || !validLeadFact(k, v)) continue;
    f[k] = tidyLeadFact(k, v);
    chips.push({ key: k, label: leadFactText(k, f[k]!) });
  }
  return { f, chips };
}
