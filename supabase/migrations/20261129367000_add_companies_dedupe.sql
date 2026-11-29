-- add_companies: also skip businesses without a website that are already saved.
-- Before, only the domain was checked, so a map result with no website was added
-- again on every repeat click or repeat search. A row without a domain now counts
-- as already saved when a saved company has the same name and either the same map
-- listing (source id) or the same address.

create or replace function public.add_companies(ws uuid, rows jsonb)
returns integer
language plpgsql security invoker set search_path = ''
as $$
declare
  n integer;
begin
  if rows is null or jsonb_typeof(rows) <> 'array' or jsonb_array_length(rows) > 500 then
    raise exception 'Add at most 500 companies at a time.' using errcode = '22023';
  end if;
  with picked as (
    select e.v, e.ord,
      case when lower(e.v ->> 'domain') ~ '^[a-z0-9.-]+\.[a-z]{2,}$' then lower(e.v ->> 'domain') end as domain,
      left(btrim(e.v ->> 'name'), 200) as name
    from jsonb_array_elements(rows) with ordinality as e(v, ord)
    where nullif(btrim(e.v ->> 'name'), '') is not null
  ),
  fresh as (
    -- Without a domain: the first of each (name, listing or address) in this batch, and none already saved.
    select distinct on (lower(p.name), coalesce(p.v -> 'source' ->> 'id', lower(coalesce(p.v ->> 'address', ''))), p.domain is null)
      p.*
    from picked p
    where p.domain is not null
      or not exists (
        select 1 from public.companies c
        where c.workspace_id = ws and c.domain is null and lower(c.name) = lower(p.name)
          and (
            (p.v -> 'source' ->> 'id' is not null and c.source ->> 'id' = p.v -> 'source' ->> 'id')
            or lower(coalesce(c.address, '')) = lower(coalesce(p.v ->> 'address', ''))
          )
      )
    order by lower(p.name), coalesce(p.v -> 'source' ->> 'id', lower(coalesce(p.v ->> 'address', ''))), p.domain is null, p.ord
  ),
  ins as (
    insert into public.companies (workspace_id, name, domain, website, phone, email, address, city, postcode, country, category, lat, lon, source, created_by)
    select ws, f.name, f.domain,
      f.v ->> 'website', f.v ->> 'phone', f.v ->> 'email', f.v ->> 'address', f.v ->> 'city', f.v ->> 'postcode',
      f.v ->> 'country', f.v ->> 'category',
      case when jsonb_typeof(f.v -> 'lat') = 'number' then (f.v ->> 'lat')::double precision end,
      case when jsonb_typeof(f.v -> 'lon') = 'number' then (f.v ->> 'lon')::double precision end,
      case when jsonb_typeof(f.v -> 'source') = 'object' then f.v -> 'source' else '{"kind":"manual"}'::jsonb end,
      (select auth.uid())
    from fresh f
    order by f.ord
    on conflict (workspace_id, domain) where domain is not null do nothing
    returning 1
  )
  select count(*)::integer into n from ins;
  return n;
end;
$$;
