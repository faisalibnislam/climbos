// Small facts that every page of the app needs. They stand apart from what they are about, since the kinds, the scoring and the faces are large.
import type { SubjectType } from "./types.ts";

export const letter = (v: number) => (v >= 90 ? "A" : v >= 80 ? "B" : v >= 70 ? "C" : v >= 60 ? "D" : "F");
/** Someone's picture, also for people saved before there were any. */
export const faceUrl = (face: string, size: 128 | 512 = 128) => `/faces/${size}/${face}.webp`;
/** The store those pictures come from. A page only asks it when climbOS's own address didn't answer, since some networks can't reach it. */
export const faceStore = (face: string, size: 128 | 512 = 128) => `https://avatars.climbos.app/${size}/${face}.webp`;
/** The types of test that are read in an inbox. A test holds this to the kinds themselves. */
const IN_INBOX: readonly string[] = ["newsletter", "coldEmail", "sequence", "productEmail", "pressRelease", "application", "invitation"];
export const readInInbox = (type: string | null | undefined): boolean => IN_INBOX.includes(type ?? "");
/** Every type of test that can be started now, held to `startable` by a test. */
const STARTS: readonly string[] = ["aiAnswer", "appListing", "application", "article", "audioAd", "banner", "brandVoice", "coldEmail", "cv", "deck", "fundraiser", "idea", "invitation", "jobPost", "look", "message", "newsletter", "onePager", "page", "portfolio", "pressRelease", "productEmail", "profile", "proposal", "prototype", "script", "searchAd", "sequence", "shelf", "socialAd", "socialPost", "song", "speech", "spoken", "story", "support", "video", "videoScript", "website", "youtube"];
export const startsNow = (type: string): type is SubjectType => STARTS.includes(type);
