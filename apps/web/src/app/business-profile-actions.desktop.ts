// Desktop twin of business-profile-actions.ts (docs/stage4-conversion.md, "Actions").
// Every action uses only the signed-in person's client, RPCs and tables
// (save_business_profile() and row-level security are the guard); Suggest
// again queues the profile_suggest job the engine's worker runs, and a change
// queues profile_rerank the same way: they all run as they are.
export const DESKTOP_AS_IS = ["saveProfileField", "decideSuggestion", "acceptAllSuggestions", "requestProfileSuggestions", "latestProfileRerank"] as const;
