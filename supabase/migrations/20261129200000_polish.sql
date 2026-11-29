-- Product polish: workspace search (the ⌘K palette), the agency dashboard's
-- per-workspace numbers, and the customer's own sending domain.

-- ---------------------------------------------------------------------------
-- Search
-- ---------------------------------------------------------------------------

-- Searches the things people name across one workspace. SECURITY DEFINER so a
-- single call can read every table; the membership check below stands in for
-- row-level security (every table searched is readable by any member). Plain
-- ILIKE with a few rows per kind: workspaces hold thousands of rows, not
-- millions, and pg_trgm isn't needed at that size.
create function public.search_workspace(ws uuid, q text, per_kind integer default 5)
returns table (kind text, id uuid, title text, subtitle text, parent_id uuid, rank integer)
language plpgsql stable security definer set search_path = ''
as $$
declare
  term text := btrim(coalesce(q, ''));
  pat text;
  pre text;
  n integer := least(greatest(coalesce(per_kind, 5), 1), 20);
begin
  if not public.is_workspace_member(ws) then
    return;
  end if;
  if char_length(term) < 1 or char_length(term) > 100 then
    return;
  end if;
  -- Treat %, _ and \ in what was typed as plain characters.
  term := replace(replace(replace(term, '\', '\\'), '%', '\%'), '_', '\_');
  pat := '%' || term || '%';
  pre := term || '%';

  return query
  (select 'company'::text, c.id, c.name, coalesce(c.domain, c.city, c.category), null::uuid,
          case when c.name ilike pre then 0 else 1 end
     from public.companies c
    where c.workspace_id = ws and (c.name ilike pat or c.domain ilike pat or c.email ilike pat)
    order by 6, c.updated_at desc limit n)
  union all
  (select 'contact', p.id, coalesce(nullif(p.full_name, ''), p.email, 'Unnamed contact'), coalesce(p.email, p.role), p.company_id,
          case when p.full_name ilike pre or p.email ilike pre then 0 else 1 end
     from public.contacts p
    where p.workspace_id = ws and (p.full_name ilike pat or p.email ilike pat or p.role ilike pat)
    order by 6, p.updated_at desc limit n)
  union all
  (select 'deal', d.id, d.title, d.stage::text, d.company_id,
          case when d.title ilike pre then 0 else 1 end
     from public.deals d
    where d.workspace_id = ws and d.title ilike pat
    order by 6, d.updated_at desc limit n)
  union all
  (select 'partner', r.id, r.name, coalesce(r.niche, r.email, r.kind::text), null::uuid,
          case when r.name ilike pre then 0 else 1 end
     from public.partners r
    where r.workspace_id = ws and (r.name ilike pat or r.email ilike pat or r.niche ilike pat)
    order by 6, r.updated_at desc limit n)
  union all
  (select 'journey', j.id, j.name, j.status::text, null::uuid,
          case when j.name ilike pre then 0 else 1 end
     from public.journeys j
    where j.workspace_id = ws and j.name ilike pat
    order by 6, j.updated_at desc limit n)
  union all
  (select 'content', i.id, i.title, i.status::text, null::uuid,
          case when i.title ilike pre then 0 else 1 end
     from public.content_items i
    where i.workspace_id = ws and i.title ilike pat
    order by 6, i.updated_at desc limit n)
  union all
  (select 'page', l.id, l.title, '/' || l.slug, null::uuid,
          case when l.title ilike pre or l.slug ilike pre then 0 else 1 end
     from public.landing_pages l
    where l.workspace_id = ws and (l.title ilike pat or l.slug ilike pat)
    order by 6, l.updated_at desc limit n)
  union all
  (select 'experiment', e.id, e.name, e.metric_name, null::uuid,
          case when e.name ilike pre then 0 else 1 end
     from public.experiments e
    where e.workspace_id = ws and (e.name ilike pat or e.hypothesis ilike pat)
    order by 6, e.updated_at desc limit n)
  union all
  (select 'plan_item', t.id, t.title, t.module, null::uuid,
          case when t.title ilike pre then 0 else 1 end
     from public.plan_items t
    where t.workspace_id = ws and t.title ilike pat
    order by 6, t.rank limit n);
end;
$$;

-- ---------------------------------------------------------------------------
-- Agency dashboard
-- ---------------------------------------------------------------------------

-- Key numbers for every workspace the signed-in user belongs to: website
-- sessions and new contacts over the last 30 days, and pending approvals.
create function public.my_workspace_summaries()
returns table (workspace_id uuid, visits_30d numeric, leads_30d integer, pending_approvals integer)
language sql stable security definer set search_path = ''
as $$
  select m.workspace_id,
         coalesce((select sum(f.value) from public.daily_facts f
                    where f.workspace_id = m.workspace_id and f.metric = 'sessions' and f.dimension = ''
                      and f.date > current_date - 30), 0),
         (select count(*)::integer from public.contacts c
           where c.workspace_id = m.workspace_id and c.created_at > now() - interval '30 days'),
         (select count(*)::integer from public.approvals a
           where a.workspace_id = m.workspace_id and a.status = 'pending')
    from public.workspace_members m
   where m.user_id = (select auth.uid())
$$;

-- ---------------------------------------------------------------------------
-- Own sending domain
-- ---------------------------------------------------------------------------

-- A domain the customer verifies with the email provider (Resend) so journeys
-- send from their own address instead of the shared Climbos domain. Members
-- can read it; editors add or remove it and choose the address's local part.
-- Only the server (service role) records the provider's id, status and DNS
-- records, after asking the provider, so nobody can mark a domain verified by
-- writing to the table.
create table public.sending_domains (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  domain text not null check (
    char_length(domain) between 4 and 253
    and domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'
  ),
  from_local text not null default 'hello' check (from_local ~ '^[a-z0-9]([a-z0-9._+-]{0,62}[a-z0-9])?$'),
  provider text not null default 'resend' check (provider in ('resend')),
  provider_id text check (provider_id is null or char_length(provider_id) between 1 and 200),
  status text not null default 'not_started'
    check (status in ('not_started', 'pending', 'verified', 'failed', 'temporary_failure')),
  -- The DNS records the provider asks for: [{ record, name, type, value, priority?, status? }].
  records jsonb not null default '[]' check (jsonb_typeof(records) = 'array' and octet_length(records::text) <= 20000),
  last_checked_at timestamptz,
  verified_at timestamptz,
  created_by uuid references auth.users (id) default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, domain),
  check ((status = 'verified') = (verified_at is not null))
);
create index sending_domains_workspace_idx on public.sending_domains (workspace_id, status);

alter table public.sending_domains enable row level security;

create policy sending_domains_select on public.sending_domains for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy sending_domains_insert on public.sending_domains for insert to authenticated
  with check (public.can_edit_workspace(workspace_id));
create policy sending_domains_update on public.sending_domains for update to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));
create policy sending_domains_delete on public.sending_domains for delete to authenticated
  using (public.can_edit_workspace(workspace_id));

-- Lowercases the domain, stops it moving workspaces, keeps updated_at and
-- writes the audit log.
create function public.sending_domains_guard()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.domain := lower(btrim(new.domain));
    new.from_local := lower(btrim(new.from_local));
    perform public.write_audit(new.workspace_id, 'sending_domain.added', 'sending_domain', new.id::text, jsonb_build_object('domain', new.domain));
    return new;
  end if;
  if tg_op = 'DELETE' then
    -- Skipped when the whole workspace is being deleted.
    if exists (select 1 from public.workspaces w where w.id = old.workspace_id) then
      perform public.write_audit(old.workspace_id, 'sending_domain.removed', 'sending_domain', old.id::text, jsonb_build_object('domain', old.domain));
    end if;
    return old;
  end if;
  if new.workspace_id <> old.workspace_id or new.domain <> old.domain then
    raise exception 'A sending domain can''t be moved or renamed; remove it and add the new one.' using errcode = '42501';
  end if;
  new.from_local := lower(btrim(new.from_local));
  new.updated_at := now();
  if new.status is distinct from old.status then
    perform public.write_audit(new.workspace_id, 'sending_domain.status', 'sending_domain', new.id::text,
      jsonb_build_object('domain', new.domain, 'from', old.status, 'to', new.status));
  end if;
  return new;
end;
$$;

create trigger sending_domains_guard before insert or update or delete on public.sending_domains
  for each row execute function public.sending_domains_guard();

-- The verified From address for a workspace (local@domain), or null to use the
-- shared domain. The send runner calls this with the service role.
create function public.workspace_from_address(ws uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select d.from_local || '@' || d.domain
    from public.sending_domains d
   where d.workspace_id = ws and d.status = 'verified'
   order by d.verified_at desc
   limit 1
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.sending_domains from anon, authenticated;
revoke all on function public.search_workspace(uuid, text, integer), public.my_workspace_summaries(),
  public.sending_domains_guard(), public.workspace_from_address(uuid) from public, anon, authenticated;

grant all on public.sending_domains to service_role;
grant select, delete on public.sending_domains to authenticated;
grant insert (workspace_id, domain, from_local) on public.sending_domains to authenticated;
grant update (from_local) on public.sending_domains to authenticated;

grant execute on function public.search_workspace(uuid, text, integer), public.my_workspace_summaries() to authenticated, service_role;
grant execute on function public.workspace_from_address(uuid) to service_role;
