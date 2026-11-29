-- Module 12, "Customer insights": what customers say (feedback) and what they
-- do (segments and cohorts from store orders).
--
-- feedback: reviews, survey answers, support messages, social posts and notes,
-- added by hand, pasted or uploaded as CSV, and later collected by the worker
-- (Obsei) or Livoform. Sentiment (-1…1) and theme keys are worked out by
-- @climbos/insights in the app and stored so other modules can filter on them.
--
-- customer_snapshots: the RFM segments and cohort table computed from a
-- store connection's last 12 months of orders, one row per connection, so the
-- page doesn't pull orders on every visit. Deleted with the connection.

create table public.feedback (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  source text not null default 'manual' check (source in ('review', 'survey', 'support', 'social', 'manual', 'livoform')),
  contact_id uuid references public.contacts (id) on delete set null,
  author text check (author is null or char_length(author) between 1 and 200),
  -- Stars on a 1–5 scale (0 allowed for "no stars"); other scales are converted before saving.
  rating numeric(2, 1) check (rating is null or rating between 0 and 5),
  text text not null check (char_length(btrim(text)) between 1 and 10000),
  language text not null default 'en' check (language ~ '^[a-z]{2,3}(-[a-z0-9]{2,8})?$'),
  -- When the customer gave the feedback (not when it was added).
  created_at timestamptz not null default now(),
  sentiment numeric(5, 4) check (sentiment is null or sentiment between -1 and 1),
  themes text[] not null default '{}' check (cardinality(themes) <= 20),
  -- The source's own id, so importing the same rows twice doesn't duplicate them.
  external_id text check (external_id is null or char_length(external_id) between 1 and 200),
  added_by uuid references auth.users (id),
  inserted_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, source, external_id)
);
create index feedback_workspace_idx on public.feedback (workspace_id, created_at desc);
create index feedback_themes_idx on public.feedback using gin (themes);
create index feedback_contact_idx on public.feedback (contact_id) where contact_id is not null;

create table public.customer_snapshots (
  connection_id uuid primary key references public.connections (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  computed_at timestamptz not null default now(),
  orders integer not null check (orders >= 0),
  customers integer not null check (customers >= 0),
  currency text check (currency is null or currency ~ '^[A-Z]{3}$'),
  -- { asOf, since, segments, cohorts, topCustomers, skipped, partial }; see apps/web/src/lib/insights.ts.
  data jsonb not null check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 2000000),
  computed_by uuid references auth.users (id)
);
create index customer_snapshots_workspace_idx on public.customer_snapshots (workspace_id);

alter table public.feedback enable row level security;
alter table public.customer_snapshots enable row level security;

create policy feedback_select on public.feedback for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy feedback_insert on public.feedback for insert to authenticated
  with check (public.can_edit_workspace(workspace_id));
create policy feedback_update on public.feedback for update to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));
create policy feedback_delete on public.feedback for delete to authenticated
  using (public.can_edit_workspace(workspace_id));

create policy customer_snapshots_select on public.customer_snapshots for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy customer_snapshots_insert on public.customer_snapshots for insert to authenticated
  with check (public.can_edit_workspace(workspace_id));
create policy customer_snapshots_update on public.customer_snapshots for update to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));
create policy customer_snapshots_delete on public.customer_snapshots for delete to authenticated
  using (public.can_edit_workspace(workspace_id));

-- Keeps feedback inside its workspace and stamps who added it.
create function public.feedback_guard()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.contact_id is not null
     and not exists (select 1 from public.contacts c where c.id = new.contact_id and c.workspace_id = new.workspace_id) then
    raise exception 'That contact belongs to another workspace.' using errcode = '23514';
  end if;
  if new.created_at > now() + interval '1 day' or new.created_at < timestamptz '2000-01-01' then
    raise exception 'Feedback dates must be between 2000 and today.' using errcode = '23514';
  end if;
  if tg_op = 'INSERT' then
    new.added_by := auth.uid();
    new.inserted_at := now();
  else
    if new.workspace_id <> old.workspace_id or new.id <> old.id then
      raise exception 'Feedback can''t move between workspaces.' using errcode = '23514';
    end if;
    new.added_by := old.added_by;
    new.inserted_at := old.inserted_at;
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger feedback_guard before insert or update on public.feedback
  for each row execute function public.feedback_guard();

create function public.feedback_deleted()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.write_audit(old.workspace_id, 'feedback.deleted', 'feedback', old.id::text, jsonb_build_object('source', old.source));
  return old;
end;
$$;
create trigger feedback_deleted after delete on public.feedback
  for each row execute function public.feedback_deleted();

-- A snapshot must belong to a commerce connection in the same workspace.
create function public.customer_snapshots_guard()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.connections c where c.id = new.connection_id and c.workspace_id = new.workspace_id) then
    raise exception 'That connection belongs to another workspace.' using errcode = '23514';
  end if;
  new.computed_by := auth.uid();
  return new;
end;
$$;
create trigger customer_snapshots_guard before insert or update on public.customer_snapshots
  for each row execute function public.customer_snapshots_guard();

-- Adds up to 2,000 feedback rows in one go: [{source, text, rating?, author?, contact_id?,
-- language?, created_at?, sentiment?, themes?, external_id?}]. Rows whose
-- (source, external_id) is already there are skipped. Returns how many were added.
create function public.import_feedback(ws uuid, rows jsonb)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can add feedback.' using errcode = '42501';
  end if;
  if jsonb_typeof(rows) <> 'array' or jsonb_array_length(rows) > 2000 then
    raise exception 'Send between 1 and 2,000 rows at a time.' using errcode = '22023';
  end if;
  insert into public.feedback (workspace_id, source, contact_id, author, rating, text, language, created_at, sentiment, themes, external_id)
  select ws, coalesce(r.source, 'manual'), r.contact_id, nullif(btrim(r.author), ''), r.rating, r.text, coalesce(r.language, 'en'),
         coalesce(r.created_at, now()), r.sentiment, coalesce(r.themes, '{}'), nullif(btrim(r.external_id), '')
  from jsonb_to_recordset(rows) as r(source text, contact_id uuid, author text, rating numeric, text text, language text,
                                     created_at timestamptz, sentiment numeric, themes text[], external_id text)
  on conflict (workspace_id, source, external_id) do nothing;
  get diagnostics n = row_count;
  if n > 0 then
    perform public.write_audit(ws, 'feedback.imported', 'workspace', ws::text, jsonb_build_object('rows', n));
  end if;
  return n;
end;
$$;

-- Writes recomputed sentiment and theme keys back: [{id, sentiment, themes}].
-- Only rows in the workspace that changed are touched. Returns how many changed.
create function public.set_feedback_analysis(ws uuid, rows jsonb)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can update feedback.' using errcode = '42501';
  end if;
  if jsonb_typeof(rows) <> 'array' or jsonb_array_length(rows) > 10000 then
    raise exception 'Send up to 10,000 rows at a time.' using errcode = '22023';
  end if;
  update public.feedback f
     set sentiment = r.sentiment, themes = coalesce(r.themes, '{}')
    from jsonb_to_recordset(rows) as r(id uuid, sentiment numeric, themes text[])
   where f.id = r.id and f.workspace_id = ws
     and (f.sentiment is distinct from r.sentiment or f.themes is distinct from coalesce(r.themes, '{}'));
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on public.feedback, public.customer_snapshots from anon, authenticated;
revoke all on function public.feedback_guard(), public.feedback_deleted(), public.customer_snapshots_guard(),
  public.import_feedback(uuid, jsonb), public.set_feedback_analysis(uuid, jsonb) from public, anon, authenticated;

grant all on public.feedback, public.customer_snapshots to service_role;
grant execute on function public.import_feedback(uuid, jsonb), public.set_feedback_analysis(uuid, jsonb) to service_role;

grant select, delete on public.feedback to authenticated;
grant insert (workspace_id, source, contact_id, author, rating, text, language, created_at, sentiment, themes, external_id)
  on public.feedback to authenticated;
grant update (source, contact_id, author, rating, text, language, created_at, sentiment, themes)
  on public.feedback to authenticated;
grant select, delete on public.customer_snapshots to authenticated;
grant insert (connection_id, workspace_id, computed_at, orders, customers, currency, data) on public.customer_snapshots to authenticated;
grant update (connection_id, workspace_id, computed_at, orders, customers, currency, data) on public.customer_snapshots to authenticated;
grant execute on function public.import_feedback(uuid, jsonb), public.set_feedback_analysis(uuid, jsonb) to authenticated;
