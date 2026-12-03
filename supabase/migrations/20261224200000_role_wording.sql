-- Role names in the messages people see (docs/ux-audit-1.5.md, finding 12).
--
-- Since 20261201060000_team_roles.sql there is one team with three roles:
-- Owner, Admin and Member. workspace_role_of() maps Owner and Admin to the old
-- workspace 'owner' and Member to 'editor', and there is no 'viewer' any more.
-- Many functions written before that still raise "Only owners and editors
-- can …", "Viewers can't …" or "Only the workspace owner can …". This rewrites
-- only those messages, in place, in the current definition of every function in
-- public, so nothing else about the functions changes (create or replace keeps
-- their owner, grants and settings):
--
--   owners and editors (can_edit_workspace: everyone on the team)
--     -> "Only people on the team can …"
--   viewers can't … (only someone not on the team gets this now)
--     -> "Only people on the team can …"
--   the workspace owner, workspace owners, owners
--   (is_workspace_owner: the Owner and Admins)
--     -> "Only an Owner or Admin can …"
--
-- The same rules are in apps/web/src/lib/role-wording.ts, which also rewrites
-- these messages on the way to the page, for databases that haven't run this
-- migration yet.

do $role_wording$
declare
  f record;
  def text;
  next text;
begin
  for f in
    select p.oid
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind = 'f'
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
      and p.prosrc ~* '(owners and editors|viewers can|workspace owners? can|only owners|an owner can raise|workspace owner can lift)'
  loop
    def := pg_get_functiondef(f.oid);
    next := def;
    next := regexp_replace(next, $p$Viewers can''t ([^.']+)\.( Ask an owner or editor\.)?$p$, $r$Only people on the team can \1.$r$, 'g');
    next := regexp_replace(next, $p$Only owners and editors can ([^.']+)\.$p$, $r$Only people on the team can \1.$r$, 'g');
    next := regexp_replace(next, $p$Only (the )?workspace owners? can ([^.']+)\.$p$, $r$Only an Owner or Admin can \2.$r$, 'g');
    next := regexp_replace(next, $p$Only owners (and admins )?can ([^.']+)\.$p$, $r$Only an Owner or Admin can \2.$r$, 'g');
    next := replace(next, 'or an owner can raise it', 'or an Owner or Admin can raise it');
    next := replace(next, 'A workspace owner can lift it', 'An Owner or Admin can lift it');
    if next is distinct from def then
      execute next;
    end if;
  end loop;
end
$role_wording$;
