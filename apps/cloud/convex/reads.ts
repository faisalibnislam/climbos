// The kinds of test that are met part by part, without a browser. Apart from runs.ts, so the Mac app's helper can read it without all that starts a test.

/** The kinds of test about a written work, whose one text is a file of the type MATERIAL. */
export const WORKS = ["story", "script", "videoScript", "article", "speech"];
/** The kinds of test about something watched or heard: what a browser prepared of it, as one file of the type PREPARED with its clips, or a link to it. */
export const MEDIA = ["video", "song", "spoken", "audioAd"];
/**
 * The kinds met part by part, without a browser. An action here plays them (play.ts), or a Mac, and never a runner. It is the engine's READ_KINDS, which a test compares:
 * the engine itself is too big to load with every function.
 */
export const READS = [...WORKS, ...MEDIA, "look", "idea", "shelf"];
export const isRead = (subject: string | undefined) => READS.includes(subject ?? "");

/** The kinds of test a Mac played with climbOS 1.7.9, the last app from before a Mac says what it plays when it takes a test. An unknown kind would play there as a test of the team's own website, on credits. */
const MAC_FIRST = ["website", "page", "newsletter", "coldEmail", "sequence", "productEmail", "searchAd", "socialAd", "banner", "adToPage", "socialPost", "profile", "deck", "proposal", "onePager", "pressRelease", "jobPost", "appListing", "youtube", "aiAnswer", "brandVoice", "support", "campaign", "prototype"];
/** The kinds for jobs and for everyday life. An app says once that it plays them all, the speech too, which an app that plays other texts knows nothing of. The engine's EVERYDAY_TYPES, which a test compares. */
export const EVERYDAY = ["application", "cv", "portfolio", "message", "speech", "fundraiser", "invitation"];
/** From which app on a Mac plays what came later, by the name the app has for it. The release that brings it isn't numbered lower: a test compares the app's own number. Without a number while no app that plays it is released: whoever releases it writes it here. */
export const MAC_SINCE: Record<string, string> = { reads: "1.8.0", battle: "1.8.0", everyday: "", copies: "" };
/** What an app has to say it plays before it is given this test. Null for what 1.7.9 played, and any other kind goes by its own name. */
export const macNeeds = (t: { subject?: string | null; battle?: boolean; siteAs?: string | null; /** Its visitors go through a saved copy, which an older app would take for the website itself and visit. */ copy?: unknown }) => (t.copy ? "copies" : t.battle ? "battle" : t.siteAs || EVERYDAY.includes(t.subject ?? "") ? "everyday" : isRead(t.subject ?? undefined) ? "reads" : !t.subject || MAC_FIRST.includes(t.subject) ? null : t.subject);
/** Why an app that plays these can't play this test, or null. */
export function macTooOld(t: Parameters<typeof macNeeds>[0], plays: readonly string[] = []): string | null {
  const needs = macNeeds(t);
  return !needs || plays.includes(needs) ? null : `This test needs ${MAC_SINCE[needs] ? `climbOS for Mac ${MAC_SINCE[needs]} or later` : "a newer climbOS for Mac"}. Update climbOS on this Mac, then play it here.`;
}
