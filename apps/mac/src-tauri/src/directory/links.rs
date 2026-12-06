//! Workspace contacts stay linked to the merged record they were added from (src/engine/directory/links.ts,
//! docs/Plan.md 10.17). The link is what public.directory_add_to_leads() already writes: contacts.source = { kind:
//! 'directory', person_id, ... }, plus record_key (the person's stable key, the same on every Mac), which the engine
//! adds after the add.
//!
//!   Directory -> workspace: when merged records change (an import, an edit, an enrichment finding), propagate() copies
//!   the shared fields (name, title, phone, LinkedIn, email status, job start date) into every linked contact whose field
//!   still comes from the directory (contacts.enrichment.<field>.source = 'directory') or is empty.
//!
//!   Workspace -> directory: a trigger turns a change to a shared field of a linked contact into a change row (source
//!   'workspace', or the enrichment source that set it), marks the contact's field as the workspace's own, and the
//!   engine folds it into the merged record like any other change. It doesn't fire for changes arriving from teammates
//!   (sync applies them with triggers off: their Mac already wrote the change row) or for propagate()'s own updates.
//!
//! Pipeline stage, outreach history, consent and anything else on the contact stays in the workspace.

use serde_json::{json, Value};

use climbos_directory::local::model::SHARED_CONTACT_FIELDS;

use super::pg::{Pg, PgResult, Row};

fn field_blocks() -> String {
    SHARED_CONTACT_FIELDS
        .iter()
        .map(|(col, field)| {
            let verified = if *field == "email_status" { "new.email_status = 'valid' and coalesce(new.email_check ->> 'source', '') = 'reacher'" } else { "false" };
            format!(
                "
  if new.{col} is distinct from old.{col} then
    src := coalesce(nullif(new.enrichment -> '{col}' ->> 'source', 'directory'), 'workspace');
    if (new.enrichment -> '{col}') is not distinct from (old.enrichment -> '{col}') then src := 'workspace'; end if;
    insert into public.directory_changes (record_type, record_key, person_id, kind, field, value, source, confidence, verified, made_by, workspace_id, detail)
    values ('person', k, pid, 'edit', '{field}', coalesce(new.{col}::text, ''), src,
      1,
      {verified},
      uid, new.workspace_id, jsonb_build_object('contact_id', new.id));
    new.enrichment := jsonb_set(coalesce(new.enrichment, '{{}}'), '{{{col}}}', coalesce(new.enrichment -> '{col}', '{{}}') || jsonb_build_object('source', src, 'at', now()));
  end if;"
            )
        })
        .collect()
}

/// The contacts' link index and the trigger that turns workspace fixes into change rows (links.ts LINK_SQL).
pub fn link_sql() -> String {
    format!(
        r#"
create index if not exists contacts_directory_person_idx on public.contacts ((source ->> 'person_id')) where source ->> 'kind' = 'directory';

create or replace function climbos_local.directory_contact_fix() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  k text;
  pid bigint;
  src text;
  uid uuid;
begin
  if coalesce(current_setting('climbos.directory_propagating', true), '') = '1' then return new; end if;
  if new.source ->> 'kind' is distinct from 'directory' or (new.source ->> 'person_id') is null then return new; end if;
  pid := nullif(new.source ->> 'person_id', '')::bigint;
  k := coalesce(new.source ->> 'record_key',
    case when old.email is not null then 'e:' || lower(old.email) when old.linkedin_url is not null then 'l:' || old.linkedin_url end);
  if k is null then return new; end if;
  begin
    uid := nullif(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')::uuid;
  exception when others then uid := null;
  end;
  {}
  return new;
end;
$$;

drop trigger if exists climbos_directory_contact_fix on public.contacts;
create trigger climbos_directory_contact_fix before update on public.contacts
  for each row execute function climbos_local.directory_contact_fix();
"#,
        field_blocks()
    )
}

/// The fields of a merged person that links carry (links.ts MergedPerson); any other columns of the row are ignored.
pub const MERGED_PERSON_FIELDS: [&str; 10] = ["id", "email", "linkedin_url", "full_name", "first_name", "last_name", "title", "phone", "email_status", "job_start_date"];

fn id_text(v: Option<&Value>) -> Option<String> {
    match v {
        Some(Value::Number(n)) => Some(n.to_string()),
        Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}

fn ids_of(rows: Vec<Row>) -> Vec<i64> {
    rows.into_iter().filter_map(|r| id_text(r.get("id")).and_then(|s| s.parse::<i64>().ok())).collect()
}

/// Ids of merged people with linked contacts, among `ids`.
pub fn linked_ids(pg: &Pg, ids: &[i64]) -> PgResult<Vec<i64>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    let r = pg.query(
        "select distinct source ->> 'person_id' as id from public.contacts where source ->> 'kind' = 'directory' and source ->> 'person_id' = any($1::text[])",
        &[json!(ids.iter().map(|i| i.to_string()).collect::<Vec<_>>())],
    )?;
    Ok(ids_of(r))
}

/// Every merged person id with a linked contact (for a full rebuild).
pub fn all_linked_ids(pg: &Pg) -> PgResult<Vec<i64>> {
    let r = pg.query("select distinct source ->> 'person_id' as id from public.contacts where source ->> 'kind' = 'directory' and source ? 'person_id'", &[])?;
    Ok(ids_of(r))
}

/// A contact's field still comes from the directory: marked so, or empty and never set by the workspace.
fn from_directory(col: &str) -> String {
    format!("(coalesce(c.enrichment -> '{col}' ->> 'source', case when c.{col} is null then 'directory' end) = 'directory')")
}

fn capped(col: &str, field: &str) -> String {
    match col {
        "phone" => format!("left(r.{field}, 60)"),
        "role" => format!("left(r.{field}, 120)"),
        _ => format!("r.{field}"),
    }
}

/// Job changes (docs/gaps-2026-12.md G8), run by propagate() before it copies the new values: a linked lead whose stored
/// title (still the Directory's) or company differs from the Directory's gets one job_change signal per change ("Now CMO
/// at Globex (was VP Marketing at Acme)"), and a company change marks the lead's old work email unverified (source
/// job_change, so propagate() leaves it alone and outreach checks it again before the next send). Titles compare
/// without case or extra spaces; companies by domain without "www.", only when both sides have one. Returns the new
/// signals (workspace, contact, name, title). No paid calls.
const JOB_CHANGES_SQL: &str = r"
with r as (
  select * from jsonb_to_recordset($1::jsonb) as r(id text, title text, company_name text, company_domain text)
), ch as (
  select c.id, c.workspace_id, c.company_id, c.full_name, c.email,
         nullif(btrim(c.role), '') as old_title, nullif(btrim(r.title), '') as new_title,
         co.name as old_company, nullif(btrim(r.company_name), '') as new_company,
         regexp_replace(lower(btrim(co.domain)), '^www\.', '') as old_domain,
         regexp_replace(lower(nullif(btrim(r.company_domain), '')), '^www\.', '') as new_domain,
         (coalesce(c.enrichment -> 'role' ->> 'source', 'directory') = 'directory'
           and nullif(btrim(c.role), '') is not null and nullif(btrim(r.title), '') is not null
           and lower(regexp_replace(btrim(c.role), '\s+', ' ', 'g')) <> lower(regexp_replace(btrim(r.title), '\s+', ' ', 'g'))) as title_changed
    from r
    join public.contacts c on c.source ->> 'kind' = 'directory' and c.source ->> 'person_id' = r.id
    left join public.companies co on co.id = c.company_id
), d as (
  select ch.*, (old_domain <> '' and new_domain <> '' and old_domain <> new_domain) as company_changed from ch
), stale as (
  update public.contacts c
     set email_status = 'unverified',
         enrichment = coalesce(c.enrichment, '{}') || jsonb_build_object('email_status', jsonb_build_object('source', 'job_change', 'at', $2::text, 'was', c.email_status)),
         updated_at = now()
    from d
   where d.company_changed and c.id = d.id and c.email is not null
     and regexp_replace(lower(split_part(c.email, '@', 2)), '^www\.', '') = d.old_domain
     and c.email_status is distinct from 'unverified'
  returning c.id
), sig as (
  select d.*,
         case when company_changed then
           'Now ' || coalesce(new_title || ' at ', 'at ') || coalesce(new_company, new_domain)
             || ' (was ' || coalesce(old_title || ' at ', 'at ') || coalesce(old_company, old_domain) || ')'
         else 'New title: ' || new_title || ' (was ' || old_title || ')' end as text
    from d where company_changed or title_changed
)
insert into public.company_signals (workspace_id, company_id, contact_id, kind, title, reason, detail, strength, event_at, source, dedupe_key)
select workspace_id, company_id, id, 'job_change', left(text, 300), left(text, 200),
       jsonb_strip_nulls(jsonb_build_object('from_title', left(old_title, 120), 'to_title', left(new_title, 120),
         'from_company', case when company_changed then coalesce(old_company, old_domain) end, 'from_domain', case when company_changed then old_domain end,
         'to_company', case when company_changed then coalesce(new_company, new_domain) end, 'to_domain', case when company_changed then new_domain end,
         'email_marked_unverified', case when id in (select id from stale) then true end)),
       0.8, $2::timestamptz, 'directory',
       -- One signal per new company (whatever the title says there), or per new title at the same company.
       left(case when company_changed then 'job:co:' || id::text || ':' || new_domain else 'job:title:' || id::text || ':' || lower(regexp_replace(new_title, '\s+', ' ', 'g')) end, 300)
  from sig
on conflict do nothing
returning workspace_id::text as ws, contact_id::text as contact, title";

/// Copies merged values into linked contacts whose fields still come from the directory. `people` are rows with
/// MERGED_PERSON_FIELDS; `at` the time to stamp (now when None). Returns contacts updated.
pub fn propagate(pg: &Pg, people: &[Row], at: Option<&str>) -> PgResult<u64> {
    if people.is_empty() {
        return Ok(0);
    }
    let at = at.map(str::to_string).unwrap_or_else(super::types::iso_now);
    let sets = SHARED_CONTACT_FIELDS
        .iter()
        .map(|(col, field)| format!("{col} = case when {} then {} else c.{col} end", from_directory(col), capped(col, field)))
        .collect::<Vec<_>>()
        .join(", ");
    let enrichment = SHARED_CONTACT_FIELDS
        .iter()
        .map(|(col, field)| {
            format!(
                "case when {} and r.{field} is not null then jsonb_build_object('{col}', coalesce(c.enrichment -> '{col}', '{{}}') || jsonb_build_object('source', 'directory', 'at', $2::text)) else '{{}}'::jsonb end",
                from_directory(col)
            )
        })
        .collect::<Vec<_>>()
        .join(" || ");
    let changed = SHARED_CONTACT_FIELDS
        .iter()
        .map(|(col, field)| format!("({} and c.{col} is distinct from {})", from_directory(col), capped(col, field)))
        .collect::<Vec<_>>()
        .join(" or ");
    let sql = format!(
        "update public.contacts c set {sets}, enrichment = coalesce(c.enrichment, '{{}}') || {enrichment}, updated_at = now()
         from jsonb_to_recordset($1::jsonb) as r(id text, full_name text, first_name text, last_name text, title text, phone text, linkedin_url text, email_status text, job_start_date text)
         where c.source ->> 'kind' = 'directory' and c.source ->> 'person_id' = r.id and ({changed})"
    );
    pg.transaction(|tx| {
        tx.query("select set_config('climbos.directory_propagating', '1', true)", &[])?;
        let mut n = 0;
        let mut found = vec![];
        for part in people.chunks(2000) {
            let rows: Vec<Value> = part
                .iter()
                .map(|p| {
                    let mut o = serde_json::Map::new();
                    for f in MERGED_PERSON_FIELDS {
                        let v = p.get(f).cloned().unwrap_or(Value::Null);
                        let v = match f {
                            "id" => id_text(Some(&v)).map(Value::String).unwrap_or(Value::Null),
                            "email_status" if v.is_null() => json!("unverified"),
                            _ => v,
                        };
                        o.insert(f.to_string(), v);
                    }
                    for f in ["company_name", "company_domain"] {
                        o.insert(f.to_string(), p.get(f).cloned().unwrap_or(Value::Null));
                    }
                    Value::Object(o)
                })
                .collect();
            let rows = Value::String(Value::Array(rows).to_string());
            found.extend(tx.query(JOB_CHANGES_SQL, &[rows.clone(), json!(at)])?);
            n += tx.execute(&sql, &[rows, json!(at)])?;
        }
        notify_job_changes(tx, &found)?;
        Ok(n)
    })
}

/// One bell notification per workspace for the job changes propagate() found: the lead's own page for one, the
/// Signals page's job changes for more.
fn notify_job_changes(tx: &super::pg::Tx, found: &[Row]) -> PgResult<()> {
    let mut by_ws: std::collections::BTreeMap<String, Vec<&Row>> = Default::default();
    for r in found {
        if let Some(ws) = r.get("ws").and_then(Value::as_str) {
            by_ws.entry(ws.to_string()).or_default().push(r);
        }
    }
    for (ws, rows) in by_ws {
        let (title, body, page) = if let [one] = rows.as_slice() {
            let contact = one.get("contact").and_then(Value::as_str).unwrap_or_default();
            ("A lead changed jobs".to_string(), one.get("title").and_then(Value::as_str).unwrap_or_default().to_string(), format!("leads/contacts/{contact}"))
        } else {
            (format!("{} leads changed jobs", rows.len()), "From the latest Directory update.".to_string(), "leads/signals?kind=job_change".to_string())
        };
        tx.query(
            "select public.notify($1::uuid, 'job_change', $2, $3, public.workspace_path($1::uuid, $4), 'editors')",
            &[json!(ws), json!(title), json!(body), json!(page)],
        )?;
    }
    Ok(())
}

/// Points links from people merged away to the record they were merged into: (from, to, the record's key).
pub fn rewire(pg: &Pg, moves: &[(i64, i64, Option<String>)]) -> PgResult<u64> {
    if moves.is_empty() {
        return Ok(0);
    }
    let list: Vec<Value> = moves.iter().map(|(from, to, key)| json!({ "from_id": from, "to_id": to, "key": key })).collect();
    pg.transaction(|tx| {
        tx.query("select set_config('climbos.directory_propagating', '1', true)", &[])?;
        // origin_key / origin_id: the record the contact was added from, kept through every merge, so an undone merge
        // can send it back there (merged.rs relink()).
        tx.execute(
            "update public.contacts c set source = c.source || jsonb_strip_nulls(jsonb_build_object('person_id', m.to_id, 'record_key', m.key, 'merged_from', m.from_id,
         'origin_key', coalesce(c.source ->> 'origin_key', c.source ->> 'record_key'), 'origin_id', coalesce(c.source ->> 'origin_id', m.from_id::text)))
       from jsonb_to_recordset($1::jsonb) as m(from_id bigint, to_id bigint, key text)
       where c.source ->> 'kind' = 'directory' and c.source ->> 'person_id' = m.from_id::text",
            &[Value::String(Value::Array(list).to_string())],
        )
    })
}

/// After directory_add_to_leads(): records each new contact's stable key in its link (person id, key).
pub fn stamp_keys(pg: &Pg, ws: &str, people: &[(i64, String)]) -> PgResult<()> {
    if people.is_empty() {
        return Ok(());
    }
    let list: Vec<Value> = people.iter().map(|(id, key)| json!({ "id": id.to_string(), "key": key })).collect();
    let marks = SHARED_CONTACT_FIELDS
        .iter()
        .map(|(col, _)| format!("case when c.{col} is not null then jsonb_build_object('{col}', jsonb_build_object('source', 'directory', 'at', now())) else '{{}}'::jsonb end"))
        .collect::<Vec<_>>()
        .join(" || ");
    pg.transaction(|tx| {
        tx.query("select set_config('climbos.directory_propagating', '1', true)", &[])?;
        // The shared fields it got from the directory are marked as such, so later fixes keep flowing in.
        tx.execute(
            &format!(
                "update public.contacts c set source = c.source || jsonb_build_object('record_key', p.key),
         enrichment = {marks} || coalesce(c.enrichment, '{{}}')
       from jsonb_to_recordset($2::jsonb) as p(id text, key text)
       where c.workspace_id = $1 and c.source ->> 'kind' = 'directory' and c.source ->> 'person_id' = p.id and (c.source ->> 'record_key') is distinct from p.key"
            ),
            &[json!(ws), Value::String(Value::Array(list).to_string())],
        )?;
        Ok(())
    })
}

#[cfg(test)]
#[path = "job_changes_tests.rs"]
mod job_changes_tests;

#[cfg(test)]
mod tests {
    #[test]
    fn link_sql_matches_the_typescript() {
        let s = super::link_sql();
        assert!(s.contains("'{role}', coalesce(new.enrichment -> 'role', '{}') || jsonb_build_object('source', src, 'at', now())"));
        assert!(s.contains("new.email_status = 'valid' and coalesce(new.email_check ->> 'source', '') = 'reacher'"));
        assert_eq!(s.matches("insert into public.directory_changes").count(), 8);
    }
}
