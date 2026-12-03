// Today's role names in messages written for the old ones (docs/ux-audit-1.5.md,
// finding 12). The team has three roles, Owner, Admin and Member; the old
// workspace "owner" is now the Owner or an Admin, an "editor" is a Member, and
// there are no viewers. supabase/migrations/20261224100000_role_wording.sql
// rewrites the database's own messages with the same rules; this catches them
// on the way to the page too, for a database that hasn't run it yet.

const RULES: [RegExp, string][] = [
  // can_edit_workspace: everyone on the team. Only someone outside it gets these now.
  [/Viewers can[’']t ([^.'"]+)\.(?: Ask an owner or editor\.)?/g, "Only people on the team can $1."],
  [/Only owners and editors can ([^.'"]+)\./g, "Only people on the team can $1."],
  // is_workspace_owner: the Owner and Admins.
  [/Only (?:the )?workspace owners? can ([^.'"]+)\./g, "Only an Owner or Admin can $1."],
  [/Only owners (?:and admins )?can ([^.'"]+)\./g, "Only an Owner or Admin can $1."],
  [/or an owner can raise it/g, "or an Owner or Admin can raise it"],
  [/A workspace owner can lift it/g, "An Owner or Admin can lift it"],
];

export function currentRoleWording(message: string): string {
  return RULES.reduce((m, [rx, to]) => m.replace(rx, to), message);
}
