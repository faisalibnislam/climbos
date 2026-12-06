// Desktop twin of outreach-template-actions.ts (docs/stage4-conversion.md, "Actions").
// The template actions only use the signed-in person's client (outreach_templates under row-level security), so the
// original code runs in the window.
export const DESKTOP_AS_IS = ["listTemplates", "saveTemplate", "deleteTemplate"] as const;
