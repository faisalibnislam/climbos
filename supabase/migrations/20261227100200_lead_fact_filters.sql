-- Gap G5: saved Companies and People can be filtered like Find: country, industry, size (employee bands), revenue
-- bands and email status. Filter keys in f (strings, as the address writes them):
--   country       "GB" or "GB,US" (the company's country)
--   industry      words in the company's industry (facts.industry, else its category)
--   size          employee bands: "11-50" or "1-10,11-50" (facts.employees: its count, else its band)
--   revenue       revenue bands: "1M-10M" or "0-1M,1M-10M" (facts.revenue)
--   email_status  "valid", "risky", "catch_all", "unverified" or "invalid", comma-separated (a person's email; a company
--                 matches when one of its people has such an email)
-- Patched into companies_matching(), contact_search() and contact_filter_counts() as they stand.

-- "51-200" -> 51 and 200; "1M-10M" -> 1,000,000 and 10,000,000; "10001+" -> 10001 and no top.
create function public.band_amount(t text)
returns numeric
language sql immutable set search_path = ''
as $$
  select case when m is null then null
    else m[1]::numeric * case upper(m[2]) when 'K' then 1e3 when 'M' then 1e6 when 'B' then 1e9 else 1 end end
  from (select regexp_match(btrim(coalesce(t, '')), '^([0-9]+(?:\.[0-9]+)?)([KkMmBb]?)$') as m) x
$$;

create function public.band_matches(n numeric, band_value text, band text)
returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce(band_value = btrim(band), false)
    or (n is not null and case
      when btrim(band) like '%+' then n >= public.band_amount(rtrim(btrim(band), '+'))
      when position('-' in btrim(band)) > 1 then n >= public.band_amount(split_part(btrim(band), '-', 1)) and n <= public.band_amount(split_part(btrim(band), '-', 2))
      else false end)
$$;

-- A number in a fact ({ count: 120 } or { amount: "2500000" }), or null.
create function public.fact_number(fact jsonb, k text)
returns numeric
language sql immutable set search_path = ''
as $$
  select case when jsonb_typeof(fact) = 'object' and (fact ->> k) ~ '^[0-9]+(\.[0-9]+)?$' then (fact ->> k)::numeric end
$$;

-- The country, industry, size, revenue and email status filters for one record (p_kind 'company' or 'person').
-- p_email_status: the person's email status (null when they have no email); for a company, its people's are read.
create function public.lead_facts_match(f jsonb, p_country text, p_category text, p_facts jsonb, p_email_status text, p_kind text, p_id uuid)
returns boolean
language sql stable set search_path = ''
as $$
  select
    (coalesce(btrim(f ->> 'country'), '') = ''
      or upper(btrim(coalesce(p_country, ''))) = any (string_to_array(upper(replace(f ->> 'country', ' ', '')), ',')))
    and (coalesce(btrim(f ->> 'industry'), '') = ''
      or strpos(lower(coalesce(p_facts -> 'industry' ->> 'value', '') || ' ' || coalesce(p_category, '')), lower(btrim(f ->> 'industry'))) > 0)
    and (coalesce(btrim(f ->> 'size'), '') = ''
      or exists (select 1 from unnest(string_to_array(f ->> 'size', ',')) b
                 where public.band_matches(coalesce(public.fact_number(p_facts -> 'employees', 'count'), public.fact_number(p_facts -> 'employees', 'min')), p_facts -> 'employees' ->> 'value', b)))
    and (coalesce(btrim(f ->> 'revenue'), '') = ''
      or exists (select 1 from unnest(string_to_array(f ->> 'revenue', ',')) b
                 where public.band_matches(public.fact_number(p_facts -> 'revenue', 'amount'), p_facts -> 'revenue' ->> 'value', b)))
    and (coalesce(btrim(f ->> 'email_status'), '') = ''
      or case p_kind
           when 'person' then p_email_status = any (string_to_array(replace(f ->> 'email_status', ' ', ''), ','))
           else exists (select 1 from public.contacts x where x.company_id = p_id and x.email is not null
                          and coalesce(x.email_status, 'unverified') = any (string_to_array(replace(f ->> 'email_status', ' ', ''), ',')))
         end)
$$;

revoke all on function public.band_amount(text) from public, anon, authenticated;
revoke all on function public.band_matches(numeric, text, text) from public, anon, authenticated;
revoke all on function public.fact_number(jsonb, text) from public, anon, authenticated;
revoke all on function public.lead_facts_match(jsonb, text, text, jsonb, text, text, uuid) from public, anon, authenticated;
grant execute on function public.band_amount(text) to service_role;
grant execute on function public.band_matches(numeric, text, text) to service_role;
grant execute on function public.fact_number(jsonb, text) to service_role;
grant execute on function public.lead_facts_match(jsonb, text, text, jsonb, text, text, uuid) to service_role;

do $$
declare
  p record;
  def text;
begin
  for p in
    select * from (values
      ('public.companies_matching(uuid, jsonb)',
        E'      and public.lead_marks_match(v_f, c.assignee, c.lead_status, ''company'', c.id)\n',
        E'      and public.lead_marks_match(v_f, c.assignee, c.lead_status, ''company'', c.id)\n      and public.lead_facts_match(v_f, c.country, c.category, c.facts, null, ''company'', c.id)\n'),
      ('public.contact_search(uuid, text, text, jsonb, integer, jsonb, integer, text)',
        E'        and public.lead_marks_match(v_f, p.assignee, p.lead_status, ''person'', p.id)\n',
        E'        and public.lead_marks_match(v_f, p.assignee, p.lead_status, ''person'', p.id)\n        and public.lead_facts_match(v_f, c.country, c.category, c.facts, case when p.email is not null then coalesce(p.email_status, ''unverified'') end, ''person'', p.id)\n'),
      ('public.contact_filter_counts(uuid, text, jsonb)',
        E'      and public.lead_marks_match(v_f, p.assignee, p.lead_status, ''person'', p.id)\n',
        E'      and public.lead_marks_match(v_f, p.assignee, p.lead_status, ''person'', p.id)\n      and public.lead_facts_match(v_f, c.country, c.category, c.facts, case when p.email is not null then coalesce(p.email_status, ''unverified'') end, ''person'', p.id)\n')
    ) as x(fn, from_text, to_text)
  loop
    def := pg_catalog.pg_get_functiondef(p.fn::regprocedure);
    if position('lead_facts_match' in def) > 0 then
      continue;
    end if;
    if position(p.from_text in def) = 0 then
      raise exception '% no longer reads as expected; update this migration.', p.fn;
    end if;
    execute replace(def, p.from_text, p.to_text);
  end loop;
end;
$$;
