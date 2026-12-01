// Desktop twin of social-actions.ts (docs/stage4-conversion.md, "Actions").
// Both actions only read and change the workspace's connection rows as the
// signed-in person (row-level security), so the originals run in the window.
// Connecting an account (/api/connections/social, /api/connections/bluesky) is
// an OAuth flow that stays in the engine; see docs/stage4-inventory.md, Grow.
export const DESKTOP_AS_IS = ["disconnectSocial", "makeSocialPrimary"] as const;
