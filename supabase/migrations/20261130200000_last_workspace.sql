-- Remember the workspace each person used last, so /app (after sign-in, a new
-- browser or the logo) opens it again instead of their first workspace.
-- Kept on the profile rather than in a cookie so it survives signing out and
-- works on every device.

alter table public.profiles
  add column last_workspace_id uuid references public.workspaces (id) on delete set null;

create index profiles_last_workspace_idx on public.profiles (last_workspace_id) where last_workspace_id is not null;

-- Called when someone opens a workspace. Members only; writes only when it changes.
create function public.remember_workspace(ws_slug text)
returns void
language sql security definer set search_path = ''
as $$
  update public.profiles p
  set last_workspace_id = w.id
  from public.workspaces w
  where p.id = (select auth.uid())
    and w.slug = ws_slug
    and public.is_workspace_member(w.id)
    and p.last_workspace_id is distinct from w.id
$$;
revoke all on function public.remember_workspace(text) from public, anon;
grant execute on function public.remember_workspace(text) to authenticated;
