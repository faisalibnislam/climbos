// The web app is paused (owner, 2026-11-30): climbOS is moving to a local Mac
// app (docs/Plan.md section 10), and climbos.app is only the landing page with
// Request a demo, privacy and terms. All Supabase data is kept.
//
// Still served while paused, because people outside the team rely on them:
// published landing pages (/p), tracked links (/l), open and click tracking
// (/t), unsubscribe links (/u, which must keep working after a send), and
// provider webhooks (/api/webhooks, so bounces and complaints still reach the
// suppression list). Set to false to bring the app back.
// The Mac app's build (NEXT_PUBLIC_CLIMBOS_LOCAL=1) is the full app.
export const APP_PAUSED = process.env.NEXT_PUBLIC_CLIMBOS_LOCAL !== "1";

const PAUSED_PREFIXES = ["/app", "/admin", "/onboarding", "/invite", "/workspaces", "/sign-in", "/auth", "/docs", "/api/v1", "/api/mcp", "/api/search", "/api/connections", "/api/admin"];

/** True for a path that belongs to the paused web app (not the landing site). */
export function isPausedPath(path: string): boolean {
  return PAUSED_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
}
