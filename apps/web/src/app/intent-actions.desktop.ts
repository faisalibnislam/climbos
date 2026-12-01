// Desktop twin of intent-actions.ts (docs/stage4-conversion.md, "Actions").
// saveIntentSettings cleans the weights (pure code from @climbos/leads/intent) and
// writes one row through the signed-in person's client: it runs as is.
export const DESKTOP_AS_IS = ["saveIntentSettings"] as const;
