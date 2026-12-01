import { isPlaceholderName } from "../clean/names";
import { ROLE_LOCALS } from "../clean/emails";
import { fold } from "./text";

// Junk and team-inbox rows the import kept: the import already refuses test
// addresses, throwaway inboxes and exact placeholder names, and marks team
// inboxes (info@, sales@) without dropping them. The pass flags, per person:
//   role_only   a team inbox and no person's name: almost always not a person
//   role_named  a team inbox with a name: often a real person behind it
//   test_name   test, demo, dummy... as a word of the name ("Demo User 2")
//   digits      digits in the name ("Customer 1042")
//   no_letters  no letters at all ("---", "123")
//   repeated    one letter four times or more ("Aaaaa")
//   no_vowels   a Latin word of five letters or more without a vowel ("Xkcdq")
// Flags are person-level: they stay in the Directory (never in the shared
// cache) and only hide the row from searches until someone shows flagged rows
// or clears the flag. The same rules run in DuckDB (JUNK_SQL) and here.

export const JUNK_REASONS = ["role_only", "role_named", "test_name", "digits", "no_letters", "repeated", "no_vowels"] as const;
export type JunkReason = (typeof JUNK_REASONS)[number];

export const JUNK_LABELS: Record<JunkReason, string> = {
  role_only: "Team inbox, no name",
  role_named: "Team inbox with a name",
  test_name: "Test or demo name",
  digits: "Digits in the name",
  no_letters: "Name without letters",
  repeated: "Repeated letters",
  no_vowels: "Name without vowels",
};

/** How sure each rule is before the quality set's thresholds decide (thresholds.ts). */
export const JUNK_CONFIDENCE: Record<JunkReason, number> = {
  role_only: 0.97,
  role_named: 0.75,
  test_name: 0.9,
  digits: 0.88,
  no_letters: 0.97,
  repeated: 0.93,
  no_vowels: 0.8,
};

/** Team inboxes in German, French and Spanish the import's list doesn't have. */
export const MORE_ROLE_LOCALS = [
  "kontakt", "contacto", "contato", "bonjour", "hola", "hallo", "buero", "bureau", "verkauf", "vertrieb", "ventas", "ventes", "commercial", "comercial",
  "rh", "rrhh", "empleo", "emploi", "karriere", "bewerbung", "recrutement", "facturation", "facturacion", "factura", "rechnung", "rechnungen", "buchhaltung",
  "comptabilite", "compta", "administracion", "verwaltung", "secretariat", "secretaria", "sekretariat", "accueil", "recepcion", "empfang", "prensa",
  "kundenservice", "service-client", "serviceclient", "atencionalcliente", "reservierung", "reservation", "reservas", "anfrage", "anfragen", "pedidos", "commandes",
];
const ROLES: ReadonlySet<string> = new Set([...ROLE_LOCALS, ...MORE_ROLE_LOCALS]);

const TEST_WORDS = ["test", "testing", "tester", "testuser", "demo", "dummy", "sample", "placeholder", "fake", "example", "beispiel", "exemple", "ejemplo", "prueba", "essai", "asdf", "qwerty", "lorem", "ipsum"];
const TEST_RE = new RegExp(`(^|[^\\p{L}])(${TEST_WORDS.join("|")})([^\\p{L}]|$)`, "u");

export type JunkInput = { full_name: string | null; email: string | null };
export type JunkHit = { reason: JunkReason; key: string; confidence: number };

/** The first junk rule a person matches (in JUNK_REASONS order), with the value it's grouped by for review. */
export function junkOf(p: JunkInput): JunkHit | null {
  const name = (p.full_name ?? "").trim();
  const n = fold(name).replace(/\s+/g, " ").trim();
  const local = p.email ? p.email.toLowerCase().split("@")[0]!.split("+")[0]! : null;
  const hit = (reason: JunkReason, key: string): JunkHit => ({ reason, key, confidence: JUNK_CONFIDENCE[reason] });
  if (local && ROLES.has(local)) return name ? hit("role_named", local) : hit("role_only", local);
  if (!name || isPlaceholderName(name)) return null;
  if (TEST_RE.test(n)) return hit("test_name", n);
  if (/\d/.test(n)) return hit("digits", n);
  if (!/\p{L}/u.test(n)) return hit("no_letters", n);
  if (/([a-z])\1{3,}/.test(n)) return hit("repeated", n);
  if (n.split(/[^a-z]+/).some((w) => w.length >= 5 && !/[aeiouy]/.test(w)) && /^[a-z .'-]+$/.test(n)) return hit("no_vowels", n);
  return null;
}

const sq = (s: string) => `'${s.replace(/'/g, "''")}'`;

/**
 * The same rules in DuckDB over a people relation (columns id, full_name, email): one row per flagged person,
 * (id, reason, key, confidence). `placeholder` is the SQL list of the import's placeholder names.
 */
export function junkSql(people: string, placeholders: readonly string[]): string {
  const roles = `[${[...ROLES].map(sq).join(", ")}]`;
  const ph = `[${placeholders.map(sq).join(", ")}]`;
  const conf = (r: JunkReason) => JUNK_CONFIDENCE[r];
  return `(
  select id, reason, key, case reason ${JUNK_REASONS.map((r) => `when '${r}' then ${conf(r)}`).join(" ")} end::double as confidence from (
    select id, n, local, nm,
      case
        when local is not null and list_contains(${roles}, local) then case when nm = '' then 'role_only' else 'role_named' end
        when nm = '' or list_contains(${ph}, lower(regexp_replace(trim(nm), '\\s+', ' ', 'g'))) or regexp_matches(lower(nm), '(?:^| )(?:asdf|qwer|zxcv|hjkl|jkl;|sdfg|dfgh|uiop)') then null
        when regexp_matches(n, '(^|[^\\pL])(${TEST_WORDS.join("|")})([^\\pL]|$)') then 'test_name'
        when regexp_matches(n, '[0-9]') then 'digits'
        when not regexp_matches(n, '\\pL') then 'no_letters'
        when regexp_matches(n, '(a{4}|b{4}|c{4}|d{4}|e{4}|f{4}|g{4}|h{4}|i{4}|j{4}|k{4}|l{4}|m{4}|n{4}|o{4}|p{4}|q{4}|r{4}|s{4}|t{4}|u{4}|v{4}|w{4}|x{4}|y{4}|z{4})') then 'repeated'
        when regexp_matches(n, '^[a-z .''-]+$') and list_bool_or(list_transform(regexp_split_to_array(n, '[^a-z]+'), w -> length(w) >= 5 and not regexp_matches(w, '[aeiouy]'))) then 'no_vowels'
      end as reason,
      case when local is not null and list_contains(${roles}, local) then local else n end as key
    from (
      select id, coalesce(trim(full_name), '') as nm,
        trim(regexp_replace(replace(lower(strip_accents(coalesce(trim(full_name), ''))), 'ß', 'ss'), '\\s+', ' ', 'g')) as n,
        case when email is null then null else split_part(split_part(lower(email), '@', 1), '+', 1) end as local
      from ${people}
    )
  ) where reason is not null
)`;
}
