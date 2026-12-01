// Desktop twin of site-actions.ts (docs/stage4-conversion.md, "Actions"):
// each uses only the signed-in person's client and RPCs (the database checks
// the role and writes the audit entries), so they run as they are.
export const DESKTOP_AS_IS = ["saveSite", "saveSiteSettings", "removeSite", "saveSiteBands"] as const;
