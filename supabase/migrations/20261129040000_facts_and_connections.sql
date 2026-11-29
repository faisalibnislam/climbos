-- Slice 4, "Measure": daily facts (the spine's Fact object) and connections to
-- outside services. Tokens are encrypted by the app before they reach the
-- database (AES-256-GCM, key in the server environment), and no one can read
-- them through the table: only editors, through connection_secret().

create table public.daily_facts (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  date date not null,
  metric text not null check (metric ~ '^[a-z_]{2,40}$'),
  dimension text not null default '',
  value numeric not null,
  source text not null,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, metric, date, dimension, source)
);
create index daily_facts_workspace_date on public.daily_facts (workspace_id, date);

create type public.connection_status as enum ('connected', 'error', 'revoked');

create table public.connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  provider text not null check (provider ~ '^[a-z0-9_]{2,40}$'),
  account_label text,
  external_id text,
  scopes text[] not null default '{}',
  settings jsonb not null default '{}',
  status public.connection_status not null default 'connected',
  last_synced_at timestamptz,
  last_error text,
  secret_ciphertext text,
  connected_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, provider, external_id)
);

alter table public.daily_facts enable row level security;
alter table public.connections enable row level security;

create policy daily_facts_select on public.daily_facts for select to authenticated using (public.is_workspace_member(workspace_id));
create policy connections_select on public.connections for select to authenticated using (public.is_workspace_member(workspace_id));
create policy connections_update on public.connections for update to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));
create policy connections_delete on public.connections for delete to authenticated using (public.can_edit_workspace(workspace_id));

-- Saves (or refreshes) a connection. Editors only.
create function public.save_connection(ws uuid, provider_in text, external_id_in text, label text, scopes_in text[], secret text, settings_in jsonb default '{}')
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  cid uuid;
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can connect services.' using errcode = '42501';
  end if;
  insert into public.connections (workspace_id, provider, external_id, account_label, scopes, secret_ciphertext, settings, connected_by, status)
  values (ws, provider_in, external_id_in, label, scopes_in, secret, coalesce(settings_in, '{}'), (select auth.uid()), 'connected')
  on conflict (workspace_id, provider, external_id) do update set
    account_label = excluded.account_label, scopes = excluded.scopes, secret_ciphertext = excluded.secret_ciphertext,
    settings = public.connections.settings || excluded.settings, status = 'connected', last_error = null, updated_at = now()
  returning id into cid;
  perform public.write_audit(ws, 'connection.saved', 'connection', cid::text, jsonb_build_object('provider', provider_in, 'account', label));
  return cid;
end;
$$;

-- Returns the encrypted secret to an editor's server session so it can call the provider.
create function public.connection_secret(conn uuid)
returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  c public.connections;
begin
  select * into c from public.connections where id = conn;
  if c.id is null or not public.can_edit_workspace(c.workspace_id) then
    raise exception 'Connection not found.' using errcode = 'P0002';
  end if;
  return c.secret_ciphertext;
end;
$$;

-- Writes a batch of facts from a sync: [{date, metric, dimension?, value}]. Replaces same-key values.
create function public.upsert_facts(conn uuid, facts jsonb)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  c public.connections;
  n integer;
begin
  select * into c from public.connections where id = conn;
  if c.id is null or not public.can_edit_workspace(c.workspace_id) then
    raise exception 'Connection not found.' using errcode = 'P0002';
  end if;
  insert into public.daily_facts (workspace_id, date, metric, dimension, value, source)
  select c.workspace_id, (f ->> 'date')::date, f ->> 'metric', coalesce(f ->> 'dimension', ''), (f ->> 'value')::numeric, c.provider
  from jsonb_array_elements(facts) f
  on conflict (workspace_id, metric, date, dimension, source) do update set value = excluded.value, updated_at = now();
  get diagnostics n = row_count;
  update public.connections set last_synced_at = now(), status = 'connected', last_error = null where id = conn;
  return n;
end;
$$;

revoke all on public.daily_facts, public.connections from anon, authenticated;
revoke all on function public.save_connection(uuid, text, text, text, text[], text, jsonb), public.connection_secret(uuid), public.upsert_facts(uuid, jsonb) from public, anon;
grant all on public.daily_facts, public.connections to service_role;
grant select on public.daily_facts to authenticated;
-- Every column except the encrypted secret.
grant select (id, workspace_id, provider, account_label, external_id, scopes, settings, status, last_synced_at, last_error, connected_by, created_at, updated_at)
  on public.connections to authenticated;
grant update (status, settings, account_label, updated_at) on public.connections to authenticated;
grant delete on public.connections to authenticated;
grant execute on function public.save_connection(uuid, text, text, text, text[], text, jsonb), public.connection_secret(uuid), public.upsert_facts(uuid, jsonb)
  to authenticated, service_role;
