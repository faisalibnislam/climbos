// What the Mac app said it can play. Small and on its own: the assistant asks it on every page.
import type { Persona } from "@climbos/engine";
import { MAC_SINCE } from "@climbos/cloud/reads";

/**
 * What the Mac app says of itself. `pages` is set only by builds whose helper plays Page tests, `emails` by those that play newsletters
 * and cold emails, `ads` by those that play search ads, `social` by those that play social ads, posts, banners, profiles and prototypes, `docs` by those that play the document tests,
 * `more` by those that play sequences, product emails, app listings, videos, AI answers, brand voices, support replies and translated pages,
 * `reads` by those that play what is met part by part (writing, video and sound, quick looks, ideas and shelves) and versions of it one after another, `battle` by those that play a Competitor Battle,
 * `fileBlanks` by those that fill in the blanks of a Word file or a deck for each reader; an older one shows them as they are,
 * `everyday` by those that play the types for jobs and everyday life, `copies` by those that save a copy of a website and play tests on one,
 * `screenReader` by those that play people who use a screen reader, `confirm` by those that play the second group that confirms findings.
 */
export type MacInfo = { version?: string; pages?: boolean; emails?: boolean; ads?: boolean; social?: boolean; docs?: boolean; more?: boolean; screenReader?: boolean; confirm?: boolean; panels?: boolean; reads?: boolean; battle?: boolean; /** The types for jobs and everyday life, with speeches and visits to a portfolio or a fundraiser. */ everyday?: boolean; copies?: boolean; fileBlanks?: boolean; carriesOn?: boolean; /** The name this Mac made up for itself. */ mac?: string } | null | undefined;
/** Whether the Mac app plays Page tests, on this Mac or with a chat app. Only its own word counts: missing, older or still asking is no. */
export const macPlaysPages = (info: MacInfo) => info?.pages === true;
/** Whether the Mac app plays newsletter and cold email tests, in the same way. */
export const macPlaysEmails = (info: MacInfo) => info?.emails === true;
/** Whether the Mac app plays search ad tests, in the same way. */
export const macPlaysAds = (info: MacInfo) => info?.ads === true;
/** Whether the Mac app plays social ad, social post, banner, profile and prototype tests, in the same way. */
export const macPlaysSocial = (info: MacInfo) => info?.social === true;
/** Whether the Mac app plays deck, proposal, one-pager, press release and job post tests, in the same way. */
export const macPlaysDocs = (info: MacInfo) => info?.docs === true;
/** Whether the Mac app plays the types of phase 6 and translated pages, in the same way. */
export const macPlaysMore = (info: MacInfo) => info?.more === true;
/** Whether the Mac app plays what is met part by part, and versions of it, in the same way. */
export const macPlaysReads = (info: MacInfo) => info?.reads === true;
/** Whether the Mac app plays a Competitor Battle, in the same way. No chat app can: a buyer needs a tool it doesn't have. New test asks this once it has a form for battles. */
export const macPlaysBattles = (info: MacInfo) => info?.battle === true;
/** Whether the Mac app plays the types for jobs and everyday life, in the same way. One that plays other texts knows nothing of a speech. */
export const macPlaysEveryday = (info: MacInfo) => info?.everyday === true;
/** Whether the Mac app saves a copy of a website and plays tests on one, in the same way. */
export const macPlaysCopies = (info: MacInfo) => info?.copies === true;
/** Whether the Mac app fills in the blanks of a Word file or a deck, in the same way. */
export const macFillsFiles = (info: MacInfo) => info?.fileBlanks === true;
/** Why the Mac app can't play these people, or null: an older one shows someone who uses a screen reader the page as a picture. */
export const macUnheard = (info: MacInfo, people: Persona[]) => (info?.screenReader !== true && people.some((p) => p.need === "screenReader") ? "Update the climbOS app to play people who use a screen reader here." : null);
/** What the Mac app said it plays, as every way to start a test on it passes on. The server refuses what is missing. */
export const macSays = (info: MacInfo) => ({ macPages: macPlaysPages(info), macEmails: macPlaysEmails(info), macAds: macPlaysAds(info), macSocial: macPlaysSocial(info), macDocs: macPlaysDocs(info), macScreenReader: info?.screenReader === true, ...(macPlaysMore(info) ? { macMore: true } : {}), ...(macPlaysReads(info) ? { macReads: true } : {}), ...(macPlaysBattles(info) ? { macBattles: true } : {}), ...(macPlaysEveryday(info) ? { macEveryday: true } : {}), ...(macPlaysCopies(info) ? { macCopies: true } : {}) });
/** The same for a test that exists already, by the names the backend has for what came after 1.7.9 (cloud/convex/reads.ts). It refuses a test that needs a missing one. */
export const macPlays = (info: MacInfo) => Object.keys(MAC_SINCE).filter((k) => (info as Record<string, unknown> | null | undefined)?.[k] === true);
/** What this Mac lacks for a test that waits for the Mac it was on, or null. Somebody may play it here all the same: nobody but them knows which websites this Mac reaches. `hosts` are the sign-ins here, null while they are asked for. */
export const macLacks = (info: MacInfo, t: { host: string; mac: string | null; only: "signIn" | "network" | null }, hosts: string[] | null) =>
  t.only === "signIn" ? (hosts && !hosts.includes(t.host) ? `This test starts signed in to ${t.host}, and this Mac has no sign-in for it. Sign in here first, then play it.` : null)
  : t.only === "network" && info && info.mac !== t.mac ? `${t.host} is on the network of the Mac that had this test. Play it here only when this Mac can open it too.` : null;
/** Whether the Mac app plays the second group that confirms a test's findings. 1.7.2 and older ignore it. */
export const macPlaysConfirm = (info: MacInfo) => info?.confirm === true;
/** Whether the Mac app said its helper plays panel tests. */
export const macPlaysPanels = (info: MacInfo) => info?.panels === true;
/** Whether Confirm findings is offered: on climbOS servers always, on This Mac only when the Mac app says it plays it. */
export const offersConfirm = (here: boolean, info: MacInfo) => !here || macPlaysConfirm(info);
