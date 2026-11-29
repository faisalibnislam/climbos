-- One-click store connections (Shopify, Stripe and WooCommerce through their
-- own approval pages) and the provider webhooks that follow them. Customers
-- never paste a key: the app trades an approval for a token and seals it.
--
-- commerce_link_requests: a WooCommerce approval in progress. The store posts
-- the new keys to our callback from its own server, with no climbOS session,
-- so the request is found by the hash of a random single-use token (the
-- user_id we gave WooCommerce). Rows expire after 30 minutes.
--
-- Service-role functions (called by webhooks and that callback after their
-- signature or token checks):
--   complete_woocommerce_link  save the sealed keys for a pending request
--   revoke_provider_connections  a store removed the app: keep the row, drop the secret
--   shopify_shop_redact / shopify_customers_redact / shopify_data_request:
--     Shopify's mandatory privacy webhooks.

create table public.commerce_link_requests (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  provider text not null check (provider in ('woocommerce')),
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  site_url text not null check (site_url ~ '^https://[^\s/?#]+(/[^\s?#]*)?$' and char_length(site_url) <= 300),
  created_by uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '30 minutes',
  completed_at timestamptz,
  connection_id uuid references public.connections (id) on delete set null
);
create index commerce_link_requests_workspace_idx on public.commerce_link_requests (workspace_id);

alter table public.commerce_link_requests enable row level security;
-- No policies: only the functions below and the service role touch it.

-- Starts a WooCommerce approval. Editors only. Clears the workspace's stale requests.
create function public.begin_commerce_link(ws uuid, provider_in text, site_url_in text, token_hash_in text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  rid uuid;
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can connect services.' using errcode = '42501';
  end if;
  delete from public.commerce_link_requests where workspace_id = ws and (expires_at < now() or completed_at is not null);
  if (select count(*) from public.commerce_link_requests where workspace_id = ws) >= 20 then
    raise exception 'Too many connections in progress. Try again in half an hour.' using errcode = '54000';
  end if;
  insert into public.commerce_link_requests (workspace_id, provider, token_hash, site_url, created_by)
  values (ws, provider_in, token_hash_in, site_url_in, (select auth.uid()))
  returning id into rid;
  return rid;
end;
$$;

-- Where a request stands, for the browser coming back from the store: pending, connected or expired.
create function public.commerce_link_status(token_hash_in text)
returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  r public.commerce_link_requests;
begin
  select * into r from public.commerce_link_requests where token_hash = token_hash_in;
  if r.id is null or not public.can_edit_workspace(r.workspace_id) then
    return 'expired';
  end if;
  if r.completed_at is not null then
    return 'connected';
  end if;
  return case when r.expires_at < now() then 'expired' else 'pending' end;
end;
$$;

-- Saves the keys a store posted for a pending request (service role). Returns
-- the connection id, or null when the token is unknown, used or expired.
create function public.complete_woocommerce_link(token_hash_in text, external_id_in text, label text, secret text, settings_in jsonb)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  r public.commerce_link_requests;
  cid uuid;
begin
  select * into r from public.commerce_link_requests
  where token_hash = token_hash_in and provider = 'woocommerce' and completed_at is null and expires_at >= now()
  for update;
  if r.id is null then
    return null;
  end if;
  -- The person who started it must still be able to edit the workspace.
  if coalesce((select m.role in ('owner', 'editor') from public.workspace_members m where m.workspace_id = r.workspace_id and m.user_id = r.created_by), false) is not true then
    return null;
  end if;
  insert into public.connections (workspace_id, provider, external_id, account_label, scopes, secret_ciphertext, settings, connected_by, status)
  values (r.workspace_id, 'woocommerce', external_id_in, label, '{read}', secret,
          coalesce(settings_in, '{}') || jsonb_build_object('siteUrl', r.site_url), r.created_by, 'connected')
  on conflict (workspace_id, provider, external_id) do update set
    account_label = excluded.account_label, scopes = excluded.scopes, secret_ciphertext = excluded.secret_ciphertext,
    settings = public.connections.settings || excluded.settings, status = 'connected', last_error = null, updated_at = now()
  returning id into cid;
  update public.commerce_link_requests set completed_at = now(), connection_id = cid where id = r.id;
  insert into public.audit_log (workspace_id, actor_id, action, target_type, target_id, details)
  values (r.workspace_id, r.created_by, 'connection.saved', 'connection', cid::text, jsonb_build_object('provider', 'woocommerce', 'account', label));
  return cid;
end;
$$;

-- A provider says its app was removed (Shopify app/uninstalled, Stripe
-- deauthorized): every matching connection keeps its synced numbers but loses
-- its secret and shows as needing a reconnect. Service role. Returns the count.
create function public.revoke_provider_connections(provider_in text, external_id_in text, reason text)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  c record;
  n integer := 0;
begin
  for c in
    update public.connections set status = 'revoked', secret_ciphertext = null, last_error = left(reason, 300), updated_at = now()
    where provider = provider_in and external_id = external_id_in and status <> 'revoked'
    returning id, workspace_id
  loop
    insert into public.audit_log (workspace_id, actor_id, action, target_type, target_id, details)
    values (c.workspace_id, null, 'connection.revoked', 'connection', c.id::text, jsonb_build_object('provider', provider_in, 'by', 'provider'));
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- Shopify shop/redact (48 hours after uninstall): delete the store's
-- connections (their customer snapshots go with them) and, where no other
-- Shopify store remains in that workspace, the Shopify daily numbers.
create function public.shopify_shop_redact(shop text)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  c record;
  n integer := 0;
begin
  for c in delete from public.connections where provider = 'shopify' and external_id = shop returning id, workspace_id loop
    if not exists (select 1 from public.connections where workspace_id = c.workspace_id and provider = 'shopify') then
      delete from public.daily_facts where workspace_id = c.workspace_id and source = 'shopify';
    end if;
    insert into public.audit_log (workspace_id, actor_id, action, target_type, target_id, details)
    values (c.workspace_id, null, 'connection.redacted', 'connection', c.id::text, jsonb_build_object('provider', 'shopify', 'shop', shop));
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- Shopify customers/redact: the only per-customer data kept from a store is
-- in its customer snapshot (top customers by email), so the snapshot is
-- dropped; "Build segments" makes a new one without that customer.
create function public.shopify_customers_redact(shop text)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  delete from public.customer_snapshots s using public.connections c
  where s.connection_id = c.id and c.provider = 'shopify' and c.external_id = shop;
  get diagnostics n = row_count;
  insert into public.audit_log (workspace_id, actor_id, action, target_type, target_id, details)
  select c.workspace_id, null, 'shopify.customer_redacted', 'connection', c.id::text, jsonb_build_object('shop', shop)
  from public.connections c where c.provider = 'shopify' and c.external_id = shop;
  return n;
end;
$$;

-- Shopify customers/data_request: recorded on each matching workspace's audit
-- log so the owner (or climbOS staff) can answer it within 30 days.
create function public.shopify_data_request(shop text, request_id text)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  insert into public.audit_log (workspace_id, actor_id, action, target_type, target_id, details)
  select c.workspace_id, null, 'shopify.customer_data_request', 'connection', c.id::text, jsonb_build_object('shop', shop, 'request', left(request_id, 100))
  from public.connections c where c.provider = 'shopify' and c.external_id = shop;
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on public.commerce_link_requests from anon, authenticated;
grant all on public.commerce_link_requests to service_role;
revoke all on function public.begin_commerce_link(uuid, text, text, text), public.commerce_link_status(text),
  public.complete_woocommerce_link(text, text, text, text, jsonb), public.revoke_provider_connections(text, text, text),
  public.shopify_shop_redact(text), public.shopify_customers_redact(text), public.shopify_data_request(text, text) from public, anon;
grant execute on function public.begin_commerce_link(uuid, text, text, text), public.commerce_link_status(text) to authenticated, service_role;
revoke execute on function public.complete_woocommerce_link(text, text, text, text, jsonb), public.revoke_provider_connections(text, text, text),
  public.shopify_shop_redact(text), public.shopify_customers_redact(text), public.shopify_data_request(text, text) from authenticated;
grant execute on function public.complete_woocommerce_link(text, text, text, text, jsonb), public.revoke_provider_connections(text, text, text),
  public.shopify_shop_redact(text), public.shopify_customers_redact(text), public.shopify_data_request(text, text) to service_role;
