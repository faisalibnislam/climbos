// Desktop twin of journey-actions.ts (docs/stage4-conversion.md, "Actions").
// Every journey action only uses the signed-in person's client (row-level
// security and the journey triggers guard each write), so the originals run
// in the window as they are. The platform's default quiet hours come from
// platform_settings through the service role, which the window doesn't have:
// new journeys start with the built-in 21:00 to 08:00, as a server without
// the key does.
export const DESKTOP_AS_IS = [
  "createJourney",
  "saveJourneySettings",
  "saveStep",
  "addStep",
  "deleteStep",
  "enrollContacts",
  "stopEnrollment",
  "requestActivation",
  "pauseJourney",
  "deleteJourney",
] as const;
