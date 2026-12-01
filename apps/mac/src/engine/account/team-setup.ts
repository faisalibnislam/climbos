import type { Role, TeamBundle } from "./convex";

// What a successful sign-in means for this computer's team (team.json):
// join the team the sign-in service hands out, start the team (the Owner's
// first computer), upload an existing team's bundle (the Owner's computer that
// had a team before Google sign-in), carry on, or refuse.

export type TeamPlan =
  /** No local team: save the service's bundle with this computer's device id and copy the team's data. */
  | { kind: "join"; bundle: TeamBundle }
  /** No local team and none on the service, and this is the Owner: start a team here and upload its bundle. */
  | { kind: "create" }
  /** A local team the service doesn't have yet, and this is the Owner: upload its bundle. */
  | { kind: "upload" }
  /** The local team is the service's team (or the service has none and this isn't the Owner): nothing to do. */
  | { kind: "keep" }
  | { kind: "refuse"; message: string };

export const NOT_SET_UP = "Your team isn't set up yet. Ask the Owner to sign in first.";
export const OTHER_TEAM =
  "This computer belongs to a different climbOS team than your Google account. Sign in with the account for this computer's team, or ask your climbOS admin for help.";

export function planTeam(localTeamId: string | null, signedIn: { role: Role; team: TeamBundle | null }): TeamPlan {
  const { role, team } = signedIn;
  if (!localTeamId) {
    if (team) return { kind: "join", bundle: team };
    return role === "owner" ? { kind: "create" } : { kind: "refuse", message: NOT_SET_UP };
  }
  if (team && team.teamId !== localTeamId) return { kind: "refuse", message: OTHER_TEAM };
  if (!team && role === "owner") return { kind: "upload" };
  return { kind: "keep" };
}

/** The join bundle for a local team (POST /team), without this computer's device id. */
export function bundleOf(team: TeamBundle & { deviceId?: string }, relayUrl: string): TeamBundle {
  return { teamId: team.teamId, teamKey: team.teamKey, connectionsKey: team.connectionsKey, unsubscribeSecret: team.unsubscribeSecret, relayUrl: team.relayUrl ?? relayUrl };
}
