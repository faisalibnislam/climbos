-- Real visitors' Core Web Vitals and Common Crawl (plan stage 2c, items 6 and 7).
--
-- 1. public.site_metrics: what climbOS read about a website, one row per
--    workspace, site, source and day. It is both the day's cache (a site read
--    today isn't read again) and the history trends are drawn from. Sources:
--      crux         the Chrome UX Report (p75 LCP, INP, CLS, FCP, TTFB with
--                   the good / needs improvement / poor shares, phone and
--                   desktop, origin and key pages, the 25-week trend)
--      commoncrawl  Common Crawl's web graph rank (harmonic centrality)
--    The web app and the worker write it with the service role; members read
--    their workspace's rows. Rows are kept per workspace so one workspace
--    never sees which sites another looks at.
-- 2. public.seo_competitors: up to five competitor sites a workspace compares
--    itself with in the SEO pages. Members read them, owners and editors
--    add and remove them.
-- 3. Platform settings, one switch per source: source_chrome_ux_report and
--    source_common_crawl (the archived copy of a site enrichment falls back
--    to), default on; source_common_crawl_ranks (Common Crawl's link rank
--    file), default off. Ranks need a 2.5 GB download kept as a 1.2 GB index
--    on each Mac, so they're an Owner or Admin's explicit choice in Admin ›
--    Settings, which downloads the file and turns this switch on; nothing
--    else ever starts that download.

create table public.site_metrics (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  domain text not null check (char_length(domain) between 3 and 253 and domain ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  source text not null check (source in ('crux', 'commoncrawl')),
  day date not null default current_date,
  data jsonb not null check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 64000),
  checked_at timestamptz not null default now(),
  unique (workspace_id, domain, source, day)
);
create index site_metrics_latest_idx on public.site_metrics (workspace_id, domain, source, day desc);

alter table public.site_metrics enable row level security;
create policy site_metrics_select on public.site_metrics for select to authenticated
  using (public.is_workspace_member(workspace_id));
revoke all on public.site_metrics from anon, authenticated;
grant select on public.site_metrics to authenticated;
grant all on public.site_metrics to service_role;

create table public.seo_competitors (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  domain text not null check (char_length(domain) between 3 and 253 and domain ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  primary key (workspace_id, domain)
);
create index seo_competitors_created_by_idx on public.seo_competitors (created_by);

alter table public.seo_competitors enable row level security;
create policy seo_competitors_select on public.seo_competitors for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy seo_competitors_insert on public.seo_competitors for insert to authenticated
  with check (public.can_edit_workspace(workspace_id));
create policy seo_competitors_delete on public.seo_competitors for delete to authenticated
  using (public.can_edit_workspace(workspace_id));
revoke all on public.seo_competitors from anon, authenticated;
grant select, insert, delete on public.seo_competitors to authenticated;
grant all on public.seo_competitors to service_role;

-- At most five competitors a workspace.
create function public.seo_competitors_cap()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if (select count(*) from public.seo_competitors c where c.workspace_id = new.workspace_id) >= 5 then
    raise exception 'A workspace compares itself with at most five competitors.' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
create trigger seo_competitors_cap before insert on public.seo_competitors
  for each row execute function public.seo_competitors_cap();

insert into public.platform_settings (key, value) values
  ('source_chrome_ux_report', 'true'::jsonb),
  ('source_common_crawl', 'true'::jsonb),
  ('source_common_crawl_ranks', 'false'::jsonb)
on conflict (key) do nothing;
