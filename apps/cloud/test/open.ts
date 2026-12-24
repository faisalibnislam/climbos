// A team that may use the API and the MCP server, for tests about what a key or a connected app does once it is let in. The switch itself is tested in doors.test.ts.
import type { MutationCtx } from "../convex/_generated/server";
import type { Id } from "../convex/_generated/dataModel";
import * as teams from "../convex/teams";
export async function createTeam(ctx: MutationCtx, user: Id<"users">, name: string) {
  const id = await teams.createTeam(ctx, user, name);
  await ctx.db.patch(id, { doors: { api: true, mcp: true } });
  return id;
}
