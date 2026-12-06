-- A template and snippet library for outreach (docs/gaps-2026-12.md G25).
--
-- outreach_templates: a name, an optional subject and a body, of kind 'email' (a whole email: subject and message)
-- or 'snippet' (a few lines to drop into a message). The sequence editor and the Unibox reply and New email offer
-- "Templates": insert one, or save what's written as one. Everyone on the team reads them; Owners, Admins and
-- Members (anyone who can edit the workspace) add, change and delete them. Merge fields ({{first_name}}) stay as
-- written and are filled in when the email is sent, like any typed text.

create table public.outreach_templates (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  kind text not null default 'email' check (kind in ('email', 'snippet')),
  subject text check (subject is null or (char_length(subject) <= 200 and position(E'\n' in subject) = 0)),
  body text not null check (char_length(body) between 1 and 5000),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, name)
);
create index outreach_templates_ws_idx on public.outreach_templates (workspace_id, name);

alter table public.outreach_templates enable row level security;
create policy outreach_templates_select on public.outreach_templates for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy outreach_templates_insert on public.outreach_templates for insert to authenticated
  with check (public.can_edit_workspace(workspace_id));
create policy outreach_templates_update on public.outreach_templates for update to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));
create policy outreach_templates_delete on public.outreach_templates for delete to authenticated
  using (public.can_edit_workspace(workspace_id));

create function public.outreach_templates_touch()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.updated_at := now();
  new.name := btrim(regexp_replace(new.name, '\s+', ' ', 'g'));
  return new;
end;
$$;
create trigger outreach_templates_touch before insert or update on public.outreach_templates
  for each row execute function public.outreach_templates_touch();

revoke all on public.outreach_templates from anon, authenticated;
grant select, insert, delete on public.outreach_templates to authenticated;
grant update (name, kind, subject, body) on public.outreach_templates to authenticated;
grant all on public.outreach_templates to service_role;
revoke all on function public.outreach_templates_touch() from public, anon, authenticated;
