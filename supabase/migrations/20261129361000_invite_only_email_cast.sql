-- Fix for 20261129360000_invite_only: auth.users.email is varchar(255) on Supabase,
-- so the staff lists must cast it to text to match their declared result columns
-- ("structure of query does not match function result type" otherwise).

create or replace function public.admin_list_demo_requests(status_in text default null, lim integer default 50, off integer default 0)
returns table (
  id uuid, name text, email text, company text, website text, message text, status text,
  created_at timestamptz, updated_at timestamptz, handled_at timestamptz, handled_by_email text,
  has_account boolean, total bigint
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform public.require_platform_admin();
  return query
    select r.id, r.name, r.email, r.company, r.website, r.message, r.status,
      r.created_at, r.updated_at, r.handled_at, hb.email::text,
      exists (select 1 from auth.users u where lower(u.email) = r.email),
      count(*) over ()
    from public.demo_requests r
    left join auth.users hb on hb.id = r.handled_by
    where status_in is null or r.status = status_in
    order by (r.status = 'new') desc, r.updated_at desc
    limit least(greatest(coalesce(lim, 50), 1), 200) offset greatest(coalesce(off, 0), 0);
end;
$$;

create or replace function public.admin_list_allowed_signups()
returns table (email text, note text, added_by_email text, created_at timestamptz, has_account boolean)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform public.require_platform_admin();
  return query
    select a.email, a.note, ab.email::text, a.created_at,
      exists (select 1 from auth.users u where lower(u.email) = a.email)
    from public.allowed_signups a
    left join auth.users ab on ab.id = a.added_by
    order by a.created_at desc
    limit 500;
end;
$$;
