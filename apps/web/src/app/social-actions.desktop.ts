// Desktop twin of social-actions.ts (docs/stage4-conversion.md, "Actions").
// Disconnecting a social account and choosing the primary one are plain
// writes under row-level security, so they run as they are. Connecting
// (OAuth start and callback) needs the engine and isn't part of this file.
export const DESKTOP_AS_IS = ["disconnectSocial", "makeSocialPrimary"] as const;
