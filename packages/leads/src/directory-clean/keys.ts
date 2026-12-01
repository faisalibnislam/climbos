// The key a value is collected, cached and joined by: the text with runs of
// spaces made one, trimmed and lower-cased. DuckDB builds the same key with
// aic_key() (VALUE_KEY_MACROS), and the Directory always takes keys from
// DuckDB, so the TypeScript copy is for tests and the quality set. RE2's \s is
// [\t\n\f\r ], so only those count as spaces here too.

export const MAX_VALUE_CHARS = 300;

export function valueKey(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const k = raw.replace(/[\t\n\f\r ]+/g, " ").trim().toLowerCase().slice(0, MAX_VALUE_CHARS);
  return k || null;
}

/** A place's key: its three columns as written, joined with "|". */
export function placeKey(city: string | null, state: string | null, country: string | null): string | null {
  if (!city && !state && !country) return null;
  return valueKey(`${city ?? ""}|${state ?? ""}|${country ?? ""}`);
}

/** The same keys in DuckDB. */
export const VALUE_KEY_MACROS = String.raw`
create or replace macro aic_key(s) as nullif(left(lower(trim(regexp_replace(s, '\s+', ' ', 'g'))), ${MAX_VALUE_CHARS}), '');
create or replace macro aic_place_key(ci, st, co) as case when ci is null and st is null and co is null then null
  else aic_key(coalesce(ci, '') || '|' || coalesce(st, '') || '|' || coalesce(co, '')) end;
`;
