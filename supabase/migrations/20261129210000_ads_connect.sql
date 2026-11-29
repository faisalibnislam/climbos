-- Connecting ad accounts by OAuth (providers meta_ads and google_ads).
--
-- Tokens live in public.connections (sealed by the web app, as for every
-- other connection); ad_accounts rows link to them with connection_id. The
-- worker needs those tokens to pause a campaign, so a connection can't be
-- removed, and an account can't be unlinked, while a campaign on it is
-- approved (about to launch) or live. Paused and ended campaigns don't spend,
-- so they don't block a disconnect.
-- The guard skips connections whose workspace is being deleted.

create function public.ad_connection_in_use(conn uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.ad_accounts a
    join public.ad_campaign_drafts d on d.ad_account_id = a.id
    where a.connection_id = conn and d.status in ('approved', 'live')
  )
$$;

create function public.connections_ads_guard()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.provider in ('meta_ads', 'google_ads')
     and exists (select 1 from public.workspaces w where w.id = old.workspace_id)
     and public.ad_connection_in_use(old.id) then
    raise exception 'Pause or end live ad campaigns on this connection before disconnecting it.' using errcode = '23514';
  end if;
  return old;
end;
$$;
create trigger connections_ads_guard before delete on public.connections
  for each row execute function public.connections_ads_guard();

create function public.ad_accounts_connection_guard()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.connection_id is not null and new.connection_id is null
     and exists (
       select 1 from public.ad_campaign_drafts d where d.ad_account_id = old.id and d.status in ('approved', 'live')
     ) then
    raise exception 'Pause or end live ad campaigns on this account before unlinking it.' using errcode = '23514';
  end if;
  return new;
end;
$$;
-- Named to run after ad_accounts_a_links.
create trigger ad_accounts_b_connection before update of connection_id on public.ad_accounts
  for each row execute function public.ad_accounts_connection_guard();

revoke all on function public.ad_connection_in_use(uuid), public.connections_ads_guard(), public.ad_accounts_connection_guard() from public, anon, authenticated;
grant execute on function public.ad_connection_in_use(uuid) to service_role;
