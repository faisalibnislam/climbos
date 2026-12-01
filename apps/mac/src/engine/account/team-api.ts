import type { PGlite } from "@electric-sql/pglite";
import { isSignedOut, OfflineError, ServiceError, type AuthService, type Person, type Role } from "./convex";
import type { Identity } from "./identity";
import { reconcileTeamRoles, removeFromLocalTeam, setLocalRoleByEmail } from "./local-person";

// Settings › Team in the Mac app: /__climbos/team… on the engine's local
// server. The list and every change go to the sign-in service with this
// computer's session, so the service decides who may do what and its own
// error messages reach the page. Local team roles follow along.

export type TeamApiDeps = {
  service: AuthService;
  identity: () => Identity | null;
  db: Pick<PGlite, "query" | "transaction">;
  /** The service says this session is over (removed, or signed out elsewhere). */
  onSignedOut: () => void;
  /** The signed-in person's own role changed on the service. */
  onOwnRole: (role: Role) => void;
};

export type TeamView = { me: { email: string; role: Role }; canManage: boolean; people: Person[] };

const SIGNED_OUT = "You were signed out. You may have been removed from the team.";

export async function teamApi(method: string, path: string, body: unknown, deps: TeamApiDeps): Promise<{ status: number; body: unknown }> {
  const me = deps.identity();
  if (!me) return { status: 401, body: { message: "Sign in with Google first." } };
  const b = (body ?? {}) as { email?: unknown; role?: unknown };
  const email = typeof b.email === "string" ? b.email.trim().toLowerCase() : "";
  const role = b.role === "admin" || b.role === "member" ? b.role : null;
  try {
    if (method === "GET" && path === "/__climbos/team") {
      const people = await deps.service.people(me.session);
      const mine = people.find((p) => p.email === me.email)?.role ?? me.role;
      if (mine !== me.role) deps.onOwnRole(mine);
      await reconcileTeamRoles(deps.db, people).catch((e: unknown) => process.stderr.write(`[account] couldn't update local roles: ${e instanceof Error ? e.message : String(e)}\n`));
      const view: TeamView = { me: { email: me.email, role: mine }, canManage: mine === "owner" || mine === "admin", people };
      return { status: 200, body: view };
    }
    if (method === "POST" && path === "/__climbos/team/invite") {
      if (!role) return { status: 400, body: { message: "The role is Admin or Member." } };
      await deps.service.invite(me.session, email, role);
      return { status: 200, body: { ok: true, message: `${email} can now sign in to climbOS with Google.` } };
    }
    if (method === "POST" && path === "/__climbos/team/role") {
      if (!role) return { status: 400, body: { message: "The role is Admin or Member." } };
      await deps.service.setRole(me.session, email, role);
      await setLocalRoleByEmail(deps.db, email, role);
      return { status: 200, body: { ok: true, message: `${email} is now ${role === "admin" ? "an Admin" : "a Member"}.` } };
    }
    if (method === "POST" && path === "/__climbos/team/remove") {
      await deps.service.remove(me.session, email);
      await removeFromLocalTeam(deps.db, email);
      return { status: 200, body: { ok: true, message: `${email} was removed from the team.` } };
    }
    return { status: 404, body: { message: "Not found." } };
  } catch (e) {
    if (isSignedOut(e)) {
      deps.onSignedOut();
      return { status: 401, body: { message: SIGNED_OUT } };
    }
    if (e instanceof OfflineError) return { status: 503, body: { message: "Settings › Team needs an internet connection. Check yours and try again." } };
    if (e instanceof ServiceError) return { status: e.status >= 500 ? 502 : 400, body: { message: e.message } };
    throw e;
  }
}
