-- One round trip per public API and MCP request instead of two (code audit
-- A37): authenticate_api_key() resolves the key (resolve_api_key, unchanged:
-- revoked, expired, suspended and former-owner keys still resolve to nothing)
-- and, only for a valid key, counts the request in its one-minute window
-- (api_rate_limit_hit, unchanged). An unknown key counts nothing, as before.
--
-- Service role only, like the two functions it calls: the web server hashes
-- the bearer key and calls it with the service-role client.

create function public.authenticate_api_key(hash text)
returns table (
  key_id uuid, workspace_id uuid, workspace_slug text, scopes text[], rate_limit integer,
  allowed boolean, hits integer, max_hits integer, reset_at timestamptz
)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  k record;
  h record;
begin
  select r.key_id, r.workspace_id, r.workspace_slug, r.scopes, r.rate_limit
    into k from public.resolve_api_key(hash) r limit 1;
  if k.key_id is null then
    return;
  end if;
  select c.allowed, c.hits, c.max, c.reset_at into h from public.api_rate_limit_hit(k.key_id) c limit 1;
  return query select k.key_id, k.workspace_id, k.workspace_slug, k.scopes, k.rate_limit,
    coalesce(h.allowed, false), coalesce(h.hits, 0), coalesce(h.max, k.rate_limit), coalesce(h.reset_at, date_trunc('minute', now()) + interval '1 minute');
end;
$$;

revoke all on function public.authenticate_api_key(text) from public, anon, authenticated;
grant execute on function public.authenticate_api_key(text) to service_role;
