//! The Directory's data model at 300 million people (src/engine/directory/model.ts, docs/Plan.md 10.17):
//!
//! - Source rows: every imported row as it arrived (Parquet under source/), never changed.
//! - Change rows: shared edits, notes, enrichment findings and merge decisions (public.directory_changes in
//!   Postgres, so team sync carries them).
//! - Merged records: one person per real person, one company per company (people/ and companies/ Parquet), built
//!   from the first two by field rules.
//! - Key indexes: one bucketed Parquet table per match key (index/).
//!
//! Field rules: for every field the candidate values are ranked verified beats unverified, then the more trusted
//! source (owner-adjustable, public.directory_source_trust), then the newer value, then the earlier row of a file, and
//! the best one wins. Every merged field keeps a provenance token:
//!
//!   <source>|<epoch ms>|<verified 0/1>|<confidence 0-1>|<change id or empty>
//!
//! Because the rank is a total order fixed by the token, folding new candidates into a merged record gives the same
//! answer as rebuilding it from every source. A value of '' from a change row means "cleared".

use super::names_data::{NICK_KEYS_SQL, NICK_VALUES_SQL, ROLE_LOCALS_SQL};
use super::sql::lit;

/// Fields chosen by the rules, each with a provenance token.
pub const MERGE_FIELDS: [&str; 18] = [
    "email",
    "full_name",
    "first_name",
    "last_name",
    "title",
    "company_name",
    "company_domain",
    "website",
    "phone",
    "linkedin_url",
    "city",
    "state",
    "country",
    "email_status",
    // Added 2026-12-02: files written before them read these as empty through the schema stubs (schema.rs).
    "job_start_date",
    "seniority",
    "department",
    "geo",
];

/// A change row's field for one address's mailbox verdict (owner, 2026-12-03: every email is checked, not just the
/// best): value "<email>|<status>" (valid, risky, invalid or unverified). Not a merged field: the newest verdict per
/// address sets that address's status in `emails`, and a verified address ranks first when the best one is picked.
pub const EMAIL_VERDICT_FIELD: &str = "email_verdict";

/// "<email>|<status>" for an email_verdict change row.
pub fn email_verdict_value(email: &str, status: &str) -> String {
    format!("{}|{}", email.trim().to_lowercase().replace('|', ""), status)
}

/// Fields a person in a workspace shares with the merged record (contact column -> directory field).
pub const SHARED_CONTACT_FIELDS: [(&str, &str); 8] = [
    ("full_name", "full_name"),
    ("first_name", "first_name"),
    ("last_name", "last_name"),
    ("role", "title"),
    ("phone", "phone"),
    ("linkedin_url", "linkedin_url"),
    ("email_status", "email_status"),
    ("job_start_date", "job_start_date"),
];

/// Every address a person has.
pub const EMAILS_TYPE: &str = "struct(email varchar, kind varchar, source varchar, status varchar)[]";

pub fn prov_type() -> &'static str {
    static T: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    T.get_or_init(|| format!("struct({})", MERGE_FIELDS.iter().map(|f| format!("{f} varchar")).collect::<Vec<_>>().join(", ")))
}

/// Company fields, with provenance like people.
pub const COMPANY_FIELDS: [&str; 12] =
    ["name", "domain", "website", "phone", "city", "state", "country", "industry", "employees", "revenue", "founded", "linkedin_url"];

pub fn company_prov_type() -> &'static str {
    static T: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    T.get_or_init(|| format!("struct({})", COMPANY_FIELDS.iter().map(|f| format!("{f} varchar")).collect::<Vec<_>>().join(", ")))
}

/// Sources and their default trust (0-999), in this order; the owner can change any of them, and any dataset.
pub const DEFAULT_TRUST: [(&str, i64); 12] = [
    // A company domain worked out from a business email address ("email:<source>"), below any real domain.
    ("from_email", 20),
    // A city, region or country filled from coordinates ("geo:<source>"), below the file's own columns.
    ("from_geo", 25),
    ("edit", 90),
    ("workspace", 80),
    ("reacher", 75),
    ("email_check", 60),
    ("directory", 55),
    ("match", 55),
    ("dataset", 50),
    ("site", 45),
    ("web_search", 40),
    // A company name guessed from its domain ("upmerch.com" -> "UpMerch") when its website names nothing: below
    // everything else, marked as a guess wherever it shows.
    ("domain_guess", 15),
];
pub const OTHER_TRUST: i64 = 30;

/// The owner's trust overrides, in the order they were read (source -> trust).
pub type Trust = Vec<(String, f64)>;

fn trust_get(t: &Trust, k: &str) -> Option<f64> {
    t.iter().rev().find(|(s, _)| s == k).map(|(_, v)| *v)
}

fn default_trust(k: &str) -> Option<i64> {
    DEFAULT_TRUST.iter().find(|(s, _)| *s == k).map(|(_, v)| *v)
}

#[derive(Clone, Debug, PartialEq)]
pub struct Token {
    pub source: String,
    pub at: i64,
    pub verified: bool,
    pub confidence: f64,
    pub r#ref: String,
}

/// A provenance token: source (without "|"), epoch ms, verified, confidence (3 decimals), change id.
pub fn token(source: &str, at: f64, verified: bool, confidence: Option<f64>, r#ref: Option<&str>) -> String {
    let conf = ((confidence.unwrap_or(1.0).clamp(0.0, 1.0) * 1000.0 + 0.5).floor()) / 1000.0;
    format!("{}|{}|{}|{}|{}", source.replace('|', ""), at.floor() as i64, if verified { 1 } else { 0 }, js_number(conf), r#ref.unwrap_or(""))
}

/// A number printed the way JavaScript prints it ("1", "0.98").
pub fn js_number(v: f64) -> String {
    if v.fract() == 0.0 && v.abs() < 1e21 {
        format!("{}", v as i64)
    } else {
        format!("{v}")
    }
}

pub fn parse_token(s: Option<&str>) -> Option<Token> {
    let s = s.filter(|s| !s.is_empty())?;
    let mut p = s.split('|');
    let source = p.next().unwrap_or("").to_string();
    let at = p.next().unwrap_or("0").parse::<f64>().unwrap_or(f64::NAN);
    let v = p.next().unwrap_or("0");
    let c = p.next().unwrap_or("1").parse::<f64>().unwrap_or(f64::NAN);
    let r = p.next().unwrap_or("").to_string();
    Some(Token { source, at: if at.is_nan() { 0 } else { at as i64 }, verified: v == "1", confidence: c, r#ref: r })
}

pub fn dataset_source(id: &str) -> String {
    format!("ds:{id}")
}

/// The trust a source gets under `trust` (overrides), else the defaults.
pub fn trust_of(source: &str, trust: &Trust) -> f64 {
    if let Some(v) = trust_get(trust, source) {
        return v;
    }
    let pick = |k: &str| trust_get(trust, k).unwrap_or(default_trust(k).unwrap_or(OTHER_TRUST) as f64);
    if source.starts_with("email:") {
        return pick("from_email");
    }
    if source.starts_with("geo:") {
        return pick("from_geo");
    }
    if source.starts_with("ds:") {
        return pick("dataset");
    }
    default_trust(source).unwrap_or(OTHER_TRUST) as f64
}

// ---------------------------------------------------------------------------------------------------- trust by age
//
// The owner's rule (G19, 2026-12-07): a dataset's trust halves every 3 years of its age. Age is the years between the
// dataset's own "Data as of" day (when its data was collected or published, not when it was imported) and a reference
// day fixed when the Directory was last rebuilt, so merged records don't change from one day to the next; the next
// rebuild moves the reference day to that day. A dataset without a day keeps its trust (Admin flags "Date unknown").

/// Years for a dataset's trust to halve.
pub const TRUST_HALF_LIFE_YEARS: f64 = 3.0;

/// Days since 1970-01-01 of a "YYYY-MM-DD" day (anything after the day, like a time, is ignored); None when it isn't one.
pub fn day_number(day: &str) -> Option<i64> {
    let d = day.get(..10)?;
    let b = d.as_bytes();
    if b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let (y, m, dd): (i64, i64, i64) = (d[..4].parse().ok()?, d[5..7].parse().ok()?, d[8..10].parse().ok()?);
    if !(1..=12).contains(&m) || !(1..=31).contains(&dd) {
        return None;
    }
    // days_from_civil (H. Hinnant), proleptic Gregorian.
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + dd - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + doe - 719_468)
}

/// A dataset's age in years on `today` (0 for a day after it).
pub fn age_years(day: &str, today: &str) -> Option<f64> {
    Some(((day_number(today)? - day_number(day)?).max(0)) as f64 / 365.2425)
}

/// What a dataset's trust is multiplied by at `age` years: 0.5^(age / 3).
pub fn age_factor(age: f64) -> f64 {
    0.5f64.powf(age.max(0.0) / TRUST_HALF_LIFE_YEARS)
}

/// A dataset's trust after its age: rounded to 3 decimals so the ranking (and its key) is the same on every Mac.
pub fn aged_trust(base: f64, day: Option<&str>, today: &str) -> f64 {
    match day.and_then(|d| age_years(d, today)) {
        Some(age) => (base * age_factor(age) * 1000.0).round() / 1000.0,
        None => base,
    }
}

/// The trust the merge ranks with: the owner's ranking plus, for each dataset (id, its "Data as of" day), its own trust (its number, else the datasets' default) after its age on `today`. A dataset without a day keeps
/// its trust.
pub fn effective_trust(base: &Trust, datasets: &[(String, Option<String>)], today: &str) -> Trust {
    let mut out = base.clone();
    for (id, day) in datasets {
        let key = dataset_source(id);
        let t = trust_of(&key, base);
        out.push((key, aged_trust(t, day.as_deref(), today)));
    }
    out
}

/// weak_co_name() in Rust: a company name that says nothing more than its domain (the domain itself, another lowercase
/// domain, or the domain's first label in lowercase). Never true without both.
pub fn weak_company_name(name: Option<&str>, domain: Option<&str>) -> bool {
    use std::sync::OnceLock;
    static PREFIX: OnceLock<regex::Regex> = OnceLock::new();
    static DOMAINISH: OnceLock<regex::Regex> = OnceLock::new();
    let (Some(n), Some(d)) = (name, domain) else { return false };
    let n = n.trim();
    if n.is_empty() || d.trim().is_empty() {
        return false;
    }
    let d = d.trim().to_lowercase();
    let d = d.strip_prefix("www.").unwrap_or(&d).to_string();
    let prefix = PREFIX.get_or_init(|| regex::Regex::new(r"^(https?://)?(www\.)?|/+$").unwrap());
    if prefix.replace_all(&n.to_lowercase(), "") == d {
        return true;
    }
    if n != n.to_lowercase() {
        return false;
    }
    let domainish = DOMAINISH.get_or_init(|| regex::Regex::new(r"^(https?://)?(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}/?$").unwrap());
    let alnum = |s: &str| s.chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit()).collect::<String>();
    domainish.is_match(n) || alnum(n) == alnum(d.split('.').next().unwrap_or(""))
}

/// A trust as the ranking macros hold it: thousandths, so an aged trust (28.347) keeps its order.
fn milli(v: f64) -> i64 {
    (v * 1000.0 + 0.5).floor() as i64
}

/// The SQL macros that rank tokens, with the trust ranking baked in. Macros live in the DuckDB instance's catalog, so
/// every connection sees a change.
pub fn rank_macros(trust: &Trust, free_mail: &[String]) -> String {
    // {...DEFAULT_TRUST, ...trust}: defaults in order, overridden in place, new sources after.
    let mut all: Vec<(String, f64)> = DEFAULT_TRUST.iter().map(|(k, v)| (k.to_string(), *v as f64)).collect();
    for (k, v) in trust {
        match all.iter_mut().find(|(s, _)| s == k) {
            Some(e) => e.1 = *v,
            None => all.push((k.clone(), *v)),
        }
    }
    let get = |k: &str| all.iter().find(|(s, _)| s == k).map(|(_, v)| *v);
    let cases = all
        .iter()
        .filter(|(k, _)| k != "dataset" && k != "from_email" && k != "from_geo")
        .map(|(k, v)| format!("when {} then {}", lit(k), milli(*v)))
        .collect::<Vec<_>>()
        .join(" ");
    let free = if free_mail.is_empty() { "''".to_string() } else { free_mail.iter().map(|d| lit(d)).collect::<Vec<_>>().join(", ") };
    RANK_MACROS
        .replace("@ROLES@", ROLE_LOCALS_SQL)
        .replace("@NICK_VALUES@", NICK_VALUES_SQL)
        .replace("@NICK_KEYS@", NICK_KEYS_SQL)
        .replace("@CASES@", &cases)
        .replace("@FROM_EMAIL@", &milli(get("from_email").unwrap_or(20.0)).to_string())
        .replace("@FROM_GEO@", &milli(get("from_geo").unwrap_or(25.0)).to_string())
        .replace("@DATASET@", &milli(get("dataset").unwrap_or(50.0)).to_string())
        .replace("@OTHER@", &milli(OTHER_TRUST as f64).to_string())
        .replace("@FREE@", &free)
        + &super::matching::match_macros()
}

const RANK_MACROS: &str = r#"
-- The email class (owner, 2026-11-30), as emailClass() in packages/leads/src/clean/emails.ts: 'role' (team inbox: info@,
-- sales@...), 'work', 'personal', or 'sole_trader' (a personal provider used by a business with no domain of its own,
-- unless the address spells only the person's name); and how well the address fits the name (emailNameMatch()).
create or replace macro email_role(e) as list_contains([@ROLES@], split_part(split_part(e, '@', 1), '+', 1));
-- nameVariants(): a first name and its nicknames (only worked out where the email class needs it: free mail on a business without a domain).
create or replace macro first_variants(f) as case when f is null or f = '' then []::varchar[]
  else coalesce(@NICK_VALUES@[list_position(@NICK_KEYS@, f)], [f]) end;
create or replace macro email_name_match(e, first, last) as case when e is null or email_role(e) then null else list_transform([{
    'base': split_part(split_part(e, '@', 1), '+', 1),
    'loc': regexp_replace(split_part(split_part(e, '@', 1), '+', 1), '[^a-z]', '', 'g'),
    'f': name_part(split_part(coalesce(first, ''), ' ', 1)), 'l': name_part(regexp_extract(coalesce(last, ''), '([^ ]*)$', 1))}], z ->
  list_transform([first_variants(z.f)], fs ->
  case when z.f = '' and z.l = '' then null
    when z.loc = '' then 'none'
    when z.l <> '' and len(list_filter(fs, v -> z.loc in (v || z.l, z.l || v, left(v, 1) || z.l, v || left(z.l, 1), z.l || left(v, 1)))) > 0 then 'high'
    when list_contains(fs, z.loc) or (z.l <> '' and z.loc = z.l) then 'medium'
    when z.l <> '' and length(z.loc) > 2 and len(list_filter(fs, v -> z.loc = left(v, 1) || left(z.l, 1) || z.l or z.loc = v || left(z.l, 2))) > 0 then 'medium'
    when len(list_filter(fs, v -> length(v) >= 3 and contains(z.loc, v))) > 0 or (length(z.l) >= 3 and contains(z.loc, z.l)) then 'low'
    when z.f <> '' and z.l <> '' and list_transform([regexp_extract(regexp_replace(z.base, '\d+$', ''), '^([a-z]+)[._-]([a-z]{2,})$', ['a', 'b'])], p ->
        p.a <> '' and not (p.a in (z.l, left(z.l, 1)) or starts_with(z.l, p.a) or starts_with(p.a, z.l) or len(list_filter(fs, v -> p.a = v or p.a = left(v, 1) or starts_with(v, p.a) or starts_with(p.a, v))) > 0)
        and not (p.b in (z.l, left(z.l, 1)) or starts_with(z.l, p.b) or starts_with(p.b, z.l) or len(list_filter(fs, v -> p.b = v or p.b = left(v, 1) or starts_with(v, p.b) or starts_with(p.b, v))) > 0))[1] then 'other'
    else 'none' end)[1])[1] end;
-- The address spells a word (3+ letters) of the business's name: joesplumbing@ for "Joe's Plumbing".
create or replace macro email_names_business(e, co_name) as coalesce(list_transform([regexp_replace(split_part(split_part(e, '@', 1), '+', 1), '[^a-z]', '', 'g')], loc ->
  len(list_filter(string_split(coalesce(co_key(replace(replace(co_name, '''', ''), '’', '')), ''), ' '), w -> length(w) >= 3 and w <> 'and' and (contains(loc, w) or (length(loc) >= 3 and starts_with(w, loc))))) > 0)[1], false);
create or replace macro email_class_named(e, co_domain, co_name, first, last) as case when e is null then null
  when email_role(e) then 'role'
  when not free_mail_domain(split_part(e, '@', 2)) then 'work'
  when (co_domain is not null and not free_mail_domain(co_domain)) or nullif(trim(co_name), '') is null then 'personal'
  when email_name_match(e, first, last) in ('high', 'medium') and not email_names_business(e, co_name) then 'personal'
  else 'sole_trader' end;
create or replace macro email_class(e, co_domain, co_name) as email_class_named(e, co_domain, co_name, null, null);
create or replace macro email_kind(e) as email_class(e, null, null);
create or replace macro email_name_fit(e, first, last) as
  (case when name_part(coalesce(last, '')) <> '' and contains(regexp_replace(split_part(e, '@', 1), '[^a-z]', '', 'g'), name_part(last)) then 0.6 else 0 end)
  + (case when name_part(coalesce(first, '')) <> '' and contains(regexp_replace(split_part(e, '@', 1), '[^a-z]', '', 'g'), name_part(first)) then 0.4
          when name_part(coalesce(first, '')) <> '' and starts_with(split_part(e, '@', 1), left(name_part(first), 1)) then 0.1 else 0 end);
-- Distinct values of a list, first occurrence first (list_distinct doesn't keep the order): sorted by value and place, the
-- first of each run kept, back in place order. No lambda reads the list itself (that copied it for every entry: 10,000 rows
-- of one person took 5 GB).
create or replace macro lod_runs(s) as list_transform(list_filter(list_zip(s, list_prepend(null, s)[1:len(s)]), p -> p[2] is null or p[1].x is distinct from p[2].x), p -> {'i': p[1].i, 'x': p[1].x});
create or replace macro list_ordered_distinct(l) as list_transform(list_sort(lod_runs(list_sort(list_filter(list_transform(l, (x, i) -> {'x': x, 'i': i}), y -> y.x is not null)))), y -> y.x);
-- The newest mailbox verdict per address ({email, t, status} entries, see merge_group_sql) and the addresses whose newest
-- verdict is `st`. Same runs trick as lod_runs: sorted newest first per address, the first of each run kept.
create or replace macro latest_verdicts(vs) as list_transform(list_filter(list_zip(list_sort(vs, 'DESC'), list_prepend(null, list_sort(vs, 'DESC'))[1:len(vs)]),
  p -> p[2] is null or p[1].email is distinct from p[2].email), p -> p[1]);
create or replace macro verdict_emails(vs, st) as list_transform(list_filter(latest_verdicts(vs), v -> v.status = st), v -> v.email);
create or replace macro trust_of(s) as case s @CASES@ else (case when starts_with(s, 'email:') then @FROM_EMAIL@ when starts_with(s, 'geo:') then @FROM_GEO@ when starts_with(s, 'ds:') then @DATASET@ else @OTHER@ end) end;
-- Free and consumer mail providers (public.is_free_mail()): their domain is never a company's.
create or replace macro free_mail_domain(d) as list_contains([@FREE@], d);
-- A token's rank as one HUGEINT (verified, then trust, then time, then the earlier row): arg_max with a plain
-- number keeps small fixed-size state per group, where a struct key costs a heap allocation per field and group.
-- Trust is in thousandths (0-999,000; aged dataset trust keeps its decimals), so verified adds 1,024,000: at most
-- 2^21 * 2^42 * 2^51 = 2^114, inside HUGEINT.
create or replace macro tok_rank(tok, o) as (((case when split_part(tok, '|', 3) = '1' then 1024000 else 0 end + trust_of(split_part(tok, '|', 1)))::hugeint * 4398046511104::hugeint
  + least(greatest(coalesce(try_cast(split_part(tok, '|', 2) as bigint), 0), 0), 4398046511103)::hugeint) * 2251799813685248::hugeint
  + (2251799813685247 + greatest(o, -2251799813685247))::hugeint);
-- A field's token from sparse provenance: its own, else the record's common one (src_tok) when it has a value.
create or replace macro eff_tok(t, s, v) as coalesce(t, case when v is not null then s end);
-- The token a stored value had before provenance was kept: the person's first dataset, when they were created.
create or replace macro legacy_tok(ds, created) as 'ds:' || coalesce(ds[1], 'legacy') || '|' || coalesce(epoch_ms(created), 0) || '|0|1|';
-- Name and company keys for matching (lower-case letters only, words in order).
create or replace macro name_key(n) as nullif(array_to_string(list_filter(list_transform(string_split(name_clean(coalesce(n, '')), ' '), w -> name_part(w)), w -> w <> ''), ' '), '');
-- A company name that says nothing more than its domain: the domain itself (any case, with or without the scheme or
-- "www."), another lowercase domain, or the domain's first label in lowercase ("upmerch" for upmerch.com). A website
-- finding or an edit replaces it; companies.rs keeps it out of the merged company (company_names.rs in the app).
create or replace macro weak_co_name(n, d) as n is not null and d is not null and (
  regexp_replace(lower(trim(n)), '^(https?://)?(www\.)?|/+$', '', 'g') = regexp_replace(lower(d), '^www\.', '')
  or (trim(n) = lower(trim(n)) and (regexp_full_match(trim(n), '(https?://)?(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}/?')
    or regexp_replace(trim(n), '[^a-z0-9]', '', 'g') = regexp_replace(split_part(regexp_replace(lower(d), '^www\.', ''), '.', 1), '[^a-z0-9]', '', 'g'))));
create or replace macro co_key(n) as nullif(array_to_string(list_filter(list_transform(string_split(regexp_replace(lower(strip_accents(coalesce(n, ''))), '[^a-z0-9]+', ' ', 'g'), ' '), w -> w),
  w -> w <> '' and not list_contains(['the', 'inc', 'incorporated', 'llc', 'ltd', 'limited', 'corp', 'corporation', 'co', 'company', 'plc', 'gmbh', 'pty', 'lp', 'llp', 'pc', 'sa', 'ag', 'bv', 'group', 'holdings'], w)), ' '), '');
create or replace macro postcode_of(x) as case when x is null or x = '{}' then null else upper(regexp_replace(list_filter(list_transform(json_keys(x),
  k -> case when regexp_full_match(lower(k), '(post(al)?[ _-]?code|zip([ _-]?code)?|postcode)') then json_extract_string(x, '$."' || replace(k, '"', '\"') || '"') end), v -> v is not null and v <> '')[1], '\s+', '', 'g')) end;
create or replace macro extra_of(x, pat) as case when x is null or x = '{}' then null else list_filter(list_transform(json_keys(x),
  k -> case when regexp_full_match(lower(k), pat) then json_extract_string(x, '$."' || replace(k, '"', '\"') || '"') end), v -> v is not null and v <> '')[1] end;
"#;

/// Source rows' tokens, expanded: a row's own token per field (tk, sparse) else its common one (tok).
pub fn source_tk_sql(a: &str) -> String {
    format!(
        "{{{}}}::{}",
        MERGE_FIELDS.iter().map(|f| format!("'{f}': eff_tok({a}.tk.{f}, {a}.tok, {a}.{f})")).collect::<Vec<_>>().join(", "),
        prov_type()
    )
}

/// A struct literal of tokens: `tok` for every field whose value (an expression per field) is present.
pub fn tok_struct(tok: &str, present: impl Fn(&str) -> Option<String>, token_of: impl Fn(&str) -> Option<String>) -> String {
    format!(
        "{{{}}}::{}",
        MERGE_FIELDS
            .iter()
            .map(|f| match present(f) {
                Some(p) => format!("'{f}': case when {p} is not null then {} end", token_of(f).unwrap_or_else(|| tok.to_string())),
                None => format!("'{f}': null::varchar"),
            })
            .collect::<Vec<_>>()
            .join(", "),
        prov_type()
    )
}

/// GROUP BY `g` over candidate rows, picking every field by the rules (see model.ts mergeGroupSql for the columns).
/// `extra`: more (expression, name) aggregates carried through.
pub fn merge_group_sql(input: &str, extra: &[(String, String)]) -> String {
    let prov = prov_type();
    let pick = |f: &str| {
        format!(
            "arg_max(coalesce({f}, ''), tok_rank(tk.{f}, -sk)) filter (where tk.{f} is not null) as v_{f},\n    arg_max(tk.{f}, tok_rank(tk.{f}, -sk)) filter (where tk.{f} is not null) as p_{f}"
        )
    };
    let fields: Vec<&str> = MERGE_FIELDS.iter().copied().filter(|f| !matches!(*f, "email" | "email_status" | "company_domain")).collect();
    // Sparse provenance: one token for the record (src_tok) and a field's own token only where it differs or the field
    // was cleared.
    let sparse = format!(
        "{{{}}}::{prov}",
        MERGE_FIELDS
            .iter()
            .map(|f| {
                let cleared = if *f == "email_status" { "email_status = 'unverified'".to_string() } else { format!("{f} is null") };
                format!("'{f}': case when fp.{f} is not null and (fp.{f} is distinct from src_tok or {cleared}) then fp.{f} end")
            })
            .collect::<Vec<_>>()
            .join(", ")
    );
    let fp = MERGE_FIELDS
        .iter()
        .map(|f| match *f {
            "company_domain" => format!("'{f}': coalesce(p_{f}, case when email_co_domain is not null then 'email:' || split_part(coalesce(best.source, p_email), '|', 1) || '|' || split_part(coalesce(best.source, p_email), '|', 2) || '|0|1|' end)"),
            "email" => "'email': case when best.email is not null then coalesce(best.source, p_email) end".to_string(),
            _ => format!("'{f}': p_{f}"),
        })
        .collect::<Vec<_>>()
        .join(", ");
    let extra_names: String = extra.iter().map(|(_, n)| format!(", {n}")).collect();
    let extra_aggs: String = extra.iter().map(|(e, n)| format!(", {e} as {n}")).collect();
    let picks = MERGE_FIELDS.iter().map(|f| pick(f)).collect::<Vec<_>>().join(",\n          ");
    let field_cols = fields.iter().map(|f| format!("nullif(v_{f}, '') as {f}")).collect::<Vec<_>>().join(", ");
    MERGE_GROUP
        .replace("@SPARSE@", &sparse)
        .replace("@FIELDS@", &field_cols)
        .replace("@FP@", &fp)
        .replace("@PROV@", prov)
        .replace("@EMAILS_TYPE@", EMAILS_TYPE)
        .replace("@EXTRA_NAMES@", &extra_names)
        .replace("@PICKS@", &picks)
        .replace("@EXTRA_AGGS@", &extra_aggs)
        .replace("@INPUT@", input)
}

const MERGE_GROUP: &str = r#"
select * exclude (fp), @SPARSE@ as prov from (
select *, coalesce(case when email is not null then fp.email end, case when linkedin_url is not null then fp.linkedin_url end, case when full_name is not null then fp.full_name end) as src_tok from (
select g, old_id, first_row,
  best.email as email,
  @FIELDS@,
  -- No company domain from any source (and not cleared): the business email's domain, marked as from the email.
  coalesce(nullif(v_company_domain, ''), case when v_company_domain is null then email_co_domain end) as company_domain,
  status_now as email_status,
  {@FP@}::@PROV@ as fp,
  region_blocked,
  case when strlen(extra_all) <= 4000 then extra_all else coalesce(extras[1], '{}') end as extra,
  coalesce(ds_all[1:100], []::varchar[]) as dataset_ids,
  nullif(list_filter(list_transform(em, e -> e.email), e -> e <> coalesce(best.email, '')), []) as other_emails,
  case when v_phone = '' then null else nullif(list_filter(phones_all, p -> p <> coalesce(v_phone, '')), []) end as other_phones,
  nullif(list_filter(ids_all, i -> i <> old_id), []) as merged_ids,
  -- Every address seen, kept as a list only when there is more than the person's own (one address is just email + prov).
  case when len(em) > 1 or best.email is null then
    nullif(list_transform(em, e -> {'email': e.email, 'kind': email_class_named(e.email, coalesce(nullif(v_company_domain, ''), email_co_domain), nullif(v_company_name, ''), nullif(v_first_name, ''), nullif(v_last_name, '')), 'source': e.source,
      'status': case when e.email = best.email then status_now when list_contains(vd_valid, e.email) then 'valid' when list_contains(vd_risky, e.email) then 'risky'
        when list_contains(vd_invalid, e.email) then 'invalid' when list_contains(valid_emails, e.email) then 'valid' else 'unverified' end}), [])::@EMAILS_TYPE@ end as emails,
  created_at, old_updated, changed@EXTRA_NAMES@
from (
  select m.*,
    -- A mailbox verdict for the best address itself wins; else its email_status as before.
    case when list_contains(vd_valid, best.email) then 'valid' when list_contains(vd_risky, best.email) then 'risky' when list_contains(vd_invalid, best.email) then 'invalid'
      when best.email is not null and (best.email = prev_email or prev_email is null) then coalesce(nullif(v_email_status, ''), 'unverified')
      when list_contains(valid_emails, best.email) then 'valid' else 'unverified' end as status_now,
    case when coalesce(best.email, em[1].email) is not null and not free_mail_domain(split_part(coalesce(best.email, em[1].email), '@', 2))
      then split_part(coalesce(best.email, em[1].email), '@', 2) end as email_co_domain
  from (
    select e.*,
      -- The best address (owner, 2026-12-03), shown first and used by outreach: verified, then the most trusted source
      -- (the trust order), then the most recent; never a role inbox. Every other address stays in other_emails. `em` is
      -- already in that order after verification (tok_rank: the source's verified flag, its trust, then its time).
      case when len(em) = 1 then (case when email_role(em[1].email) then null else {'a': 0, 'i': 1, 'email': em[1].email, 'source': em[1].source} end)
      else list_sort(list_transform(list_filter(em, x -> email_class_named(x.email, nullif(v_company_domain, ''), nullif(v_company_name, ''), nullif(v_first_name, ''), nullif(v_last_name, '')) <> 'role'), (x, i) -> {
        'a': case when list_contains(vd_valid, x.email) then 0 when list_contains(vd_invalid, x.email) then 2
          when list_contains(valid_emails, x.email) and not list_contains(vd_risky, x.email) then 0 else 1 end,
        'i': i, 'email': x.email, 'source': x.source}))[1] end as best
    from (
      select g.*, case when len(extras) is null or len(extras) = 0 then '{}' when len(extras) = 1 then extras[1]
          else list_reduce(extras, (a, x) -> json_merge_patch(x, a)::varchar) end as extra_all,
        -- Every address once, the best-sourced first: sorted by address, each one's best entry starts its run, found by pairing
        -- each entry with the one before (no lambda reads the list itself either, see list_ordered_distinct).
        list_sort(list_transform(list_filter(list_zip(em_by, list_prepend(null, em_by)[1:len(em_by)]), p -> p[2] is null or p[1].email is distinct from p[2].email),
          p -> {'r': p[1].r, 'email': p[1].email, 'source': p[1].source}), 'DESC', 'NULLS LAST') as em,
        verdict_emails(verdict_all, 'valid') as vd_valid, verdict_emails(verdict_all, 'risky') as vd_risky, verdict_emails(verdict_all, 'invalid') as vd_invalid
      from (select *, list_sort(list_transform(em_sorted, y -> {'email': y.email, 'r': y.r, 'source': y.source}), 'DESC', 'NULLS LAST') as em_by from (
        select g,
          coalesce(min(id) filter (where src = 'record'), min(id) filter (where src = 'row')) as old_id,
          min(sk) filter (where src <> 'record') as first_row,
          @PICKS@,
          bool_or(region_blocked) as region_blocked,
          list(extra order by sk) filter (where extra is not null and extra <> '{}') as extras,
          list_ordered_distinct(flatten(list(dataset_ids order by sk) filter (where dataset_ids is not null))) as ds_all,
          list_sort(
            coalesce(flatten(list(list_transform(list_filter(emails, e -> e.kind is distinct from 'verdict'), e -> {'r': tok_rank(e.source, 0), 'email': e.email, 'source': e.source})) filter (where emails is not null)), [])
            || coalesce(list({'r': tok_rank(tk.email, -sk), 'email': email, 'source': tk.email}) filter (where email is not null and tk.email is not null), [])
            || coalesce(flatten(list(list_transform(other_emails, e -> {'r': tok_rank(null::varchar, 0), 'email': e, 'source': null::varchar})) filter (where other_emails is not null)), []),
            'DESC', 'NULLS LAST') as em_sorted,
          list_distinct(coalesce(flatten(list(list_transform(list_filter(emails, e -> e.status = 'valid' and e.kind is distinct from 'verdict'), e -> e.email)) filter (where emails is not null)), [])
            || coalesce(list(email) filter (where src = 'record' and email_status = 'valid' and email is not null), [])) as valid_emails,
          -- Mailbox verdicts {email, t, status}: email_verdict change rows (t = when) and the stored record's statuses of its
          -- other addresses (t = -1, so any newer verdict wins; its own address's status is email_status).
          coalesce(flatten(list(list_transform(list_filter(emails, e -> e.status is not null and e.status <> 'unverified'
              and (e.kind = 'verdict' or (src = 'record' and e.email is distinct from email))),
            e -> {'email': e.email, 't': case when e.kind = 'verdict' then coalesce(try_cast(split_part(e.source, '|', 2) as bigint), 0) else -1 end, 'status': e.status}))
            filter (where emails is not null)), []) as verdict_all,
          min(email) filter (where src = 'record') as prev_email,
          list_distinct(coalesce(flatten(list(other_phones) filter (where other_phones is not null)), []) || coalesce(list(phone) filter (where starts_with(phone, '+') and src <> 'change'), [])) as phones_all,
          list_distinct(coalesce(flatten(list(merged_ids) filter (where merged_ids is not null)), []) || coalesce(list(id) filter (where id is not null and src <> 'change'), [])) as ids_all,
          min(created_at) as created_at,
          max(updated_at) filter (where src = 'record') as old_updated,
          count(*) filter (where src <> 'record') > 0 or count(*) filter (where src = 'record') > 1 as changed
          @EXTRA_AGGS@
        from @INPUT@
        group by g
      )) g
    ) e
  ) m
)))"#;

/// The record columns of a stored person as candidate rows (src 'record'), with stored tokens (or legacy ones for files
/// written before provenance).
pub fn record_candidates(relation: &str, g_expr: Option<&str>) -> String {
    let g = g_expr.unwrap_or("'i:' || id");
    let tk = MERGE_FIELDS
        .iter()
        .map(|f| {
            let unverified = if *f == "email_status" { " and email_status <> 'unverified'" } else { "" };
            format!("'{f}': coalesce(prov.{f}, case when {f} is not null{unverified} then coalesce(src_tok, legacy_tok(dataset_ids, created_at)) end)")
        })
        .collect::<Vec<_>>()
        .join(", ");
    format!(
        "(select {g} as g, 0::bigint as sk, 'record' as src, id, {}, \n    {{{tk}}}::{} as tk,\n    region_blocked, extra, dataset_ids, other_emails, other_phones, merged_ids, emails, created_at, updated_at\n  from {relation})",
        MERGE_FIELDS.join(", "),
        prov_type()
    )
}

/// The kinds directory_jobs may hold: the Directory's own, and Admin › Data's data_* jobs. Every launch sets the check
/// again, so it allows every row a past launch could have written.
pub const DIRECTORY_JOB_KINDS_SQL: &str = r#"
alter table public.directory_jobs drop constraint if exists directory_jobs_kind_check;
alter table public.directory_jobs add constraint directory_jobs_kind_check check (kind in ('directory_import', 'directory_enrich', 'directory_delete', 'directory_rebuild', 'directory_company_import', 'directory_bulk_decide', 'directory_ai_clean', 'directory_unmerge', 'directory_promote_extras', 'directory_match_recheck', 'directory_dup_ai') or kind ~ '^data_[a-z_]{1,40}$');
"#;

/// The Postgres tables of the model (change rows, trust, review list, local bookkeeping), as model.ts MODEL_SQL.
pub fn model_sql() -> String {
    format!("{MODEL_SQL_BODY}\n{DIRECTORY_JOB_KINDS_SQL}\n")
}

const MODEL_SQL_BODY: &str = r#"
create schema if not exists climbos_local;

-- Change rows (Plan 10.17, layer 2): shared edits, notes, enrichment findings
-- and merge decisions. Never updated; a newer row supersedes an older one, so
-- the table is the history. Synced to the team like any public table.
create table if not exists public.directory_changes (
  id uuid primary key default gen_random_uuid(),
  record_type text not null default 'person' check (record_type in ('person', 'company')),
  record_key text not null check (char_length(record_key) between 3 and 400),
  person_id bigint,
  kind text not null check (kind in ('edit', 'note', 'finding', 'merge', 'separate', 'unmerge')),
  field text check (char_length(field) <= 40),
  value text check (char_length(value) <= 4000),
  source text not null check (char_length(source) between 1 and 60),
  confidence real not null default 1 check (confidence between 0 and 1),
  verified boolean not null default false,
  detail jsonb not null default '{}' check (jsonb_typeof(detail) = 'object' and octet_length(detail::text) <= 4000),
  made_by uuid,
  workspace_id uuid,
  made_at timestamptz not null default now()
);
create index if not exists directory_changes_key_idx on public.directory_changes (record_key, made_at);
create index if not exists directory_changes_person_idx on public.directory_changes (person_id);
create index if not exists directory_changes_unmerge_idx on public.directory_changes ((detail ->> 'merge')) where kind = 'unmerge';
do $$
begin
  if not exists (select 1 from pg_catalog.pg_constraint where conname = 'directory_changes_kind_check' and pg_catalog.pg_get_constraintdef(oid) like '%unmerge%') then
    alter table public.directory_changes drop constraint if exists directory_changes_kind_check;
    alter table public.directory_changes add constraint directory_changes_kind_check check (kind in ('edit', 'note', 'finding', 'merge', 'separate', 'unmerge'));
  end if;
end;
$$;
alter table public.directory_changes enable row level security;

create table if not exists public.directory_source_trust (
  source text primary key check (char_length(source) between 1 and 60),
  trust integer not null check (trust between 0 and 999),
  updated_by uuid,
  updated_at timestamptz not null default now()
);
alter table public.directory_source_trust enable row level security;

create table if not exists public.directory_match_candidates (
  id uuid primary key default gen_random_uuid(),
  record_type text not null check (record_type in ('person', 'company')),
  a_key text not null,
  b_key text not null,
  a_id bigint,
  b_id bigint,
  score real not null check (score between 0 and 1),
  reasons jsonb not null default '[]',
  status text not null default 'open' check (status in ('open', 'merged', 'separate')),
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  unique (record_type, a_key, b_key)
);
create index if not exists directory_match_candidates_open_idx on public.directory_match_candidates (score desc) where status = 'open';
alter table public.directory_match_candidates enable row level security;

create table if not exists climbos_local.directory_applied (change_id uuid primary key, record_key text not null, resolved boolean not null default true);
create index if not exists directory_applied_key_idx on climbos_local.directory_applied (record_key);

create table if not exists climbos_local.directory_merge_ids (change_id uuid primary key, a_id bigint not null, b_id bigint not null);

-- The pair-assist step's word on possible duplicates (local AI, matching.rs MatchHooks): a pair with a row here was
-- looked at, so a stopped step carries on with the others. Kept on this Mac.
create table if not exists climbos_local.directory_match_assist (
  record_type text not null,
  a_key text not null,
  b_key text not null,
  score_before real,
  score_after real,
  reason text,
  explanation text,
  not_sure boolean not null default false,
  assisted_at timestamptz not null default now(),
  primary key (record_type, a_key, b_key)
);
-- Local AI's verdict (same / different / not_sure), shown on the duplicate card with the explanation.
alter table climbos_local.directory_match_assist add column if not exists verdict text;

-- Automatic merges (95% and up) that the duplicate rules of 2026-12-03 wouldn't make: Admin › Directory › Duplicates,
-- "Merges to check". Staff keep each one or undo it (through the merge undo); nothing is undone on its own.
create table if not exists climbos_local.directory_merge_checks (
  change_id uuid primary key,
  record_key text not null,
  value text not null,
  score real,
  reasons jsonb not null default '[]',
  why text not null,
  status text not null default 'open' check (status in ('open', 'kept', 'undone')),
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists directory_merge_checks_open_idx on climbos_local.directory_merge_checks (created_at) where status = 'open';

-- The one-time re-check of possible duplicates and past automatic merges with those rules: how far it got.
create table if not exists climbos_local.directory_match_recheck (
  version integer primary key,
  cursor text,
  merge_cursor text,
  checked integer not null default 0,
  dropped integer not null default 0,
  rescored integer not null default 0,
  merges_checked integer not null default 0,
  merges_listed integer not null default 0,
  done boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists climbos_local.directory_bulk_items (
  job_id uuid not null,
  candidate_id uuid not null,
  outcome text,
  primary key (job_id, candidate_id)
);
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens() {
        assert_eq!(token("ds:a|b", 1764460800000.7, false, None, None), "ds:ab|1764460800000|0|1|");
        assert_eq!(token("reacher", 1.0, true, Some(0.98), Some("x")), "reacher|1|1|0.98|x");
        let t = parse_token(Some("reacher|1764470000000|1|0.98|1b2c")).unwrap();
        assert_eq!((t.source.as_str(), t.at, t.verified, t.confidence, t.r#ref.as_str()), ("reacher", 1764470000000, true, 0.98, "1b2c"));
        assert!(parse_token(Some("")).is_none());
    }

    #[test]
    fn trust() {
        let t: Trust = vec![("ds:x".into(), 70.0), ("dataset".into(), 51.0)];
        assert_eq!(trust_of("ds:x", &t), 70.0);
        assert_eq!(trust_of("ds:y", &t), 51.0);
        assert_eq!(trust_of("email:ds:y", &t), 20.0);
        assert_eq!(trust_of("edit", &t), 90.0);
        assert_eq!(trust_of("nobody", &t), 30.0);
        let m = rank_macros(&t, &["gmail.com".into()]);
        assert!(m.contains("when 'edit' then 90000"));
        assert!(m.contains("when 'ds:x' then 70000"));
        assert!(m.contains("starts_with(s, 'ds:') then 51000"));
        assert!(m.contains("list_contains(['gmail.com'], d)"));
        assert!(!m.contains('@') || !m.contains("@CASES@"));
    }
}
