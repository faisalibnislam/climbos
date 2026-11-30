-- Saved Directory searches (Leads › Directory in the Mac app, docs/Plan.md 10.17).
-- A workspace's named filter sets for climbos_directory_search. Members read
-- them; owners and editors create, rename, change and delete them. Additive:
-- nothing else in the database uses this table.

create table public.directory_saved_searches (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  filters jsonb not null default '{}' check (jsonb_typeof(filters) = 'object' and octet_length(filters::text) <= 8000),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, name)
);
create index directory_saved_searches_created_by_idx on public.directory_saved_searches (created_by);

alter table public.directory_saved_searches enable row level security;

create policy directory_saved_searches_select on public.directory_saved_searches for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy directory_saved_searches_insert on public.directory_saved_searches for insert to authenticated
  with check (public.can_edit_workspace(workspace_id));
create policy directory_saved_searches_update on public.directory_saved_searches for update to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));
create policy directory_saved_searches_delete on public.directory_saved_searches for delete to authenticated
  using (public.can_edit_workspace(workspace_id));

grant select, insert, update, delete on public.directory_saved_searches to authenticated;
grant all on public.directory_saved_searches to service_role;

create function public.directory_saved_searches_touch()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.updated_at := now();
  new.created_by := old.created_by;
  return new;
end;
$$;

create trigger directory_saved_searches_touch before update on public.directory_saved_searches
  for each row execute function public.directory_saved_searches_touch();
