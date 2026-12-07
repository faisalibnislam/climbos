-- Landing pages go live from the Mac app (docs/gaps-2026-12.md G34, owner's
-- answer 9): the Mac renders the approved version to static HTML with the
-- editor's own renderer and uploads it through the team's relay to R2, where
-- the relay serves it at /p/<workspace>/<page>, pages.climbos.app/<workspace>/<page>
-- or the team's own domain (a CNAME). Form posts queue on the relay; the
-- sending Mac pulls them and files each one with submit_landing_form, as a
-- form on the page always did. Partner tracking links (G35) redirect through
-- the relay's /l/<code> the same way, and their clicks are pulled alongside.
--
-- Approvals stay as they were: status = 'published' (published_data) is the
-- approved version. What's on the web is recorded separately (live_*), so the
-- page can say "approved, not on the web yet" and "changes not published yet".

alter table public.landing_pages
  -- Where visitors see it, and what was uploaded there.
  add column if not exists live_url text check (live_url is null or live_url ~ '^https?://'),
  -- <workspace>/<page> on the relay; kept until the relay confirms it took the page down.
  add column if not exists live_path text check (live_path is null or char_length(live_path) <= 120),
  add column if not exists live_at timestamptz,
  -- landing_page_live_hash() of the version uploaded.
  add column if not exists live_hash text check (live_hash is null or live_hash ~ '^[0-9a-f]{64}$'),
  add column if not exists live_error text check (char_length(live_error) <= 500);

-- The approved version's hash, in the same shape as landing_page_hash() of the
-- draft, so the two are equal when the draft is what was approved.
create or replace function public.landing_page_live_hash(p public.landing_pages)
returns text
language sql immutable set search_path = ''
as $$
  select case when p.published_data is null then null else encode(sha256(convert_to(jsonb_build_object(
    'data', p.published_data,
    'slug', p.slug,
    'seo', p.published_seo
  )::text, 'UTF8')), 'hex') end
$$;

-- Where the page stands: the draft's hash, the approved version's hash and what's on the web.
create or replace function public.landing_page_publish_state(page uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  p public.landing_pages;
begin
  select * into p from public.landing_pages where id = page;
  if p.id is null or not public.is_workspace_member(p.workspace_id) then
    raise exception 'Page not found.' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'draftHash', public.landing_page_hash(p),
    'approvedHash', public.landing_page_live_hash(p),
    'liveHash', p.live_hash,
    'liveUrl', p.live_url,
    'livePath', p.live_path,
    'liveAt', p.live_at,
    'liveError', p.live_error,
    'canApprove', public.is_team_admin()
  );
end;
$$;

-- Publish from the page itself: an Owner or Admin asks and approves in one
-- step (they may approve their own requests anyway). Others ask through
-- Approvals with request_page_publish(). Returns the approved version's hash.
create or replace function public.publish_page_now(page uuid)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  p public.landing_pages;
  appr uuid;
begin
  select * into p from public.landing_pages where id = page;
  if p.id is null or not public.is_workspace_member(p.workspace_id) then
    raise exception 'Page not found.' using errcode = 'P0002';
  end if;
  if not public.is_team_admin() then
    raise exception 'Only an Owner or Admin can publish straight away. Ask to publish instead.' using errcode = '42501';
  end if;
  if not (p.status = 'published' and public.landing_page_live_hash(p) = public.landing_page_hash(p)) then
    appr := public.request_page_publish(page);
    perform public.decide_approval(appr, true, 'Published from the page.');
    select * into p from public.landing_pages where id = page;
  end if;
  return public.landing_page_live_hash(p);
end;
$$;

-- The list's "Live" means on the web in the Mac app: on_web added.
drop function if exists public.landing_pages_overview(uuid, date);
create function public.landing_pages_overview(ws uuid, since date)
returns table (
  id uuid, slug text, title text, status public.page_status, theme_color text, publish_approval_id uuid,
  updated_at timestamptz, has_changes boolean, views integer, responses integer, on_web boolean
)
language sql stable security invoker set search_path = ''
as $$
  select p.id, p.slug, p.title, p.status, p.theme_color, p.publish_approval_id, p.updated_at,
    p.status = 'published' and (
      p.data is distinct from p.published_data
      or p.title is distinct from (p.published_seo ->> 'title')
      or p.seo_title is distinct from (p.published_seo ->> 'seo_title')
      or p.seo_description is distinct from (p.published_seo ->> 'seo_description')
      or p.theme_color is distinct from (p.published_seo ->> 'theme_color')
    ),
    coalesce((select sum(v.views) from public.page_views v where v.page_id = p.id and v.day >= since), 0)::integer,
    (select count(*) from public.page_submissions s where s.page_id = p.id and s.created_at >= since)::integer,
    p.live_path is not null
  from public.landing_pages p
  where p.workspace_id = ws
  order by p.updated_at desc
$$;

-- A team's own domain for its pages (one per workspace), set by an Owner or
-- Admin through the Mac (DNS checked on the Mac and again by the relay).
create table if not exists public.workspace_page_domains (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  host text not null unique check (host ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$' and char_length(host) <= 253),
  verified_at timestamptz,
  error text check (char_length(error) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.workspace_page_domains enable row level security;
drop policy if exists workspace_page_domains_select on public.workspace_page_domains;
create policy workspace_page_domains_select on public.workspace_page_domains for select to authenticated
  using (public.is_workspace_member(workspace_id));
revoke all on public.workspace_page_domains from anon, authenticated;
grant select on public.workspace_page_domains to authenticated;
grant all on public.workspace_page_domains to service_role;

-- A page deleted (or moved to the Trash) while on the web: the relay is told
-- to take it down by the next pull (pages_forms_pull), whichever Mac deleted it.
create table if not exists public.relay_page_removals (
  path text primary key check (char_length(path) <= 120),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.relay_page_removals enable row level security;
revoke all on public.relay_page_removals from anon, authenticated;
grant all on public.relay_page_removals to service_role;

create or replace function public.landing_pages_relay_removal()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.live_path is not null then
    insert into public.relay_page_removals (path, workspace_id) values (old.live_path, old.workspace_id)
    on conflict (path) do nothing;
  end if;
  return old;
end;
$$;
drop trigger if exists landing_pages_relay_removal on public.landing_pages;
create trigger landing_pages_relay_removal after delete on public.landing_pages
  for each row execute function public.landing_pages_relay_removal();

-- Same guard as before, and a page that is inserted (or restored from the
-- Trash) is never on the web until it's published again.
create or replace function public.landing_pages_guard()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.status := 'draft';
    new.published_data := null;
    new.published_seo := null;
    new.published_at := null;
    new.publish_approval_id := null;
    new.live_url := null;
    new.live_path := null;
    new.live_at := null;
    new.live_hash := null;
    new.live_error := null;
    return new;
  end if;
  if new.workspace_id <> old.workspace_id then
    raise exception 'Pages can''t move between workspaces.' using errcode = '23514';
  end if;
  new.updated_at := now();
  if old.publish_approval_id is not null
     and public.landing_page_hash(new) is distinct from public.landing_page_hash(old) then
    update public.approvals set status = 'expired', decided_at = now(),
      decision_note = coalesce(decision_note, 'The page changed after the request.')
    where id = old.publish_approval_id and status = 'pending';
    new.publish_approval_id := null;
  end if;
  return new;
end;
$$;

-- Partner links on the relay (G35): when the relay last had each link, and
-- links deleted here that the relay should forget.
alter table public.tracked_links
  add column if not exists relay_synced_at timestamptz,
  add column if not exists relay_error text check (char_length(relay_error) <= 500);

create table if not exists public.relay_link_removals (
  code text primary key check (code ~ '^[A-Za-z0-9_-]{4,32}$'),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.relay_link_removals enable row level security;
revoke all on public.relay_link_removals from anon, authenticated;
grant all on public.relay_link_removals to service_role;

create or replace function public.tracked_links_relay_removal()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.relay_synced_at is not null then
    insert into public.relay_link_removals (code, workspace_id) values (old.code, old.workspace_id)
    on conflict (code) do nothing;
  end if;
  return old;
end;
$$;
drop trigger if exists tracked_links_relay_removal on public.tracked_links;
create trigger tracked_links_relay_removal after delete on public.tracked_links
  for each row execute function public.tracked_links_relay_removal();

-- A destination changed: the relay needs it again.
create or replace function public.tracked_links_relay_stale()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.destination is distinct from old.destination or new.code is distinct from old.code then
    new.relay_synced_at := null;
  end if;
  return new;
end;
$$;
drop trigger if exists tracked_links_relay_stale on public.tracked_links;
create trigger tracked_links_relay_stale before update on public.tracked_links
  for each row execute function public.tracked_links_relay_stale();

revoke all on function public.landing_page_live_hash(public.landing_pages), public.landing_page_publish_state(uuid),
  public.publish_page_now(uuid), public.landing_pages_overview(uuid, date),
  public.tracked_links_relay_removal(), public.tracked_links_relay_stale(), public.landing_pages_relay_removal() from public, anon;
grant execute on function public.landing_page_publish_state(uuid), public.publish_page_now(uuid),
  public.landing_pages_overview(uuid, date) to authenticated, service_role;
grant execute on function public.landing_page_live_hash(public.landing_pages) to service_role;
