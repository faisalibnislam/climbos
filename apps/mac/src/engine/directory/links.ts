import type { PGlite, Transaction } from "@electric-sql/pglite";
import { SHARED_CONTACT_FIELDS } from "./model";

// Workspace contacts stay linked to the merged record they were added from
// (docs/Plan.md 10.17). The link is what public.directory_add_to_leads()
// already writes: contacts.source = { kind: 'directory', person_id, ... },
// plus record_key (the person's stable key, the same on every Mac), which the
// engine adds after the add.
//
//   Directory -> workspace: when merged records change (an import, an edit,
//   an enrichment finding), propagate() copies the shared fields (name,
//   title, phone, LinkedIn, email status, job start date) into every linked contact whose
//   field still comes from the directory (contacts.enrichment.<field>.source
//   = 'directory') or is empty.
//
//   Workspace -> directory: a trigger turns a change to a shared field of a
//   linked contact into a change row (source 'workspace', or the enrichment
//   source that set it), marks the contact's field as the workspace's own,
//   and the engine folds it into the merged record like any other change.
//   It doesn't fire for changes arriving from teammates (sync applies them
//   with triggers off: their Mac already wrote the change row) or for
//   propagate()'s own updates.
//
// Pipeline stage, outreach history, consent and anything else on the contact
// stays in the workspace.

const fieldBlocks = SHARED_CONTACT_FIELDS.map(
  ([col, field]) => `
  if new.${col} is distinct from old.${col} then
    src := coalesce(nullif(new.enrichment -> '${col}' ->> 'source', 'directory'), 'workspace');
    if (new.enrichment -> '${col}') is not distinct from (old.enrichment -> '${col}') then src := 'workspace'; end if;
    insert into public.directory_changes (record_type, record_key, person_id, kind, field, value, source, confidence, verified, made_by, workspace_id, detail)
    values ('person', k, pid, 'edit', '${field}', coalesce(new.${col}::text, ''), src,
      1,
      ${field === "email_status" ? "new.email_status = 'valid' and coalesce(new.email_check ->> 'source', '') = 'reacher'" : "false"},
      uid, new.workspace_id, jsonb_build_object('contact_id', new.id));
    new.enrichment := jsonb_set(coalesce(new.enrichment, '{}'), '{${col}}', coalesce(new.enrichment -> '${col}', '{}') || jsonb_build_object('source', src, 'at', now()));
  end if;`,
).join("");

export const LINK_SQL = `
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
  ${fieldBlocks}
  return new;
end;
$$;

drop trigger if exists climbos_directory_contact_fix on public.contacts;
create trigger climbos_directory_contact_fix before update on public.contacts
  for each row execute function climbos_local.directory_contact_fix();
`;

export type MergedPerson = {
  id: number;
  email: string | null;
  linkedin_url: string | null;
  full_name: string | null;
  first_name: string | null;
  last_name: string | null;
  title: string | null;
  phone: string | null;
  email_status: string;
  job_start_date?: string | null;
};

/** Ids (as text) of merged people with linked contacts, among `ids`. */
export async function linkedIds(db: PGlite | Transaction, ids: readonly number[]): Promise<number[]> {
  if (!ids.length) return [];
  const r = await db.query<{ id: string }>(
    "select distinct source ->> 'person_id' as id from public.contacts where source ->> 'kind' = 'directory' and source ->> 'person_id' = any($1::text[])",
    [ids.map(String)],
  );
  return r.rows.map((x) => Number(x.id));
}

/** Every merged person id with a linked contact (for a full rebuild). */
export async function allLinkedIds(db: PGlite): Promise<number[]> {
  const r = await db.query<{ id: string }>("select distinct source ->> 'person_id' as id from public.contacts where source ->> 'kind' = 'directory' and source ? 'person_id'");
  return r.rows.map((x) => Number(x.id)).filter(Number.isSafeInteger);
}

/** Copies merged values into linked contacts whose fields still come from the directory. Returns contacts updated. */
export async function propagate(db: PGlite, people: readonly MergedPerson[], at = new Date().toISOString()): Promise<number> {
  if (!people.length) return 0;
  const sets = SHARED_CONTACT_FIELDS.map(([col, field]) => {
    const v = col === "phone" ? `left(r.${field}, 60)` : col === "role" ? `left(r.${field}, 120)` : `r.${field}`;
    return `${col} = case when ${fromDirectory(col)} then ${v} else c.${col} end`;
  });
  const enrichment = SHARED_CONTACT_FIELDS.map(
    ([col, field]) =>
      `case when ${fromDirectory(col)} and r.${field} is not null then jsonb_build_object('${col}', coalesce(c.enrichment -> '${col}', '{}') || jsonb_build_object('source', 'directory', 'at', $2::text)) else '{}'::jsonb end`,
  ).join(" || ");
  const changed = SHARED_CONTACT_FIELDS.map(([col, field]) => `(${fromDirectory(col)} and c.${col} is distinct from ${col === "phone" ? `left(r.${field}, 60)` : col === "role" ? `left(r.${field}, 120)` : `r.${field}`})`).join(" or ");
  let n = 0;
  await db.transaction(async (tx) => {
    await tx.query("select set_config('climbos.directory_propagating', '1', true)");
    for (let i = 0; i < people.length; i += 2000) {
      const part = people.slice(i, i + 2000).map((p) => ({ ...p, id: String(p.id), email_status: p.email_status ?? "unverified" }));
      const r = await tx.query(
        `update public.contacts c set ${sets.join(", ")}, enrichment = coalesce(c.enrichment, '{}') || ${enrichment}, updated_at = now()
         from jsonb_to_recordset($1::jsonb) as r(id text, full_name text, first_name text, last_name text, title text, phone text, linkedin_url text, email_status text, job_start_date text)
         where c.source ->> 'kind' = 'directory' and c.source ->> 'person_id' = r.id and (${changed})`,
        [JSON.stringify(part), at],
      );
      n += r.affectedRows ?? 0;
    }
  });
  return n;
}

/** A contact's field still comes from the directory: marked so, or empty and never set by the workspace. */
function fromDirectory(col: string): string {
  return `(coalesce(c.enrichment -> '${col}' ->> 'source', case when c.${col} is null then 'directory' end) = 'directory')`;
}

/** Points links from people merged away to the record they were merged into. */
export async function rewire(db: PGlite, moves: readonly { from: number; to: number; key: string | null }[]): Promise<number> {
  if (!moves.length) return 0;
  let n = 0;
  await db.transaction(async (tx) => {
    await tx.query("select set_config('climbos.directory_propagating', '1', true)");
    const r = await tx.query(
      // origin_key / origin_id: the record the contact was added from, kept through every merge, so an undone merge
      // can send it back there (merged.ts relink()).
      `update public.contacts c set source = c.source || jsonb_strip_nulls(jsonb_build_object('person_id', m.to_id, 'record_key', m.key, 'merged_from', m.from_id,
         'origin_key', coalesce(c.source ->> 'origin_key', c.source ->> 'record_key'), 'origin_id', coalesce(c.source ->> 'origin_id', m.from_id::text)))
       from jsonb_to_recordset($1::jsonb) as m(from_id bigint, to_id bigint, key text)
       where c.source ->> 'kind' = 'directory' and c.source ->> 'person_id' = m.from_id::text`,
      [JSON.stringify(moves.map((m) => ({ from_id: m.from, to_id: m.to, key: m.key })))],
    );
    n = r.affectedRows ?? 0;
  });
  return n;
}

/** After directory_add_to_leads(): records each new contact's stable key in its link. */
export async function stampKeys(db: PGlite, ws: string, people: readonly { id: number; key: string }[]): Promise<void> {
  if (!people.length) return;
  await db.transaction(async (tx) => {
    await tx.query("select set_config('climbos.directory_propagating', '1', true)");
    await tx.query(
      // The shared fields it got from the directory are marked as such, so later fixes keep flowing in.
      `update public.contacts c set source = c.source || jsonb_build_object('record_key', p.key),
         enrichment = ${SHARED_CONTACT_FIELDS.map(([col]) => `case when c.${col} is not null then jsonb_build_object('${col}', jsonb_build_object('source', 'directory', 'at', now())) else '{}'::jsonb end`).join(" || ")} || coalesce(c.enrichment, '{}')
       from jsonb_to_recordset($2::jsonb) as p(id text, key text)
       where c.workspace_id = $1 and c.source ->> 'kind' = 'directory' and c.source ->> 'person_id' = p.id and (c.source ->> 'record_key') is distinct from p.key`,
      [ws, JSON.stringify(people.map((p) => ({ id: String(p.id), key: p.key })))],
    );
  });
}
