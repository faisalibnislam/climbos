// Starting tests and reading them back, for the web app, the API and MCP.
import { cut } from "@climbos/cloud/cut";
import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { DOLLAR } from "@climbos/cloud/money";
import { limitSaid } from "@/lib/format";
import { sameVersions } from "@/lib/same-versions";
import { costsOf, readingOf } from "@/lib/costs";
import { confirmCost, confirmReading, meanReading, readingCost, roomFor, siteCost, type Reading } from "@/lib/more-cost";
import { adSummary, sheetText, stopsSummary, unsorted, BUYS, COMPANY_SIZES, INBOXES, NETWORKS, WORK_LEVELS, chatApp, MOST_PAGES, USUAL_PAGES, completed, confirmPeople, everyVisit, headlineTable, hostOf, inboxSummary, models, newRun, noGrade, builtIn, docScene, isDocument, isEverydayType, isMore, kindFor, KINDS, problemId, kindOf, readAd, reads, readSeries, startable, testPeople, title, TRAITS, usualReason, webAddress, withFaces, type Devices, type Kind, type Persona, type Run, type Setup, type Subject, type SubjectFile, type SubjectType, type Trait, type Visit, likelyVisit, NETS, PLACES, SCHOOLING, TOPICS, type Topic, takesBlanks, fillAd, withoutRivals, type Where, copyCantDo, copySaid, onPage, pageFinder } from "@climbos/engine";
import { usualReaders } from "@/lib/readers";
import { closedSaid, namesOf, neverMet, NOTHING, results, wanted, withoutOldName } from "@climbos/engine";
import { SCENE_URL } from "@climbos/scenes";
import { EMAILS, MOST_FILES, MOST_MEDIA_FILES, MOST_SHELF_FILES, mimeOf } from "@climbos/cloud/uploads";
import { decodeHtml, emailOf, htmlInCharset, previewOf, textOf, titleOf, TOO_BIG, type Email, type EmailFile } from "@climbos/email";
import { z } from "zod";
import type { Args, Result } from "@climbos/cloud/client";
import { isNamed } from "@climbos/cloud/named";
import { brandAt, homed, homeOf } from "./home";
import { partsReport } from "./parts-report";
import { MOST_AUDIENCES } from "@climbos/cloud/audiences";
import { BATTLE_ONE_GROUP, battleInput, battlePrepared } from "./battle-start";
import { adSubject, anotherPage, checkedAd, pageFits, type AdStart, type Kept } from "./ad-start";
import { adShare, audienceShares, pageCost, writingCost } from "@/lib/ad-limits";
import { NO_TASK, quickLimit } from "@/lib/doc-words";
import { everydayFields, everydayTrouble, MOST_TO, NO_EVERYDAY, NO_TASK_EVERYDAY, OWN_FIELDS } from "@/lib/everyday-words";
import { ADDRESS, BAD_SENDER, gapsOf, languageTrouble, moreTrouble, MOST_NAMED, NO_MORE, NO_SENDER, NO_TASK_HERE, noReaders, noSubject, NOT_IN_CHAT } from "@/lib/more-words";
import { adLines, adTrouble, canRewriteAd, NOT_REWRITABLE_AD, rewritableAd, type AdLines } from "@/lib/ad-lines";
import { campaignStart, type CampaignInput } from "./campaign-start";
import { cloud, CloudError } from "./cloud";
import { docChecked, docSubject, docWritten } from "./doc-start";
import { fetchImages, picturesOf } from "./email-images";
import { anySize, apart, checkPagePictures, filesOf, readFiles } from "./files";
import { address, fetchLink, fetchPublic, namesOffice, SHOWN, shownFor } from "./link";
import { lookOf, moreChecked, moreSubject, moreWritten } from "./more-start";
import { sharedDevices, socialChecked, socialFetched, socialSubject } from "./social-start";
import { worksOf, type Work } from "./writing-start";
import { isWriting, MOST_BY_CHAT, NO_WORK, TOO_LONG_FOR_CHAT } from "@/lib/writing-words";
import { isMedia } from "@/lib/media-words";
import { mediaOfAll } from "./media-start";
import { ideasOf } from "./ideas-start";
import { ALL_BLIND, isIdeas, NO_QUICK, noReason, onlySeen, sees } from "@/lib/idea-words";
import { listener } from "./youtube";
import { addressWhy, canRewrite, charCount, filled, HIDDEN, MIN_LIMIT, MOST_PREVIEW, MOST_SUBJECT, NOT_REWRITABLE, oneLine, rewritable, same, sideLimit, splitLimit } from "@/lib/subject-lines";

const bad = (message: string): never => { throw new CloudError("invalid", message); };
const line = (most: number) => z.string().trim().min(1).max(most);
const trait = z.number().int().min(0).max(100);
export const persona = z.object({
  id: z.string().min(1).max(80), name: line(80), age: z.number().int().min(18).max(100), gender: z.string().max(40), country: line(80), language: z.string().max(80),
  english: z.enum(["native", "fluent", "intermediate", "basic"]), occupation: line(120), income: z.enum(["low", "middle", "high"]), temperament: z.string().max(600),
  device: z.enum(["desktop", "phone"]), face: z.string().regex(/^\d{5}$/).optional(), need: z.enum(["none", "lowVision", "colorBlind", "dyslexia", "limitedMobility", "keyboardOnly", "screenReader"]),
  work: z.object({ level: z.enum(WORK_LEVELS), industry: line(80), companySize: z.enum(COMPANY_SIZES), buys: z.enum(BUYS) }).optional(),
  media: z.object({ networks: z.array(z.enum(NETWORKS)).max(NETWORKS.length).transform((n) => [...new Set(n)]), inbox: z.enum(INBOXES), adBlocker: z.boolean() }).optional(),
  life: z.object({
    place: z.enum(PLACES), region: line(80), home: line(120), net: z.enum(NETS), schooling: z.enum(SCHOOLING), pays: z.array(line(40)).max(5), speaks: z.array(line(40)).max(5).optional(), faith: z.string().max(60).optional(),
    habits: z.object(Object.fromEntries(TOPICS.map((t) => [t, line(200).optional()])) as Record<Topic, z.ZodOptional<ReturnType<typeof line>>>).strict().optional(),
  }).optional(),
  ...(Object.fromEntries(TRAITS.map((t) => [t, trait])) as Record<Trait, typeof trait>),
});
export const people = z.array(persona).min(1).max(50);
/** A saved group may have nobody in it: one just started, one whose last person left, or a built-in one that was deleted. */
export const groupPeople = z.array(persona).max(50);

/** The smallest limit of one test, in hundreds of credits. */
const modelId = z.string().refine((id) => models.some((m) => m.id === id), "Choose one of the listed models.");
const MOST_TEXT = 100_000;
/** What a test is about when it isn't a website. `files` are the ids of files already uploaded to the team. */
const subjectTypes = Object.keys(KINDS).filter((t) => t !== "website" && startable(t)) as [string, ...string[]];
/** The fields that hold more than a line or two, and how a refusal names each field. */
/** Whether a type is met part by part, without a browser: writing, video and sound, quick looks, ideas and shelves. */
const isRead = (type?: string) => isWriting(type) || isMedia(type) || isIdeas(type);
/** The most files one of this type can have, or null where its own check says so. */
const mostFiles = (type: string) => (isMedia(type) ? null : type === "shelf" ? MOST_SHELF_FILES : MOST_FILES);
const LONG_FIELDS = ["ad", "captions", "speech", "posts", "points", "wanted", "rules", "never"];
const FIELD_CALLED: Record<string, string> = { ad: "The job ad is", role: "The job is", to: "Who it is for is", captions: "The captions are", speech: "The words said are", posts: "The posts are", name: "The name is", handle: "The handle is", headline: "The headline is", category: "The category is", link: "The link is", finalUrl: "The address is", preview: "The preview is", headlines: "The headlines are", descriptions: "The descriptions are", sitelinks: "The sitelinks are", sender: "The sender is", company: "The company’s name is", place: "The place is", pay: "The pay is", term: "The search is", subtitle: "The subtitle is", maker: "The maker’s name is", price: "The price is", channel: "The channel’s name is", topic: "The channel’s topic is", rivals: "The competitors are", rules: "The rules are", never: "The words to avoid are" };
/** What a subject is told besides its text and files. The same for the web app, the API and chat apps. */
export const fieldsInput = z.record(z.string().max(60), z.string()).superRefine((fields, ctx) => {
  for (const [k, v] of Object.entries(fields)) {
    const most = LONG_FIELDS.includes(k) ? 20_000 : 2000;
    if (v.length > most) ctx.addIssue({ code: "custom", path: [k], message: `${Object.hasOwn(FIELD_CALLED, k) ? FIELD_CALLED[k] : `${k} is`} over ${most.toLocaleString("en-US")} characters.` });
  }
});
export const subjectInput = z.object({
  type: z.enum(subjectTypes), title: z.string().trim().max(200).optional(), text: z.string().optional(), link: z.string().trim().max(2000).optional(),
  files: z.array(z.string().min(1).max(100)).max(MOST_MEDIA_FILES, `A test can have at most ${MOST_FILES} files.`).default([]),
  fields: fieldsInput.default({}),
}).superRefine((s, ctx) => {
  // An email's subject line can come from its file, and an ad asks for its search term in its own words (ad-start.ts).
  // So do a job post (lib/doc-words.ts) and the types of lib/more-words.ts, and a written work can do without one. Anything else needs a title, refused in the same words as always.
  const kind = kindFor({ type: s.type as Subject["type"], fields: s.fields });
  const most = mostFiles(s.type);
  // A novel says itself when it is too long, and in words.
  if (!isWriting(s.type) && (s.text?.length ?? 0) > MOST_TEXT) ctx.addIssue({ code: "custom", path: ["text"], message: "The text is over 100,000 characters." });
  if (most !== null && s.files.length > most) ctx.addIssue({ code: "custom", path: ["files"], message: `A test can have at most ${most} files.` });
  if (kind?.inbox || kind?.serp || kind?.scene === "board" || isMore(s.type) || isRead(s.type) || isEverydayType(s.type)) return;
  const t = line(200).safeParse(s.title);
  if (!t.success) for (const issue of t.error.issues) ctx.addIssue({ ...issue, path: ["title", ...issue.path] } as never);
});
export const startInput = z.object({
  /** The website to test. For a test of something else, the brand's website, when the test belongs to one. */
  url: z.string().max(2000).default(""),
  /** Where a test of something else belongs: a website, or a project's name or id. A name nobody used yet makes a new project. Without it or `url`, the test goes where the last one of its type went. */
  project: z.string().trim().max(2000).optional(),
  subject: subjectInput.optional(),
  mode: z.enum(["blind", "motivation", "task"]).default("motivation"),
  task: z.string().max(1000).default(""),
  devices: z.enum(["mixed", "desktop", "phone"]).default("mixed"),
  /** A saved set. The everyday fifty without one. */
  set: z.string().max(64).optional(),
  count: z.number().int().min(1).max(50).optional(),
  /** Hundreds of credits. */
  spendLimit: z.number().min(MIN_LIMIT).max(500).optional(),
  visitorModel: modelId.optional(), reportModel: modelId.optional(), parallel: z.number().int().min(1).max(6).optional(),
  /** Three visitors and a one-page answer. */
  quick: z.boolean().optional(),
  /** Visitors who grew up with another language think in it. */
  ownLanguage: z.boolean().optional(),
  /** How ready people are to buy, order or sign up when they arrive. A mix when missing. */
  ready: z.enum(["curious", "mix", "ready"]).optional(),
  /** What counts as success in a task. climbOS then sees for itself who got there. */
  goal: z.object({ page: z.string().trim().max(500).optional(), text: z.string().trim().max(200).optional() }).optional(),
  /** Makes one thing harder for every visitor. Such a test gets no grade. */
  condition: z.enum(["slow", "largeText", "returning", "interrupted"]).optional(),
  /** A second website for the same visitors, and what it is to the first. */
  other: z.object({ url: z.string().max(2000), relation: z.enum(["competitor", "versions"]), /** Up to two more competitors. */ more: z.array(z.string().max(2000)).max(2, "Compare with up to three competitors.").optional() }).optional(),
  /** Two or more groups: an audience test, one test per group. `count` is visitors for each, unless `counts` has its own. */
  sets: z.array(z.string().max(64)).max(MOST_AUDIENCES).optional(),
  counts: z.record(z.string().max(64), z.number().int().min(1).max(50)).optional(),
  /** Buyers visit `url` and its competitors, and choose one or none (battle-start.ts). It is a test of its own. */
  battle: battleInput.optional(),
  /** How many pages the site's own checks look at. Past five, robots.txt is respected. */
  pages: z.number().int().min(1).max(MOST_PAGES).optional(),
  /** A second group of 3 plays the same test, and the findings both groups hit are marked. */
  confirm: z.boolean().optional(),
  /** For a search ad: the people who click go on to the page it opens, as a second test that waits for the first. */
  landing: z.boolean().optional(),
  /** For a social ad, a post or a banner set: up to two more versions, met by the same people in the same place. */
  versions: z.array(subjectInput).refine((v) => v.length <= 2, "Compare up to three versions.").optional(),
  /** The website's panel. Its people play the test, and remember its earlier ones. */
  panel: z.string().min(1).max(64).optional(),
  /** The website is a translation: only people who grew up with its language play the test, and think in it. */
  translated: z.object({ language: z.string().trim().min(2).max(10), /** The address of the original. */ from: z.string().trim().max(2000).optional() }).optional(),
  /** Leaves a website that refuses automated visits alone, as a competitor watch does. */
  polite: z.boolean().optional(),
  /** What the website is to whoever opens it. Set here from a portfolio or the link of a fundraiser (home.ts). */
  siteAs: z.enum(["portfolio", "fundraiser"]).optional(),
  /** Visitors go through the saved copy the website has, which only a person in the Mac app can choose. `ends`: a task that needs more than a copy has is over where the copy ends. */
  copy: z.object({ id: z.string().min(1).max(64), ends: z.boolean().optional() }).optional(),
  /** The competitor watch it is started for. */
  watch: z.string().min(1).max(64).optional(),
  /** What fills the blanks of a mass email, as far as the person says it: left as they are, or a text of their own by blank. Names, companies and the like come from each reader. */
  fills: z.object({ off: z.boolean().optional(), all: z.record(z.string().max(200), z.string().trim().min(1).max(300)).refine((a) => Object.keys(a).length <= 40, "Fill in up to 40 blanks.").optional() }).optional(),
  /** The test someone pressed Test again on. One that isn't of a website is compared with that test, and with no other. */
  again: z.string().min(1).max(64).optional(),
});
export type StartInput = z.input<typeof startInput>;
export type Start = Pick<Result<"web", "teams.get">, "defaults" | "use" | "models"> & Partial<Pick<Result<"web", "teams.get">, "pays" | "role">>;
const ONE_GROUP = "Confirming findings works with one test of one group.";
/** What a second group adds to the usual limit, rounded up to a hundred credits. */
const confirmLimit = (start: Pick<Start, "use" | "pays">, setup: { subject?: Pick<Subject, "type"> }, mac = false) => Math.ceil(confirmCost(costsOf(start.use, mac), likelyVisit(setup)));
/** Everyone a test sends, the second group included. */
export const peopleIn = (setup: Setup) => setup.personas.length + (setup.confirm?.personas.length ?? 0);
type TeamId = Args<"web", "runs.create">["team"];
type Source = Args<"web", "runs.create">["source"];
type PanelId = Args<"web", "panels.start">["panel"];

/** The set everyone starts with. A changed copy is stored under the same id the Mac app uses. */
export const EVERYDAY = "built-in";
export const readPeople = (json: string): Persona[] => { try { return groupPeople.parse(JSON.parse(json)) as Persona[]; } catch { return []; } };

/** Keeps a file the web server holds, the way the browser would: a place to send it, the file, then the team's record of it. */
export async function keep(who: { token: string; team: NonNullable<TeamId> }, file: { bytes: Uint8Array; mime: string; name: string }): Promise<string> {
  const where = await cloud("assets.uploadUrl", { token: who.token, team: who.team });
  const sent = await fetch(where, { method: "POST", headers: { "content-type": file.mime }, body: new Blob([file.bytes as BlobPart], { type: file.mime }), signal: AbortSignal.timeout(60_000) }).catch(() => null);
  const stored = sent?.ok ? ((await sent.json().catch(() => null)) as { storageId?: string } | null)?.storageId : undefined;
  if (!stored) return bad("The file didn’t arrive. Try again.");
  return await cloud("assets.add", { token: who.token, team: who.team, file: stored as never, name: file.name, mime: file.mime, size: file.bytes.byteLength });
}
/** A subject as asked for, with every check that needs no network. */
export function subjectShape(asked: StartInput["subject"]) {
  const found = startInput.shape.subject.safeParse(asked);
  if (!found.success) return bad(readable(found.error));
  const s = found.data;
  if (!s) return undefined;
  const ids = [...new Set(s.files)], text = s.text?.trim();
  // A search ad is all in its fields, and the feed, article, profile and prototype say in their own words what they need.
  const kind = kindFor({ type: s.type as Subject["type"], fields: s.fields });
  if (isWriting(s.type) && !text && !ids.length) return bad(NO_WORK);
  if (!isEverydayType(s.type) && !kind?.serp && !kind?.scene && !isMedia(s.type) && !isIdeas(s.type) && !text && !ids.length && !s.link) return bad("Add some text, a file or a link to test.");
  if (isIdeas(s.type) && s.link) return bad("Add the picture or the text itself. An address isn’t opened here.");
  const odd = isEverydayType(s.type) ? everydayTrouble({ ...s, text, files: ids }) : null;
  if (odd) return bad(odd);
  const most = mostFiles(s.type);
  if (most !== null && ids.length + (s.link ? 1 : 0) > most) return bad(`A test can have at most ${most} files.`);
  return { s, ids, text };
}
const NO_PAGES = "This Mac can’t play Page tests yet. Update climbOS, or run the test on climbOS servers.";
const NO_EMAILS = "This Mac can’t play email tests yet. Update climbOS, or run the test on climbOS servers.";
const NO_ADS = "This Mac can’t play search ad tests yet. Update climbOS, or run the test on climbOS servers.";
const NO_SOCIAL = "This Mac can’t play this kind of test yet. Update climbOS, or run the test on climbOS servers.";
const NO_DOCS = "This Mac’s climbOS app can’t play document tests yet. Update it, or run the test on climbOS servers.";
const NO_SCREEN_READER = "This Mac’s climbOS app can’t play people who use a screen reader yet. Update it, or run the test on climbOS servers.";
const NO_CONFIRM = "This Mac can’t confirm findings yet. Update climbOS, or run the test on climbOS servers.";
const NO_COPIES = "This Mac can’t play a saved copy yet. Update climbOS, or run the test on climbOS servers.";
const COPY_ALONE = "A saved copy is tested by itself: without a second website, a sign-in, a panel, a translation, trial conditions or a schedule.";
const NO_COPY = "This website has no saved copy any more. Save it again, then start the test.";
const NO_PANELS = "This Mac can’t play panel tests yet. Update climbOS, or run the test on climbOS servers.";
const PANEL_ALONE = "A panel test uses the panel alone.";
const LANDING_ONE_GROUP = "An ad-to-page test uses one group of people.";
const VERSIONS_ONE_GROUP = "A comparison of versions uses one group of people and nothing else.";
/** What is read, watched or heard part by part, and only on climbOS servers. */
const WORKS = Object.keys(KINDS).filter((k) => isRead(k));
/** The types whose versions can be started together. The others are compared from their report, or as websites. */
const VERSIONED = ["socialAd", "socialPost", "banner", "appListing", "youtube", ...WORKS];
/** What the Mac app said its helper plays, one word for each kind of scene. */
type MacPlays = { /** Page tests. */ macPages?: boolean; /** Newsletter and cold email tests. */ macEmails?: boolean; /** Search ad tests. */ macAds?: boolean; /** Social ad, post, banner, profile and prototype tests. */ macSocial?: boolean; /** Deck, proposal, one-pager, press release and job post tests. */ macDocs?: boolean; /** The types in MORE, and a translated page. */ macMore?: boolean; /** People who use a screen reader, in any test. */ macScreenReader?: boolean; /** What is met part by part: writing, video and sound, quick looks, ideas and shelves, with versions one after another. */ macReads?: boolean; /** A Competitor Battle. Whoever takes one in here asks this first. */ macBattles?: boolean; /** The types for jobs and everyday life, the speech too. */ macEveryday?: boolean; /** A test on a saved copy of a website. */ macCopies?: boolean };
/** Why a Mac or a chat app can't play this kind of test, or null when the Mac app said it can. */
export const macRefuses = (kind: Pick<Kind, "type" | "inbox" | "serp" | "scene" | "reads"> | undefined, by: MacPlays) =>
  isEverydayType(kind?.type) ? (by.macEveryday ? null : NO_EVERYDAY) : kind?.reads ? NO_SOCIAL : isMore(kind?.type) ? (by.macMore ? null : NO_MORE) : isDocument(kind?.type) ? (by.macDocs ? null : NO_DOCS) : kind?.scene ? (by.macSocial ? null : NO_SOCIAL) : kind?.serp ? (by.macAds ? null : NO_ADS) : kind?.inbox ? (by.macEmails ? null : NO_EMAILS) : by.macPages ? null : NO_PAGES;
/** Why a Mac can't play these people, or null. An older one would show the page to someone who is blind. */
export const macMisses = (people: Persona[], by: MacPlays) => (!by.macScreenReader && people.some((p) => p.need === "screenReader") ? NO_SCREEN_READER : null);
/** What an email test may be told besides its subject line, text, files and link. `seed` and `brand` are set here when it starts. */
const EMAIL_FIELDS = ["preview", "fromName", "fromAddress", "format", "seed", "brand"], PRODUCT_FIELDS = [...EMAIL_FIELDS, "moment", "company"], SERIES_FIELDS = ["fromName", "fromAddress", "gaps", "inbox", "subjects", "seed", "brand"];
/** An email from a link may be this big, like an uploaded one. */
const MOST_EMAIL = 10 * 1024 * 1024;
/** Seconds a link to an email's web version and the pictures it shows may take together. */
const LINK_SECONDS = 30;
const EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
/** A search ad's subject, with what its results page cost and where it came from. */
export async function adStart(who: Who, input: StartInput, model: string | undefined, kept?: Kept): Promise<AdStart> {
  const team = who.team ?? (await cloud("models.ofTeam", { token: who.token, team: null })).team;
  return await adSubject({ token: who.token, team, ...(who.chat ? { chat: who.chat } : {}) }, input, subjectShape(input.subject)!.s, model, kept);
}
/** The subjects of a start, and the devices they play on. `called`: something was written for it, so its cost counts. */
type Started = { subjects: Subject[]; devices: Devices; note?: string; called?: boolean };
/** A deck, proposal, one-pager or job post. Every check and the file's own bytes come before the gate, and the one paid call after it. */
async function docStart(who: Who, input: StartInput, gate: Gate | undefined, at: { host: string; tests: number }, model?: string): Promise<Started> {
  const team = who.team ?? (await cloud("models.ofTeam", { token: who.token, team: null })).team, here = { token: who.token, team, ...(who.chat ? { chat: who.chat } : {}) };
  const shape = subjectShape(input.subject)!, { subject, note } = await docChecked(here, input, shape), devices = input.devices ?? "mixed", { boardOf: from, seed } = shape.s.fields;
  // The gate says no when this start's test exists already: `create` then answers with that one.
  if (gate && !(await gate.ready(at))) return { subjects: [subject], devices, note };
  const got = await docWritten(here, subject, { model, kept: gate, from, seed });
  const said = [got.unread && OTHER_BOARD, shape.s.type === "jobPost" && !who.chat && !model && got.subject.fields.boardBy === "bank" && LOW_LIMIT_BOARD, note].filter(Boolean).join(" ");
  return { subjects: [got.subject], devices, note: said || undefined, called: got.called };
}
/**
 * A test with a scene of its own (a social ad, a post, banners, a profile, a prototype), or all versions of one, and the devices they play on.
 * Every version is checked before the gate is asked, and nothing outside is opened before the gate has said yes. They share the first one's seed and feed.
 */
async function socialStart(who: Who, input: StartInput, gate: Gate | undefined, at: { host: string; tests: number }): Promise<Started> {
  const team = who.team ?? (await cloud("models.ofTeam", { token: who.token, team: null })).team, here = { token: who.token, team }, mac = who.place === "mac";
  const [first, ...more] = [input.subject, ...(input.versions ?? [])].map((s) => subjectShape(s)!), feed = first!.s.fields.feed;
  if (feed && more.some((v) => v.s.fields.feed && v.s.fields.feed !== feed)) return bad("Every version must be shown in the same feed.");
  const seed = first!.s.fields.seed ?? randomBytes(4).toString("hex");
  const checked = await Promise.allSettled([first!, ...more.map((v) => ({ ...v, s: { ...v.s, fields: { ...v.s.fields, ...(feed ? { feed } : {}) } } }))].map((shape) => socialChecked(here, input, shape, { mac, seed })));
  // The first version's trouble is told first, whichever was read soonest.
  const subjects = checked.map((c) => { if (c.status === "rejected") throw c.reason; return c.value; });
  // What people see decides, so another title or file name doesn't make a version different.
  const same = sameVersions(subjects.map((v) => JSON.stringify({ ...v, title: "", files: v.files.map((f) => f.asset) })));
  if (same) return bad(same);
  const devices = sharedDevices(subjects, input.devices ?? "mixed");
  // The gate says no when this start's test exists already: `create` then answers with that one.
  if (gate && !(await gate.ready(at))) return { subjects, devices };
  return { subjects: await Promise.all(subjects.map((s) => socialFetched(s, { mac }))), devices };
}
/**
 * An app listing, video, AI answer, brand voice or support test, or all versions of a listing or a video. Every check comes before the gate, and the one paid call after it:
 * the versions share the first one's seed and the others around it.
 */
async function moreStart(who: Who, input: StartInput, gate: Gate | undefined, at: { host: string; tests: number }, model?: string): Promise<Started> {
  const team = who.team ?? (await cloud("models.ofTeam", { token: who.token, team: null })).team, here = { token: who.token, team, ...(who.chat ? { chat: who.chat } : {}) }, devices = input.devices ?? "mixed";
  const shapes = [input.subject, ...(input.versions ?? [])].map((s) => subjectShape(s)!), { shelfOf: from, seed: asked } = shapes[0]!.s.fields, seed = asked ?? randomBytes(4).toString("hex");
  const checked = await Promise.allSettled(shapes.map((shape) => moreChecked(here, input, shape, { chat: Boolean(who.chat), seed })));
  // The first version's trouble is told first, whichever was read soonest.
  const own = checked.map((c) => { if (c.status === "rejected") throw c.reason; return c.value; }), first = own[0]!;
  // They are met for the same search, so the first one's counts for all.
  const shared = Object.fromEntries(["term", "topic"].flatMap((k) => (first.fields[k] ? [[k, first.fields[k]!]] : []))), subjects = own.map((v) => ({ ...v, fields: { ...v.fields, ...shared } }));
  // What people see decides, so another file name doesn't make a version different.
  const seen = (v: Subject) => JSON.stringify([v.title, v.text, Object.entries(v.fields).filter(([k]) => k !== "icon").sort(), v.files.map((f) => [f.asset, f.name === v.fields.icon])]);
  const same = sameVersions(subjects.map(seen));
  if (same) return bad(same);
  // The gate says no when this start's test exists already: `create` then answers with that one.
  if (gate && !(await gate.ready({ ...at, needs: [first.type] }))) return { subjects, devices };
  const got = await moreWritten(here, subjects, { model, kept: gate, from, seed: asked });
  const said = [got.unread && OTHER_SHELF, lookOf(first.type) && !who.chat && !model && got.subjects[0]!.fields.shelfBy === "bank" && LOW_LIMIT_SHELF].filter(Boolean).join(" ");
  return { subjects: got.subjects, devices, note: said || undefined, called: got.called };
}
/** What the works of one start take with this team's models, one after the other: a version may be longer than the first. */
async function readingsOf(start: Pick<Start, "use">, works: Work[], mac: boolean): Promise<Reading[]> {
  const model = works.some((w) => w.seconds !== undefined) ? (await listener()).model : undefined;
  return works.map((w) => readingOf(start.use, { type: w.subject.type, form: w.form, looks: w.looks, parts: w.parts, mac, ...(w.seconds === undefined ? {} : { listen: { seconds: w.seconds, model } }) }));
}
/** What a test will take, in whole credits, all versions together. `aside` has to be free before listening starts, and what listening doesn't take of it comes back. It never takes more than its limit. */
export type Takes = { credits: number; credits_at_most: number; listening?: number; aside?: number };
function takesOf(readings: Reading[], people: number, limit: number): Takes {
  const credits = (of: (r: Reading) => number) => Math.ceil(readings.reduce((n, r) => n + of(r), 0) * 100 - 1e-6);
  return { credits: credits((r) => readingCost(r, people).likely), credits_at_most: Math.min(credits((r) => readingCost(r, people).most), Math.round(limit * 100)), ...(readings.some((r) => r.aside !== undefined) ? { listening: credits((r) => r.listening ?? 0), aside: credits((r) => r.aside ?? 0) } : {}) };
}
/** The works of a start, read from their own files: what was written, or what was prepared of a video or a recording. All of them are of one type. */
const readWorks = async (who: Pick<Who, "token" | "team" | "chat" | "dry">, shapes: NonNullable<ReturnType<typeof subjectShape>>[]): Promise<Work[]> => {
  const here = { token: who.token, team: await teamOf(who) }, works = isMedia(shapes[0]!.s.type) ? await mediaOfAll(here, shapes) : isIdeas(shapes[0]!.s.type) ? await ideasOf(here, shapes) : await worksOf(here, shapes, who.dry ? undefined : (file) => keep(here, file)), long = who.chat ? Math.max(...works.map((w) => Number(w.subject.fields.words) || 0)) : 0;
  return long > MOST_BY_CHAT ? bad(TOO_LONG_FOR_CHAT(long)) : works;
};
const sceneStart = (who: Who, input: StartInput, gate: Gate | undefined, at: { host: string; tests: number }, model?: string): Promise<Started> =>
  isMore(input.subject?.type) ? moreStart(who, input, gate, at, model) : docScene(input.subject?.type as Subject["type"]) ? docStart(who, input, gate, at, model) : socialStart(who, input, gate, at);
/** Puts a subject into its test. A live prototype is played at its own address, everything else on the scene's. */
export const placed = (setup: Setup, subject: Subject, devices: Devices): void => { Object.assign(setup, { subject, devices, url: KINDS[subject.type]?.live?.(subject) ? subject.link! : SCENE_URL }); };
/**
 * What the test is about: the team's own uploaded files, and a link fetched once now. Nothing here holds credit.
 * A text link becomes the page's own text; the kind refuses a file its scene can't show.
 * Done once for an audience test, which then shares it between its groups.
 */
export async function subjectOf(who: Who, input: StartInput, o: { /** Writes a search ad's results page, or the other posts around a job post. Without it the built-in ones are used. */ model?: string } = {}): Promise<Subject | undefined> {
  const shape = subjectShape(input.subject);
  if (!shape) return undefined;
  const { s, ids } = shape, kind = kindFor({ type: s.type as Subject["type"], fields: s.fields });
  if (kind.serp) return (await adStart(who, input, o.model)).subject;
  if (isRead(s.type)) return (await readWorks(who, [shape]))[0]!.subject;
  let text = shape.text;
  // A test with no team named goes to the person's current one.
  const team = who.team ?? (await cloud("models.ofTeam", { token: who.token, team: null })).team, here = { token: who.token, team };
  if (kind.scene && isMore(kind.type)) return await moreSubject({ ...here, ...(who.chat ? { chat: who.chat } : {}) }, input, shape, { model: o.model });
  if (docScene(kind.type)) return await docSubject({ ...here, ...(who.chat ? { chat: who.chat } : {}) }, input, shape, { model: o.model });
  if (kind.scene) return await socialSubject(here, input, shape, { mac: who.place === "mac" });
  if (s.type === "sequence") return await seriesPictured(here, await seriesChecked(here, input, shape));
  if (kind.inbox) return await emailSubject(here, input, shape);
  if (s.link && namesOffice(s.link)) return bad(SHOWN);
  const own = ids.length ? await cloud("assets.info", { ...here, ids }) : [];
  if (own.length !== ids.length) return bad("One of those files isn’t available. Upload it again.");
  const files = ids.map((id) => { const f = own.find((o) => o.id === id)!; return { name: f.name, mime: f.mime, size: f.size, asset: id }; });
  if (files.some((f) => !kind.shows(f.mime))) return bad(SHOWN);
  // Before a link is opened, and again with its picture before that is kept.
  await checkPagePictures(here, files);
  if (s.link) {
    const got = await fetchLink(s.link, (m) => m === "text/plain" || kind.shows(m));
    if (got.mime === "text/plain") {
      const read = (() => { try { return new TextDecoder(got.charset ?? "utf-8"); } catch { return new TextDecoder(); } })();
      text = [text, read.decode(got.bytes).trim()].filter(Boolean).join("\n\n");
      if (!text && !files.length) return bad("That link has no text in it. Upload a file or paste the text.");
      if (text.length > MOST_TEXT) return bad("That text is over 100,000 characters. Paste the part you want tested.");
    } else {
      if (anySize(got.bytes) || got.mime.startsWith("image/")) await checkPagePictures(here, files, [got]);
      files.push({ name: got.name, mime: got.mime, size: got.bytes.byteLength, asset: await keep(here, got) });
    }
  }
  return { type: s.type as Subject["type"], title: s.title ?? "", ...(text ? { text } : {}), files: apart(files), ...(s.link ? { link: s.link } : {}), fields: isEverydayType(s.type) ? { ...everydayFields(s.fields, ["form", "fromName", "to"], (t) => cut(oneLine(t), MOST_TO)), ...(s.fields.named ? { named: s.fields.named } : {}), brand: brandAt(input.url) } : s.fields };
}
/** The pictures at these addresses, fetched once now and kept with where they came from. Those that fail are left out. */
async function keptPictures(here: { token: string; team: NonNullable<TeamId> }, urls: string[], seconds?: number): Promise<SubjectFile[]> {
  const kept = await Promise.allSettled((await fetchImages(urls, seconds)).map(async (p, n) => {
    const name = `remote-${n + 1}.${EXTENSIONS[p.mime]}`;
    return { name, mime: p.mime, size: p.bytes.byteLength, asset: await keep(here, { bytes: p.bytes, mime: p.mime, name }), source: p.url };
  }));
  return kept.flatMap((k) => (k.status === "fulfilled" ? [k.value] : []));
}
/**
 * A sequence: three to seven emails, each a file with its own subject line, in the order they are sent. A From that was typed is every email's; else each has its file's.
 * Every email is read and checked here, before a picture is fetched. `pictures` are the addresses of all of them, which share one cap and take turns so that no email has them all.
 */
export async function seriesChecked(here: { token: string; team: NonNullable<TeamId> }, input: StartInput, { s, ids, text }: NonNullable<ReturnType<typeof subjectShape>>): Promise<{ subject: Subject; pictures: string[] }> {
  const type = "sequence" as const, given = s.fields, unknown = Object.keys(given).find((k) => !SERIES_FIELDS.includes(k));
  if (unknown) return bad(`An email sequence test can’t use ${unknown}. Use fromName, fromAddress, gaps, inbox or subjects.`);
  if (given.seed !== undefined && !/^[0-9a-f]{8}$/.test(given.seed)) return bad("seed: use 8 hex digits, such as 0a1b2c3d.");
  const trouble = moreTrouble({ type, text, link: s.link, files: ids.map(() => ({})), fields: given });
  if (trouble) return bad(trouble);
  const files = apart((await filesOf(here, ids)).map((f) => ({ ...f, mime: mimeOf(f.name, f.mime) })));
  if (files.some((f) => !EMAILS.includes(f.mime))) return bad("A sequence is .eml or .html files. Upload each email as one of those.");
  const bytes = await readFiles(here, files), typed = Object.fromEntries((["fromName", "fromAddress"] as const).flatMap((k) => (filled(given[k]) ? [[k, oneLine(given[k]!)]] : []))), emails: Email[] = [];
  // One line per email. An .html file has no subject line of its own, so what was typed counts, then its <title>. An .eml keeps the one it was sent with.
  const lines = given.subjects === undefined ? [] : given.subjects.split("\n"), subjects: string[] = [];
  if (lines.length > files.length) return bad("subjects: give one line for each email, in order. Leave a line empty for an .eml file, which has its own.");
  for (const [i, f] of files.entries()) {
    const html = f.mime === "text/html", subject = html ? cut(oneLine(lines[i] ?? "") || oneLine(titleOf(decodeHtml(bytes[i]!))), MOST_NAMED) : "";
    const called = `“${cut(f.name, 60)}”`, email = await emailOf({ type, title: subject, files: [], fields: typed }, [{ name: f.name, mime: f.mime, bytes: bytes[i]! }]).catch((e: Error) => bad(e.message === TOO_BIG ? TOO_BIG : `${called} couldn’t be read. Upload it again.`));
    if (!email.subject.trim()) return bad(noSubject(cut(f.name, 60), html));
    if (!email.fromAddress.trim()) return bad(NO_SENDER);
    if (!ADDRESS.test(email.fromAddress.trim())) return bad(BAD_SENDER);
    subjects.push(subject);
    emails.push(email);
  }
  const each = emails.map((e) => picturesOf(e)), turns = Array.from({ length: Math.max(...each.map((p) => p.length)) }, (_, n) => each.flatMap((p) => p[n] ?? [])).flat();
  const site = webAddress(input.url ?? ""), title = oneLine(s.title ?? "") || cut(oneLine(emails[0]!.subject), 200);
  const gaps = (filled(given.gaps) ? gapsOf(given.gaps!, files.length)! : readSeries({ type, title, files, fields: {} }).gaps).join(",");
  return { pictures: [...new Set(turns)], subject: { type, title, files, fields: { ...typed, gaps, ...(subjects.some(Boolean) ? { subjects: subjects.join("\n") } : {}), inbox: given.inbox === "work" ? "work" : "personal", seed: given.seed ?? randomBytes(4).toString("hex"), brand: site ? hostOf(site) : "" } } };
}
/** The same with its pictures fetched and kept. */
export const seriesPictured = async (here: { token: string; team: NonNullable<TeamId> }, { subject, pictures }: Awaited<ReturnType<typeof seriesChecked>>): Promise<Subject> => ({ ...subject, files: apart([...subject.files, ...(await keptPictures(here, pictures))]) });
/**
 * A newsletter, cold or product email: one email from pasted text, one .eml or .html file, or a link to its web version.
 * The subject line and From come from what was typed, else from the file. The pictures it links to are fetched once now
 * and kept with the address they came from; those that fail show as "Image not shown".
 */
async function emailSubject(here: { token: string; team: NonNullable<TeamId> }, input: StartInput, { s, ids, text }: NonNullable<ReturnType<typeof subjectShape>>): Promise<Subject> {
  const kind = kindFor({ type: s.type as Subject["type"], fields: s.fields }), fields = { ...s.fields };
  const product = s.type === "productEmail", more = isEverydayType(s.type) ? OWN_FIELDS[s.type]! : [], unknown = Object.keys(fields).find((k) => !(product ? PRODUCT_FIELDS : EMAIL_FIELDS).includes(k) && !more.includes(k));
  if (unknown) return bad(`An email test can’t use ${unknown}. Use preview, fromName, fromAddress${product ? ", moment, company" : more.map((m) => `, ${m}`).join("")} or format.`);
  for (const k of more) { const v = cut(oneLine(fields[k] ?? ""), MOST_TO); if (v) fields[k] = v; else delete fields[k]; }
  if (fields.format !== undefined && fields.format !== "text" && fields.format !== "html") return bad("format: use text or html.");
  if (fields.seed !== undefined && !/^[0-9a-f]{8}$/.test(fields.seed)) return bad("seed: use 8 hex digits, such as 0a1b2c3d.");
  const own = ids.length ? await cloud("assets.info", { ...here, ids }) : [];
  if (own.length !== ids.length) return bad("One of those files isn’t available. Upload it again.");
  // A browser often gives an .eml no type: its name says what it is.
  const files: SubjectFile[] = ids.map((id) => { const f = own.find((o) => o.id === id)!; return { name: f.name, mime: mimeOf(f.name, f.mime), size: f.size, asset: id }; });
  if (files.some((f) => !EMAILS.includes(f.mime))) return bad(shownFor(kind));
  if (files.length + (s.link ? 1 : 0) > 1) return bad("Add one email: an .eml or .html file, pasted text or a link.");
  const read: EmailFile[] = [];
  if (files.length) {
    const found = await cloud("assets.sources", { ...here, ids });
    for (const f of files) {
      const at = found.find((x) => x.id === f.asset);
      const got = at && (await fetch(at.url, { signal: AbortSignal.timeout(30_000) }).catch(() => null));
      if (!got?.ok) return bad("One of those files isn’t available. Upload it again.");
      read.push({ name: f.name, mime: f.mime, bytes: new Uint8Array(await got.arrayBuffer()) });
    }
  }
  // A link and the pictures it shows share one 30-second wait.
  let page: { bytes: Uint8Array; mime: string; name: string } | undefined;
  const began = Date.now();
  if (s.link) {
    const got = await fetchPublic(s.link, { allowed: (m) => m === "text/html", most: MOST_EMAIL, seconds: LINK_SECONDS, accept: "text/html", shown: shownFor(kind) });
    page = { bytes: htmlInCharset(got.bytes, got.charset), mime: got.mime, name: /\.html?$/i.test(got.name) ? got.name : `${got.name}.html` };
    read.push(page);
  }
  let email: Email;
  try { email = await emailOf({ type: s.type as Subject["type"], title: s.title ?? "", ...(text ? { text } : {}), files: [], fields }, read); } catch (e) {
    return bad((e as Error).message === TOO_BIG ? TOO_BIG : "That email couldn’t be read. Upload it again or paste it.");
  }
  const title = cut(email.subject.trim(), 200), from = email.fromAddress.trim();
  if (!title) return bad("Add the subject line.");
  if (!from) return bad("Type the address this email is sent from.");
  if (!ADDRESS.test(from)) return bad(addressWhy(kind.type));
  // Everything is checked: now the link's page and the pictures are kept.
  if (page) files.push({ name: page.name, mime: page.mime, size: page.bytes.byteLength, asset: await keep(here, page) });
  files.push(...(await keptPictures(here, picturesOf(email, s.link), s.link ? LINK_SECONDS - (Date.now() - began) / 1000 : undefined)));
  const site = webAddress(input.url ?? "");
  // Journalists are asked about one email once the visit is over, and its sender names it. An .eml says who that is, so nobody has to type it.
  if (s.type === "pressRelease") Object.assign(fields, { fromAddress: from, ...(oneLine(email.fromName) ? { fromName: cut(oneLine(email.fromName), 200) } : {}) });
  // A product email says who the reader signed up with or bought from.
  if (fields.company !== undefined) { fields.company = cut(oneLine(fields.company), MOST_NAMED); if (!fields.company) delete fields.company; }
  return {
    type: s.type as Subject["type"], title, ...(text ? { text } : {}), files: apart(files), ...(s.link ? { link: s.link } : {}),
    fields: { ...fields, seed: fields.seed ?? randomBytes(4).toString("hex"), brand: site ? hostOf(site) : "" },
  };
}
/** The preview and text of a stored email test, read again from its pasted text or own file. Pictures fetched from it are left out. */
export async function emailOfTest(here: { token: string; team: NonNullable<TeamId> }, subject: Subject): Promise<{ preview: string; text: string }> {
  const own = subject.files.filter((f) => f.source == null && EMAILS.includes(f.mime)), read: EmailFile[] = [];
  if (own.some((f) => f.size > MOST_EMAIL)) return bad(TOO_BIG);
  if (own.length) {
    const found = await cloud("assets.sources", { ...here, ids: own.map((f) => f.asset) });
    for (const f of own) {
      const at = found.find((x) => x.id === f.asset), got = at && (await fetch(at.url, { signal: AbortSignal.timeout(30_000) }).catch(() => null));
      if (!got?.ok) return bad("This email’s file isn’t available any more.");
      if (Number(got.headers.get("content-length")) > MOST_EMAIL) { void got.body?.cancel().catch(() => {}); return bad(TOO_BIG); }
      read.push({ name: f.name, mime: f.mime, bytes: new Uint8Array(await got.arrayBuffer()) });
    }
  }
  const email = await emailOf({ ...subject, files: [] }, read).catch(() => bad("This email couldn’t be read again."));
  return { preview: previewOf(email), text: email.text ?? textOf(email.html ?? "") };
}
/** Checks what was asked for and turns it into the engine's setup. */
export type Who = { token: string; team: TeamId; /** Only what it would take is asked, so nothing is stored. */ dry?: boolean; signedIn?: boolean; /** Played by the Mac app, which can also reach websites on its own network. */ place?: "cloud" | "mac"; /** The chat app that plays the visitors. */ chat?: string; /** The report is wanted in another language too. Only an audit request says so, and pays for it from its own limit. */ reportIn?: Setup["reportIn"]; /** The Mac app said it plays the second group that confirms findings. */ macConfirm?: boolean; /** And that the people of a panel are told what they remember there, and leave a memory. */ macPanels?: boolean } & MacPlays;
/** The copy a website has now, as a test names it, and the page visitors start on. Throws when a task can't be done in it, unless it may end where the copy does. */
async function copyOn(who: Pick<Who, "token" | "team">, url: string, o: { task?: string; goal?: Setup["goal"]; ends?: boolean } = {}): Promise<{ url: string; copy: NonNullable<Setup["copy"]>; note?: string }> {
  const c = await cloud("copies.ofHost", { token: who.token, team: await teamOf(who), host: hostOf(url) });
  if (!c) return bad(NO_COPY);
  const find = pageFinder(c.list.map((p) => [p.url])), has = (page: string) => c.list.some((p) => onPage(p.url, page)), cant = o.task === undefined || o.ends ? null : copyCantDo(o.task, o.goal, has), there = find(url) !== null;
  if (cant) return bad(cant);
  return { url: there ? url : c.url, copy: { id: c.id, at: new Date(c.at).toISOString(), pages: c.pages, ...(o.ends && o.task !== undefined ? { ends: true as const } : {}) }, ...(there || new URL(url).pathname === "/" ? {} : { note: "That page isn’t in the saved copy, so visitors start at its first page." }) };
}
/** `ready` is asked once every other check on a search ad, a social or a document test has passed, before anything is fetched or paid for. False when its test exists already. */
type Gate = Kept & { ready(test: { host: string; tests: number; /** What a climbOS server has to play for it, beyond a website. */ needs?: string[] }): Promise<boolean> };
/** Said before “Fix and test again” starts, and with its answer, when the stored results page can't be shown again. */
export const OTHER_PAGE_VERSIONS = "climbOS couldn’t read the earlier test’s results page, so every version shows the same new one.";
/** Said with the answer when `resultsOf` named a test whose page couldn't be used, since the two ads then meet different others. */
export const OTHER_PAGE = "climbOS couldn’t reuse the earlier test’s results page, so this test shows a different one.";
/** The same for a job post test and the other posts of the test `boardOf` named. */
export const OTHER_BOARD = "climbOS couldn’t reuse the earlier test’s other posts, so this test shows different ones.";
/** Why a job post test has the built-in posts when the writing call doesn't fit under its limit (lib/ad-limits.ts). */
export const LOW_LIMIT_BOARD = "The limit is too low to have the other posts written, so this test shows climbOS’s built-in ones, in English only.";
export const OTHER_SHELF = "climbOS couldn’t reuse what stood around the earlier test, so this test shows different ones.";
/** Of a listing or video test, when its limit leaves no room for the one writing call. */
export const LOW_LIMIT_SHELF = "The limit is too low to have the others around it written, so this test shows climbOS’s built-in ones, in English only.";
export { pageCost, pageFits };
/** Whether something is written on the team's credit before the test starts: a search ad's results page, the other posts around a job post, or the other apps or videos around a listing or a video. */
const isWritten = (type?: string) => type === "searchAd" || type === "jobPost" || lookOf(type) !== null;
/** One test's share of such a test's limit (lib/ad-limits.ts). A chat app has nothing written, so its tests share all of it. */
export const shareOf = (who: Who, start: Pick<Start, "use" | "pays">, total: number, tests: number, type?: string): { each: number; model?: string } => {
  if (who.chat) return { each: splitLimit(total, tests) };
  const t = { costs: costsOf(start.use, who.place === "mac") }, { each, writes } = adShare(t, total, tests, writingCost(type, t));
  return writes ? { each, model: start.use.prepare } : { each };
};
const isAd = (type?: string) => KINDS[type as Subject["type"]]?.serp === true;
/** A test drawn by a scene of its own: a social ad, a post, banners, a profile, a prototype, or any document but a press release. */
const isSocial = (type?: string) => KINDS[type as Subject["type"]]?.scene !== undefined;
/** A group of people by its id: the team's own copy, or the built-in one. */
export async function groupOf(who: Pick<Who, "token" | "team">, id: string): Promise<{ id: string; name: string; people: Persona[] }> {
  const sets = await cloud("runs.sets", { token: who.token, team: who.team });
  const chosen = sets.find((s) => s.id === id);
  const original = builtIn.find((b) => b.id === id);
  if ((!original && !chosen) || chosen?.hidden) return bad("That group of visitors doesn’t exist.");
  const all = chosen ? readPeople(chosen.people) : original!.people;
  if (!all.length) return bad(`${chosen?.name || original?.name || "That group"} has no people yet. Add some on the People page.`);
  return { id, name: chosen?.name || original?.name || "Visitors", people: all };
}
/** The team, also for a key, which belongs to one and doesn't name it. */
export const teamOf = async (who: Pick<Who, "token" | "team">) => who.team ?? (await cloud("models.ofTeam", { token: who.token, team: null })).team;
/** A panel's people as they were saved, and what each remembers. */
async function panelOf(who: Who, id: string, host: string) {
  const p = await cloud("panels.start", { token: who.token, team: await teamOf(who), panel: id as PanelId });
  if (p.host !== host) return bad("This panel belongs to another website.");
  const all = readPeople(p.people);
  if (!all.length) return bad("This panel’s people can’t be read. Retire it and make a new one.");
  // Each panel is an audience of its own, so a new one is never compared with the one it replaced.
  return { id: `panel:${id}`, name: p.name, people: all, remembers: p.remembers };
}
/**
 * `resolved` is a subject read already, or a stand-in when only the free checks are wanted; its caller also splits the limit.
 * A search ad and a social test are read last, after everything here has passed; what they open outside waits for the gate's yes.
 */
export async function prepare(who: Who, input: StartInput, start: Start, resolved?: Subject, gate?: Gate) {
  const found = startInput.safeParse(input);
  if (!found.success) return bad(readable(found.error));
  if (found.data.battle) return await battlePrepared(who, { ...found.data, battle: found.data.battle }, start, (id) => groupOf(who, id), (people) => macMisses(people, who), EVERYDAY);
  const { defaults, use, models: chooses, pays } = start, i = found.data, url = i.subject && isNamed(i.url) ? i.url : address(i.url, /* Nobody visits the website of a saved copy, so it may be one that only a Mac can reach. */ who.place === "mac" || Boolean(i.copy)), social = isSocial(i.subject?.type), others = i.versions ?? [], mac = who.place === "mac";
  if (i.panel) {
    if (i.sets?.length || i.confirm || i.other || others.length || i.landing) return bad(PANEL_ALONE);
    if (i.quick) return bad("A panel test uses everyone on the panel. Turn off Quick check.");
    if ((who.place === "mac" || who.chat) && !who.macPanels) return bad(NO_PANELS);
  }
  if (others.length) {
    if (!VERSIONED.includes(i.subject?.type ?? "")) return bad("Only social ads, social posts, banners, app listings and videos can be compared as versions here.");
    if (others.some((v) => v.type !== i.subject!.type)) return bad("Each version must be the same kind of test.");
    if ((who.place === "mac" || who.chat) && !(who.macReads && KINDS[i.subject!.type as Subject["type"]]?.reads)) return bad("A comparison of versions runs on climbOS servers.");
    if (i.confirm || i.landing || new Set(i.sets).size > 1) return bad(VERSIONS_ONE_GROUP);
  }
  if (social && start.role === "viewer") throw new CloudError("forbidden", "Viewers can’t start tests. Ask a member to do it.");
  if (social && who.signedIn) return bad("Only a website test can sign in.");
  // Free to say, so it comes before anything is looked up.
  if (isDocument(i.subject?.type) && i.mode === "task") return bad(NO_TASK);
  if (isMore(i.subject?.type) && i.mode === "task") return bad(NO_TASK_HERE);
  if ((isEverydayType(i.subject?.type) || i.siteAs) && (i.mode === "task" || i.task.trim())) return bad(NO_TASK_EVERYDAY);
  if (i.siteAs && (i.other || i.condition || i.translated)) return bad("This type of test looks at one website, as it is.");
  if (i.siteAs && (who.place === "mac" || who.chat) && !who.macEveryday) return bad(NO_EVERYDAY);
  if (i.copy) {
    if (i.subject || i.siteAs || i.other || others.length || i.condition || i.translated || i.polite || i.panel || i.watch || who.signedIn) return bad(COPY_ALONE);
    if ((mac || who.chat) && !who.macCopies) return bad(NO_COPIES);
  }
  if (isIdeas(i.subject?.type) && i.quick) return bad(NO_QUICK);
  // Before the Mac's own word, since no newer app could play it either.
  if (i.subject?.type === "aiAnswer" && who.chat) return bad(NOT_IN_CHAT);
  if (i.translated) {
    if (i.subject) return bad("Only a website can be tested as a translation.");
    if (i.panel) return bad("A translated page is read by a group of people. A panel can’t test it.");
    const trouble = languageTrouble(i.translated.language);
    if (trouble) return bad(trouble);
  }
  if (i.landing) {
    if (!isAd(i.subject?.type)) return bad("Only an ad test can go on to its landing page.");
    if (who.place === "mac" || who.chat) return bad("An ad-to-page test runs on climbOS servers. Test the ad here, then the page.");
    if (i.confirm || new Set(i.sets).size > 1) return bad(LANDING_ONE_GROUP);
    if (who.signedIn) return bad("An ad-to-page test can’t sign in to the website.");
  }
  if (i.confirm && i.other) return bad(ONE_GROUP);
  if (i.subject && i.other) return bad("Only a website can be compared with another.");
  // A Mac app's helper plays a page only when that app says so; a 1.7.1 build without it exists. Emails and ads need their own word.
  const refused = i.subject && (who.place === "mac" || who.chat) && !(who.macReads && KINDS[i.subject.type as Subject["type"]]?.reads && !isEverydayType(i.subject.type)) ? macRefuses(KINDS[i.subject.type as Subject["type"]], who) : null;
  if (refused) return bad(refused);
  if ((i.translated || (i.polite && !i.subject)) && (who.place === "mac" || who.chat) && !who.macMore) return bad(NO_MORE);
  // Free to check, so it comes before anything is looked up.
  const ad = isAd(i.subject?.type) ? checkedAd(i, i.subject!) : undefined, opens = ad && address(ad.fields.finalUrl!, who.place === "mac");
  // A Mac app that doesn't say it confirms findings would play the first group and leave the second waiting.
  if (i.confirm && (who.place === "mac" || who.chat) && !who.macConfirm) return bad(NO_CONFIRM);
  const other = i.other && address(i.other.url);
  // A condition is told in a website's words, such as "You looked around this site", so it stays with full website tests.
  if (i.condition && (i.quick || other || i.subject)) return bad("Trial conditions work with a full test of one website.");
  if (other === url) return bad("Type two different addresses.");
  const more = (i.other?.more ?? []).map((m) => m.trim()).filter(Boolean).map((m) => address(m));
  if (more.length && i.other?.relation !== "competitor") return bad("Two versions are compared on their own. Add more addresses to a competitor comparison.");
  if (new Set([url, other, ...more]).size !== more.length + 2) return bad("Type a different address for each website.");
  if (!chooses && (i.visitorModel || i.reportModel)) return bad("This team can’t choose the AI model. Leave visitor_model and report_model out.");
  // A prototype is tried like a website, with a task when there is one. Everything else is met for a reason.
  const screens = KINDS[i.subject?.type as Subject["type"]]?.scene === "screens";
  if (i.mode === "task" && !i.task.trim() && (!i.subject || screens)) return bad("Type the task for the visitors.");
  const panel = i.panel ? await panelOf(who, i.panel, homeOf(url)) : null, fits = i.siteAs ?? (isEverydayType(i.subject?.type) ? (i.subject!.type as SubjectType) : null), group = panel ?? (await groupOf(who, i.set ?? (fits ? usualReaders(fits).set : EVERYDAY))), language = i.translated?.language, read = language ? group.people.filter((p) => reads(p, language)) : group.people;
  // Where there is only a picture, the next ones take the place of whoever is blind.
  const seen = [i.subject, ...others].flatMap((s) => (isIdeas(s?.type) ? [{ type: s.type, text: s.text ?? "", fields: s.fields }] : [])).filter(onlySeen)[0], all = seen ? sees(seen, read) : read;
  if (seen && !all.length) return bad(ALL_BLIND(group.name));
  if (language && !all.length) return bad(noReaders(language));
  // The second group is 3 others from the same set, with faces of their own.
  const first = panel ? all : testPeople(all, i.count ?? defaults.visitorCount, i.quick === true), second = i.confirm ? confirmPeople(all, first) : [], faced = withFaces([...first, ...second]);
  if (isMore(i.subject?.type)) {
    const trouble = moreTrouble({ ...i.subject!, files: i.subject!.files.map(() => ({})), people: first.length + (i.subject!.type === "aiAnswer" ? second.length : 0) });
    if (trouble) return bad(trouble);
  }
  // Known without the subject, so nothing is fetched or stored for people this Mac can't play.
  const missed = who.place === "mac" || who.chat ? macMisses(faced, who) : null;
  if (missed) return bad(missed);
  const works = isRead(i.subject?.type) && !resolved ? await readWorks(who, [i.subject!, ...others].map((s) => subjectShape(s)!)) : null, readings = works && (await readingsOf(start, works, mac));
  const subject = i.subject ? (resolved ?? ad ?? works?.[0]!.subject ?? (social ? standIn(i.subject) : await subjectOf(who, input))) : undefined;
  const audience = { set: group.id, name: cut(group.name, 80) };
  const usual = defaults.spendLimit / DOLLAR, plain = i.quick ? Math.min(usual, quickLimit(i.subject?.type, i.subject?.fields?.form) * (1 + others.length)) : usual, /* A long book takes more than most tests, so the usual limit makes room for it, as on the form. */ base = readings ? Math.max(plain, roomFor(readings.reduce((n, r) => n + readingCost(r, first.length).likely, 0), Math.max(...readings.map((r) => r.aside ?? 0)), readings.length)) : plain, /* An ad and its landing page share one limit, so the usual one counts twice, as on the form. */ total = i.spendLimit ?? (i.landing ? Math.min(500, base * 2) : base) + (i.confirm ? readings ? Math.ceil(confirmReading(readings[0]!, costsOf(use, mac).prepare)) : confirmLimit({ use, pays }, { subject }, mac) : 0);
  if (i.landing && !(splitLimit(total, 2) >= MIN_LIMIT)) return bad(`A limit of ${limitSaid(total)} is too low for an ad and its landing page. Each needs at least ${limitSaid(MIN_LIMIT)}.`);
  const tests = i.landing ? 2 : 1 + others.length, share = isWritten(i.subject?.type) && !resolved ? shareOf(who, { use, pays }, total, tests, i.subject!.type) : null;
  if (others.length && !(splitLimit(total, tests) >= MIN_LIMIT)) return bad(`A limit of ${limitSaid(total)} is too low for ${tests} versions. Each needs at least ${limitSaid(MIN_LIMIT)}.`);
  let limit = share?.each ?? (others.length ? splitLimit(total, tests) : total), note: string | undefined;
  // Page tests use reasons to read; a task and a goal are for websites, and blind mode for those and documents.
  // A customer who gets a reply has asked for it already, and people come to a store, a video app or an assistant for something.
  const asIs = isDocument(subject?.type) || (isMore(subject?.type) && lookOf(subject?.type) === null && subject?.type !== "aiAnswer");
  const mode = subject?.type === "support" || noReason(subject?.type) ? "blind" : subject && !screens && !asIs ? "motivation" : i.mode;
  const page = i.goal?.page, text = i.goal?.text, goal = !subject && mode === "task" && (page || text) ? { ...(page ? { page } : {}), ...(text ? { text } : {}) } : undefined;
  if (i.confirm && !second.length) return bad("Confirming findings needs 3 more people from this group who aren’t in the test already. Choose fewer visitors or a bigger group.");
  const on = i.copy ? await copyOn(who, url, mode === "task" ? { task: i.task, goal, ends: i.copy.ends } : {}) : null;
  if (on?.note) note = on.note;
  const setup: Setup = {
    url: subject ? SCENE_URL : (on?.url ?? url), mode, task: mode === "task" ? i.task.trim() : "", devices: /* A message that isn't an email comes in on a phone, whatever somebody else reads on. */ i.subject?.type === "message" && i.subject.fields.form !== "email" ? "phone" : i.devices, personas: faced.slice(0, first.length), signedIn: who.signedIn === true, spendLimit: limit,
    ...(who.chat ? { visitorModel: `chat/${who.chat}`, reportModel: `chat/${who.chat}`, prepareModel: `chat/${who.chat}`, parallelVisitors: 1 }
      : { visitorModel: i.visitorModel ?? use.visitors, reportModel: i.reportModel ?? use.report, prepareModel: use.prepare, situationModel: use.situations, checkModel: i.reportModel ?? use.check, parallelVisitors: i.parallel ?? defaults.parallel }),
    ...(i.quick ? { quick: true } : {}), ...(i.ownLanguage || language ? { ownLanguage: true } : {}), ...(language ? { translated: { language, ...(i.translated!.from ? { from: address(i.translated!.from, who.place === "mac") } : {}) } } : {}), ...(i.polite && !subject ? { polite: true } : {}), ...(i.siteAs && !subject ? { siteAs: i.siteAs } : {}), ...(on ? { copy: on.copy } : {}), ...(subject ? { subject } : {}), ...(i.fills && takesBlanks(subject?.type) ? { fills: { ...(i.fills.off ? { off: true } : {}), ...(i.fills.all ? { all: i.fills.all } : {}) } } : {}), ...(goal ? { goal } : {}), ...(i.ready && i.ready !== "mix" && mode === "motivation" ? { ready: i.ready } : {}), ...(i.condition ? { condition: i.condition } : {}), audience,
    ...(i.pages && !i.quick && i.pages !== USUAL_PAGES ? { pages: i.pages } : {}), ...(second.length ? { confirm: { personas: faced.slice(first.length) } } : {}), ...(panel ? { remembers: panel.remembers } : {}), ...(who.reportIn ? { reportIn: who.reportIn } : {}),
  };
  if (ad && share && (!gate || (await gate.ready({ host: homeOf(url), tests })))) {
    const got = await adStart(who, input, share.model, gate);
    setup.subject = got.subject;
    // A page that was free leaves the whole limit to the tests.
    if (!got.called) setup.spendLimit = limit = splitLimit(total, tests);
    if (got.unread) note = OTHER_PAGE;
  }
  let versions: Subject[] = works ? works.slice(1).map((w) => w.subject) : [];
  if (social && !resolved) {
    const { subjects: [own, ...rest], devices, note: said, called } = await sceneStart(who, i, gate, { host: homeOf(url), tests }, share?.model);
    placed(setup, own!, devices);
    versions = rest;
    note = said;
    // Posts that were free leave the whole limit to the test.
    if (share && !called) setup.spendLimit = limit = splitLimit(total, tests);
  }
  const beside = i.landing ? { url: opens!, relation: "adToPage" as const, more: [] as string[] } : other ? { url: other, relation: i.other!.relation, more } : undefined;
  // A typed test is played on the scene address, but belongs to a website or a project.
  return { setup, host: homeOf(url), limit: Math.round(limit * DOLLAR), kind: i.quick ? ("quick" as const) : ("full" as const), other: beside, versions, audience, note, ...(readings ? { takes: takesOf(readings, first.length, total) } : {}), panel: i.panel as PanelId | undefined, watch: i.watch, again: subject && i.again };
}
/** Holds a subject's place while only the free checks run. */
export const standIn = (s: { type: string; title?: string }): Subject => ({ type: s.type as Subject["type"], title: s.title ?? "", files: [], fields: {} });
/** The groups of an audience test, or null for a test of one group. */
export function audiencesOf(input: StartInput) {
  // Checked here, before anything is looked up per group: the whole input is only checked later, once per group.
  const asked = startInput.shape.sets.safeParse(input.sets);
  if (!asked.success) return bad(asked.error.issues[0]?.code === "too_big" ? `Choose at most ${MOST_AUDIENCES} audiences.` : readable(asked.error));
  const sets = [...new Set(asked.data ?? [])];
  if (sets.length < 2) return null;
  if (input.battle) return bad(BATTLE_ONE_GROUP);
  if (input.panel) return bad(PANEL_ALONE);
  if (input.landing) return bad(LANDING_ONE_GROUP);
  if (input.versions?.length) return bad(VERSIONS_ONE_GROUP);
  if (input.confirm) return bad(ONE_GROUP);
  if (input.quick || input.other) return bad("Quick checks and comparisons use one group of visitors.");
  if (input.condition) return bad("Trial conditions work with one group of visitors.");
  return sets;
}
/**
 * Prepares one test per audience with the same address and settings. The spending limit is shared by their size (lib/ad-limits.ts);
 * each audience has the visitor count asked for, or its own from `counts`.
 */
export async function prepareAudiences(who: Who, input: StartInput, start: Start, sets: string[], gate?: Gate) {
  const total = input.spendLimit ?? start.defaults.spendLimit / DOLLAR, ad = isAd(input.subject?.type);
  if (input.battle) return bad(BATTLE_ONE_GROUP);
  if (input.panel) return bad(PANEL_ALONE);
  if (input.versions?.length) return bad(VERSIONS_ONE_GROUP);
  const { each, model } = isWritten(input.subject?.type) ? shareOf(who, start, total, sets.length, input.subject!.type) : { each: splitLimit(total, sets.length), model: undefined };
  // Each audience's share is rounded down, so together they never pass the limit asked for.
  if (!(each >= MIN_LIMIT)) return bad(`A limit of ${limitSaid(total)} is too low for ${sets.length} audiences. Each audience needs at least ${limitSaid(MIN_LIMIT)}.`);
  // Everything else is checked first, with a stand-in for the subject, so a bad request never fetches or stores a link.
  const shape = subjectShape(input.subject), stand: Subject | undefined = shape && ad ? checkedAd(input, shape.s) : shape && standIn(shape.s);
  const parts: Awaited<ReturnType<typeof prepare>>[] = [];
  for (const set of sets) parts.push(await prepare(who, { ...input, sets: undefined, counts: undefined, set, count: input.counts?.[set] ?? input.count, spendLimit: each }, start, stand));
  // Known only now: a group can have fewer people than were asked for. `writing` is what writing something for all of them can cost.
  const share = (writing: number, reading?: Reading) => audienceShares(costsOf(start.use, who.place === "mac"), input.spendLimit === undefined && reading?.aside ? Math.max(total, roomFor(0, reading.aside + MIN_LIMIT * (sets.length - 1))) : total, parts.map((p) => p.setup.personas.length), { type: input.subject?.type, reading, emails: input.subject?.type === "sequence" ? input.subject.files?.length : undefined, writing }).forEach((limit, n) => { const p = parts[n]!; p.setup.spendLimit = limit; p.limit = Math.round(limit * DOLLAR); });
  share(model ? writingCost(input.subject?.type, { costs: costsOf(start.use) }) : 0);
  if (stand && isSocial(stand.type)) {
    const { subjects: [own], devices, note, called } = await sceneStart(who, input, gate, { host: parts[0]!.host, tests: parts.length }, model);
    for (const p of parts) {
      placed(p.setup, own!, devices);
      if (note) p.note = note;
    }
    // What was free leaves the whole limit to the tests.
    if (model && !called) share(0);
  } else if (stand && isRead(stand.type)) {
    const works = await readWorks(who, [shape!]);
    for (const p of parts) p.setup.subject = works[0]!.subject;
    share(0, meanReading(await readingsOf(start, works, who.place === "mac")));
  } else if (stand) {
    if (ad) await gate?.ready({ host: parts[0]!.host, tests: parts.length });
    const got = ad ? await adStart(who, input, model, gate) : { subject: (await subjectOf(who, input))!, called: false, unread: false };
    for (const p of parts) {
      p.setup.subject = got.subject;
      if (got.unread) p.note = OTHER_PAGE;
    }
    if (ad && !got.called) share(0);
  }
  return parts;
}
/** No answer came, so the backend may have done what it was asked. Any other code is an answer: it did nothing. */
const unanswered = (e: unknown) => ["offline", "server"].includes((e as { code?: string }).code ?? "");
/**
 * One start of a search ad or a social test, from the backend's yes to its test. The backend refuses what `create` would, and a second identical start while
 * this one is on its way, so neither pays for a results page. A start that certainly made no test gives its place back, and its page is
 * kept for the next try. A chat app pays for nothing here, so its test is only checked when it is created.
 */
export class AdRun implements Gate {
  page: string | null = null;
  private held = false;
  private unsure = false;
  /** What was paid for, on its way to being kept. */
  private saving: Promise<unknown> | undefined;
  private readonly at: { token: string; team: TeamId; once: string; /** This very try, so it never gives back a place that a later one holds. */ mark: string };
  constructor(private readonly who: Who & { key?: string }, input: unknown) {
    this.at = { token: who.token, team: who.team, once: createHash("sha256").update(JSON.stringify(who.key ? ["key", who.key] : ["input", input])).digest("hex"), mark: randomUUID() };
  }
  /** `hold` is for how many seconds the place is kept if it isn't released first; the backend's two minutes when left out. */
  async ready({ host, tests, hold, needs }: { host: string; tests: number; hold?: number; needs?: string[] }) {
    const { who } = this;
    if (who.chat) return true;
    const said = await cloud("runs.ready", { ...this.at, host, tests, place: who.place ?? "cloud", signedIn: who.signedIn, key: who.key, ...(hold === undefined ? {} : { hold }), ...(needs ? { needs } : {}) }).catch((e: unknown) => {
      // It may have been taken with only the answer lost, so `whole` gives it back. The mark keeps that from freeing anyone else's.
      if (unanswered(e)) this.held = true;
      throw e;
    });
    this.held = said.go;
    this.page = said.page;
    return said.go;
  }
  async keep(page: string) {
    const { mark: _, ...at } = this.at;
    if (this.held) await (this.saving = cloud("runs.keepPage", { ...at, page }));
  }
  /** Sends `create`, and once more when no answer came: the ids are the same, so the backend makes one test. `made` answers a second try that finds them taken. */
  async create<T>(send: () => Promise<T>, made?: () => T): Promise<T> {
    try { return await send(); } catch (e) { if (!unanswered(e)) throw e; }
    try { return await send(); } catch (e) {
      if (made && (e as { code?: string }).code === "taken") return made();
      this.unsure = unanswered(e);
      throw e;
    }
  }
  /** Runs the whole start, and gives its place back when it failed for certain. */
  async whole<T>(work: () => Promise<T>): Promise<T> {
    try { return await work(); } catch (e) {
      if (!this.unsure) await this.release();
      throw e;
    }
  }
  /** Gives the place back, so the same can be asked again at once. What was kept stays, and a slow save is waited for first: the next try would pay again for what isn't there yet. */
  async release() {
    if (!this.held) return;
    await this.saving?.catch(() => {});
    await cloud("runs.release", this.at).catch(() => {});
  }
}
/** Whether a start asks something outside first, so a second identical one within two minutes is refused rather than made. */
const guarded = (input: StartInput) => isAd(input.subject?.type) || isSocial(input.subject?.type);
/** Something the person should know about how their test was started. */
export type Noted = { note?: string; /** For what is met part by part, whose parts say how much there is. */ takes?: Takes };
/** The input as it came, once it has the right shape: nothing is looked up or made for one that hasn't. */
function checkedInput(input: StartInput): StartInput {
  const found = startInput.safeParse(input);
  return found.success ? input : bad(readable(found.error));
}
/** Starts an audience test: one linked test per group. */
export async function startAudiences(who: Who & { source: "web" | "api" | "mcp" | "chat" }, input: StartInput, start: Start, sets: string[]): Promise<Result<"web", "studies.create"> & Noted> {
  if (who.place === "mac" && !who.chat) return bad("An audience test runs on climbOS servers, or with a chat app on your Mac.");
  if (who.chat && who.signedIn) return bad("A chat app never signs in to the website.");
  input = await homed(who, checkedInput(input));
  if (!guarded(input)) return await cloud("studies.create", studyOf(who, await prepareAudiences(who, input, start, sets)));
  const run = new AdRun(who, input);
  return await run.whole(async () => {
    const parts = await prepareAudiences(who, input, start, sets, run), args = studyOf(who, parts), note = parts[0]!.note;
    const made = await run.create(() => cloud("studies.create", args), () => ({ study: args.uuid, runs: args.tests.map((t) => t.uuid) }));
    return { ...made, ...(note ? { note } : {}) };
  });
}
/** What the backend is sent for an audience test. */
function studyOf(who: Who & { source: "web" | "api" | "mcp" | "chat" }, parts: Awaited<ReturnType<typeof prepareAudiences>>): Args<"web", "studies.create"> {
  const first = parts[0]!;
  return {
    token: who.token, team: who.team, uuid: randomUUID(), host: first.host, date: Date.now(), source: who.chat ? "chat" : who.source, signedIn: who.signedIn, kind: first.kind, ...(who.chat ? { chat: who.chat } : {}), ...(first.again ? { again: first.again } : {}),
    tests: parts.map((p) => { const uuid = randomUUID(); return { uuid, body: JSON.stringify({ ...newRun(uuid, p.setup), visits: [] }), visitors: p.setup.personas.length, limit: p.limit, audience: p.audience }; }),
  };
}
/** Starts a test, two that belong together, or a whole campaign (campaign-start.ts). */
export async function startTest(who: Who & { source: Source; key?: string }, input: StartInput | CampaignInput, start: Start): Promise<Result<"web", "runs.create"> & Noted> {
  if ("emails" in input) return await campaignStart(who, input, start);
  input = await homed(who, checkedInput(input));
  if (!guarded(input)) { const p = await prepareOne(who, input, start), made = { ...await cloud("runs.create", testOf(who, p)), ...("note" in p && p.note ? { note: p.note } : {}) }; return "takes" in p && p.takes ? { ...made, takes: p.takes } : made; }
  const run = new AdRun(who, input);
  return await run.whole(async () => {
    const p = await prepareOne(who, input, start, run), args = testOf(who, p);
    const made = await run.create(() => cloud("runs.create", args));
    return { ...made, ...(p.note ? { note: p.note } : {}) };
  });
}
/** Only its parts say what a test takes before it starts, so nothing else is estimated here. */
const NO_ESTIMATE = "An estimate can be asked for writing, video, sound, looks, ideas and shelves. Any other test of 10 visitors usually takes about 300 credits.";
/** What a start would take, with every check of a real one. Nothing is started or stored, and no project is made. */
export async function estimateTest(who: Who, input: StartInput, start: Start): Promise<Takes> {
  const { project: _, ...asked } = checkedInput(input);
  if (!isRead(asked.subject?.type)) return bad(NO_ESTIMATE);
  // Where it belongs doesn't change what it takes.
  const p = await prepareOne({ ...who, dry: true }, { ...asked, url: asked.url?.trim() || "https://example.com" }, start);
  return ("takes" in p && p.takes) || bad(NO_ESTIMATE);
}
const prepareOne = (who: Who, input: StartInput, start: Start, gate?: Gate) =>
  // One group, so `sets` is left out; an ad-to-page test, a comparison of versions and a panel test keep it, to say why they can't have several.
  prepare(who, { ...input, sets: input.landing || input.versions?.length || input.panel ? input.sets : undefined, counts: undefined }, start, undefined, gate);
/** What the backend is sent for a test, or for two that belong together. */
function testOf(who: Who & { source: Source; key?: string }, { setup, host, limit, kind, other, versions, panel, watch, again }: Awaited<ReturnType<typeof prepare>>): Args<"web", "runs.create"> {
  // The page an ad opens is an ordinary website test: it has no subject.
  const { subject: _, ...site } = setup, beside: Setup = other?.relation === "adToPage" ? site : setup;
  const body = (url: string, of = beside) => { const uuid = randomUUID(); return { uuid, host: url === setup.url ? host : hostOf(url), body: JSON.stringify({ ...newRun(uuid, { ...of, url }), visits: [] }) }; };
  // Versions share the whole setup and differ only in what is tested.
  const [second, ...third] = versions.map((subject) => body(setup.url, { ...setup, subject }));
  return {
    token: who.token, team: who.team, ...body(setup.url, setup), visitors: peopleIn(setup), limit, date: Date.now(), source: who.source, place: who.place ?? "cloud", ...(who.chat ? { chat: who.chat } : {}), key: who.key, signedIn: who.signedIn, kind, condition: setup.condition, audience: setup.audience, ...(panel ? { panel } : {}), ...(watch ? { watch } : {}), ...(again ? { again } : {}),
    other: second ? { ...second, relation: "versions" } : other && { ...body(other.url), relation: other.relation }, more: third.length ? third : other?.more.length ? other.more.map((u) => body(u)) : undefined,
  };
}
/**
 * Looks for one problem again: the visitors who hit it, and others until there are three, on the same site with the same setup.
 * The report then says whether they saw it. Not seeing it isn't proof, and the report says that too.
 */
/**
 * Who plays a retest: `chat` names a chat app on the person's Mac (free, played in the Mac app), `credit` is climbOS's own Claude.
 * A report a chat app made is never retested on credit unless the person chose credit.
 */
/** Why the findings of a test like this can't be retested, with what to do instead. Null for a website: it is visited again as it is now. */
export function noRetest(setup: Setup): string | null {
  if (!setup.subject) return null;
  const tested = kindOf(setup);
  // Each person sees it in other words or in another place, so the few who hit a problem say little about whether it is gone.
  // A banner is a picture, and climbOS writes no new pictures. Nor does it write job posts.
  if (tested.rotates && isMore(tested.type)) return `${/^[aeiou]/i.test(tested.noun) ? "An" : "A"} ${tested.noun}’s findings are checked with a new test.`;
  if (tested.rotates) return `A ${tested.noun}’s findings are checked with ${tested.scene === "article" || tested.scene === "board" ? "" : "Fix and test again, or "}a new test.`;
  // Its text and files are stored with the test, so the same people would meet the old version, on the team's credit.
  return `This would test the old ${tested.noun} again, so change it and start a new test of the new version.`;
}
export type RetestBy = { chat?: string; credit?: boolean } & MacPlays;
export async function retest(who: { token: string; team: TeamId; source: Source; signedIn?: boolean }, uuid: string, findingId: string, by: RetestBy = {}) {
  const stored = await cloud("runs.get", { token: who.token, team: who.team, uuid }), before = assemble(stored), f = before.analysis?.findings.find((x) => x.id === findingId);
  if (stored.status !== "finished" || !f) return bad("That finding doesn’t exist.");
  const never = noRetest(before.setup);
  if (never) return bad(never);
  const made = chatApp(before.setup.visitorModel), chat = by.chat?.trim().slice(0, 40) || null;
  if (made && !chat && !by.credit) return bad(`${made} made this report. Choose ${made} again, or the team’s credit, for the retest.`);
  if (chat && before.setup.signedIn) return bad("A chat app never signs in to the website. Retest this one with the team’s credit.");
  if (before.setup.siteAs && (chat || stored.place === "mac") && !by.macEveryday) return bad(NO_EVERYDAY);
  if ((before.setup.translated || before.setup.polite) && (chat || stored.place === "mac") && !by.macMore) return bad(NO_MORE);
  if (before.setup.copy && (chat || stored.place === "mac") && !by.macCopies) return bad(NO_COPIES);
  // A task is held against the newer copy as it was against the first, and ends where that one's did.
  const on = before.setup.copy ? await copyOn(who, before.setup.url, before.setup.mode === "task" ? { task: before.setup.task, goal: before.setup.goal, ends: before.setup.copy.ends } : {}) : null;
  if (on && on.copy.id === before.setup.copy!.id) return bad("This would look at the same saved copy again, where nothing can have changed. Save the website again first, then test this problem again.");
  const hit = before.visits.filter((v) => f.visitors.includes(v.id)).slice(0, 10), others = before.visits.filter((v) => !hit.includes(v)), chosen = [...hit, ...others.slice(0, Math.max(0, 3 - hit.length))];
  const missed = chat || stored.place === "mac" ? macMisses(chosen.map((v) => v.persona), by) : null;
  if (missed) return bad(missed);
  // On credit after a chat app: the team's own models. With a chat app: that app does all of it, one visitor at a time.
  const use = !chat && made ? (await cloud("models.ofTeam", { token: who.token, team: who.team })).use : null;
  const models = chat ? { visitorModel: `chat/${chat}`, reportModel: `chat/${chat}`, prepareModel: `chat/${chat}`, parallelVisitors: 1 }
    : use && { visitorModel: use.visitors, reportModel: use.report, situationModel: use.situations, checkModel: use.check, prepareModel: use.prepare };
  // A retest looks for one problem, so it has no second group. It isn't the panel's test either: whoever plays it remembers nothing.
  const setup: Setup = { ...before.setup, ...models, ...(on ? { url: on.url, copy: on.copy } : {}), quick: undefined, reportIn: undefined, condition: undefined, situations: undefined, confirm: undefined, remembers: undefined, personas: chosen.map((v) => v.persona),
    // Whoever was bothered by a sound has theirs on again, or a problem that is still there would look solved.
    // Of a battle, the team's own website is visited by itself, by people with a reason to come.
    ...(before.setup.battle ? { battle: undefined, mode: "motivation" as const } : {}), ...(before.setup.subject ? {} : { soundOff: chosen.filter((v) => v.soundOff).map((v) => v.persona.id) }) }, id = randomUUID(), limit = stored.limit;
  return await cloud("runs.create", {
    token: who.token, team: who.team, uuid: id, host: stored.host, body: JSON.stringify({ ...newRun(id, setup), visits: [] }), visitors: setup.personas.length, limit, date: Date.now(),
    // A website only a Mac can reach is tested from a Mac again; a chat app always plays on the Mac.
    ...(chat ? { source: "chat" as const, place: "mac" as const, chat } : { source: who.source, place: stored.place }),
    signedIn: setup.signedIn || undefined, retest: f.problem ?? problemId(before, f), retestOf: uuid, audience: before.setup.audience,
  });
}
/** What one side of "Fix and test again" is expected to cost, where 1 is 100 credits: a whole test of the same kind with the same people, on the team's models. */
export const sideCost = (t: Pick<Result<"web", "teams.get">, "use" | "pays">, people: number, setup: { subject?: Pick<Subject, "type"> }) => siteCost(costsOf(t.use), people, likelyVisit(setup));
/**
 * Fix and test again: the original email and one or two new subject lines, as one comparison of "versions" with the same people.
 * Each side is a copy of the stored setup with only its subject line and preview changed: the same people, seed, files, models and
 * reasons to read, so every reader sees the same inbox. `finding` is the subject-line finding it came from.
 * Each side may spend its share of the original's limit, or more when one side is expected to cost more (`sideLimit`). A report a chat app made is tested again only on the team's credit.
 * The same choice started twice, by a double click or because an answer was lost, gives the comparison there is, unless that was deleted, stopped or failed.
 */
export async function subjectVersions(who: { token: string; team: NonNullable<TeamId>; source: Source }, uuid: string, options: { subject: string; preview: string }[], by: { finding?: string } & VersionsBy = {}) {
  // A subject line and preview the person chose, from climbOS's options or typed: one line each, with single spaces,
  // and nothing hidden that would make it read differently from what it says.
  // Checked before the spaces are tidied, which would turn a byte order mark into a space.
  const typed = z.string().refine((t) => !HIDDEN.test(t), "Take out the hidden character, such as one that turns text the other way.").transform(oneLine);
  const version = z.object({
    subject: typed.pipe(z.string().min(1, "Type a subject line.").refine((t) => charCount(t) <= MOST_SUBJECT, `Keep each subject line to ${MOST_SUBJECT} characters.`)),
    preview: typed.pipe(z.string().refine((t) => charCount(t) <= MOST_PREVIEW, `Keep each preview to ${MOST_PREVIEW} characters.`)),
  });
  const asked = z.array(version).min(1, "Choose a subject line to test.").max(2, "Test at most two new subject lines.").safeParse(options);
  if (!asked.success) return bad(asked.error.issues[0]!.message);
  const t = await cloud("teams.get", { token: who.token, team: who.team });
  if (t.role === "viewer") throw new CloudError("forbidden", "Viewers can’t start tests. Ask a member to do it.");
  const stored = await cloud("runs.get", { token: who.token, team: who.team, uuid }), before = { ...assemble(stored), status: stored.status === "finished" ? "finished" as const : "running" as const };
  const f = by.finding === undefined ? undefined : before.analysis?.findings.find((x) => x.id === by.finding);
  if (!rewritable(before) || (by.finding !== undefined && !(f && canRewrite(before, f)))) return bad(NOT_REWRITABLE);
  // Each side must change what the finding is about (the subject line unless it is about the preview), and the two must differ.
  const subject = before.setup.subject!, previewOnly = f?.part === "preview";
  // The preview readers saw: the one typed, or else the start of the email.
  const was = previewOnly ? (filled(subject.fields.preview) ?? (await emailOfTest({ token: who.token, team: who.team }, subject)).preview) : subject.title;
  if (previewOnly && asked.data.some((o) => !o.preview)) return bad("Type a preview for each option.");
  if (asked.data.some((o) => same(previewOnly ? o.preview : o.subject, was))) return bad(previewOnly ? "Change the preview in each option." : "Change the subject line in each option.");
  const [a, b] = asked.data;
  if (b && same(a!.subject, b.subject) && same(a!.preview, b.preview)) return bad("Make the two options different.");
  const base = await versionsBase(who, before, t, stored.limit, asked.data.length + 1, "new subject lines", by);
  const sides: Setup[] = [base, ...asked.data.map((o) => ({ ...base, subject: { ...base.subject!, title: o.subject, fields: { ...base.subject!.fields, preview: o.preview } } }))];
  // Only the subject line and preview differ, so every side is the same kind of email.
  if (sides.some((s) => s.subject?.type !== subject.type)) return bad(NOT_REWRITABLE);
  return await startedOnce(who, [uuid, by.finding ?? null, asked.data], async (key) => {
    const args = versionsArgs(who, stored.host, sides, key, by.chat);
    return { made: await cloud("runs.create", args), sent: args.uuid };
  });
}
/**
 * Starts a comparison under a key made of what was chosen, so the same choice started again answers with the comparison there is.
 * One that was deleted, stopped or failed is started anew. `start` says which id it sent and what the backend answered with.
 */
async function startedOnce(who: { token: string; team: NonNullable<TeamId> }, choice: unknown[], start: (key: string) => Promise<{ made: Result<"web", "runs.create">; sent: string }>): Promise<Result<"web", "runs.create">> {
  const hash = (...of: unknown[]) => `versions:${createHash("sha256").update(JSON.stringify(of)).digest("hex")}`;
  for (let key = hash(...choice); ; ) {
    const { made, sent } = await start(key);
    if (made.uuid === sent || (await stands(who, made))) return made;
    // Every try after one that is gone has a key of its own, which a double click finds in the same way.
    key = hash(key, made.uuid);
  }
}
/**
 * What every side of "Fix and test again" shares: the stored setup with its share of the spending limit, one seed, and the original
 * visits' reasons, without a second group or a condition. `count` is how many sides there are. Refuses a chat app's report unless credit was chosen.
 */
async function versionsBase(who: { token: string; team: NonNullable<TeamId> }, before: Run, t: Pick<Result<"web", "teams.get">, "use" | "pays">, limit: number, count: number, what: string, by: VersionsBy = {}): Promise<Setup> {
  const subject = before.setup.subject!, made = chatApp(before.setup.visitorModel);
  const refused = by.chat ? macRefuses(KINDS[subject.type], by) ?? macMisses(before.setup.personas, by) : null;
  if (refused) return bad(refused);
  if (made && !by.chat && !by.credit) return bad(`${made} made this report. Choose the team’s credit to test ${what}.`);
  const use = made && !by.chat ? (await cloud("models.ofTeam", { token: who.token, team: who.team })).use : null;
  const models = by.chat ? byChat(by.chat) : use && { visitorModel: use.visitors, reportModel: use.report, situationModel: use.situations, checkModel: use.check, prepareModel: use.prepare };
  const total = limit / DOLLAR, each = sideLimit(total, count, sideCost(t, before.setup.personas.length, before.setup));
  if (!by.chat && !(each >= MIN_LIMIT)) return bad(`This test’s limit of ${limitSaid(total)} is too low for ${count} versions. Each needs at least ${limitSaid(MIN_LIMIT)}.`);
  // Every side gets the same others in the same places, and the same reasons to come.
  const seed = subject.fields.seed ?? randomBytes(4).toString("hex");
  // Someone who never got a reason has the engine's own fallback on every side, so no side writes new ones.
  const situations = Object.fromEntries(before.visits.map((v) => [v.id, v.situation || usualReason(kindOf(before.setup))]));
  return { ...before.setup, ...models, spendLimit: each, reportIn: undefined, condition: undefined, confirm: undefined, remembers: undefined, situations, subject: { ...subject, fields: { ...subject.fields, seed } } };
}
/** Who plays the versions: a chat app on the person's Mac, whose app says what it plays, or climbOS's own Claude on the team's credit. A report a chat app made isn't tested again on credit unasked. */
export type VersionsBy = { credit?: boolean; chat?: string } & MacPlays;
/** A chat app answers for everyone, one after the other. */
export const byChat = (chat: string) => ({ visitorModel: `chat/${chat}`, reportModel: `chat/${chat}`, prepareModel: `chat/${chat}`, situationModel: undefined, checkModel: undefined, parallelVisitors: 1 });
/** A side as people see it: an ad stored before its codes were filled in still has them. */
export const asShown = (setup: Setup): Setup => (setup.subject ? { ...setup, subject: fillAd(setup.subject).subject } : setup);
/** What the backend is sent for the sides of "Fix and test again", the original first. */
function versionsArgs(who: { token: string; team: NonNullable<TeamId>; source: Source }, host: string, sides: Setup[], key?: string, chat?: string): Args<"web", "runs.create"> {
  const base = sides[0]!, body = (setup: Setup) => { const id = randomUUID(); return { uuid: id, host, body: JSON.stringify({ ...newRun(id, setup), visits: [] }) }; };
  const [first, other, ...more] = sides.map(asShown).map(body);
  // On climbOS servers but for a chat app, unlike a retest, which goes back to where the test was played: the inbox or results page is climbOS's own scene,
  // so no side needs a Mac's network, and every side must be played the same way to be compared.
  return {
    token: who.token, team: who.team, ...first!, visitors: peopleIn(base), limit: Math.round(base.spendLimit * DOLLAR), date: Date.now(), ...(chat ? { source: "chat" as const, place: "mac" as const, chat } : { source: who.source, place: "cloud" as const }),
    kind: base.quick ? "quick" : "full", audience: base.audience, other: { ...other!, relation: "versions" }, more: more.length ? more : undefined, ...(key ? { key } : {}),
  };
}
/**
 * Fix and test again for a search ad: the original and one or two new sets of headlines and descriptions, met by the same searchers on the same
 * results page, in the same places. Each side is a copy of the stored setup with only those two fields changed. The page is never written again,
 * unless the stored one can't be read: then one new page is written for every side, and the answer says so.
 * The same choice started twice, by a double click or because an answer was lost, gives the comparison there is, unless that was deleted, stopped or failed.
 */
export async function adVersions(who: { token: string; team: NonNullable<TeamId>; source: Source }, uuid: string, options: AdLines[], by: { finding?: string } & VersionsBy = {}): Promise<Result<"web", "runs.create"> & Noted> {
  if (!options.length) return bad("Choose a set of headlines to test.");
  if (options.length > 2) return bad("Test at most two new sets of headlines.");
  const t = await cloud("teams.get", { token: who.token, team: who.team });
  if (t.role === "viewer") throw new CloudError("forbidden", "Viewers can’t start tests. Ask a member to do it.");
  const stored = await cloud("runs.get", { token: who.token, team: who.team, uuid }), before = { ...assemble(stored), status: stored.status === "finished" ? "finished" as const : "running" as const };
  const f = by.finding === undefined ? undefined : before.analysis?.findings.find((x) => x.id === by.finding);
  if (!rewritableAd(before) || (by.finding !== undefined && !(f && canRewriteAd(before, f)))) return bad(NOT_REWRITABLE_AD);
  const subject = before.setup.subject!, ad = readAd(subject), part = f && (f.part === "description" ? "description" as const : "headline" as const);
  const trouble = options.map((o, n) => adTrouble(o, ad, part, options[n - 1])).find((x) => x !== null);
  if (trouble) return bad(trouble);
  const chosen = options.map((o) => ({ headlines: adLines(o.headlines).join("\n"), descriptions: adLines(o.descriptions).join("\n") }));
  const base = await versionsBase(who, before, t, stored.limit, chosen.length + 1, "new headlines", by), fits = pageFits(subject);
  const start = async (key: string) => {
    const run = new AdRun({ ...who, key }, null);
    return await run.whole(async () => {
      const fields = { ...base.subject!.fields };
      if (!fits) {
        delete fields.results;
        // Not when this choice has its comparison already: `create` answers with that one.
        // A chat app pays for nothing, so then the built-in results stand around every version.
        const page = !by.chat && (await run.ready({ host: stored.host, tests: chosen.length + 1 })) ? await anotherPage({ token: who.token, team: who.team }, t.use.prepare, subject, run) : null;
        if (page) fields.results = page;
      }
      const same = { ...base, subject: { ...base.subject!, fields } };
      const args = versionsArgs(who, stored.host, [same, ...chosen.map((o) => ({ ...same, subject: { ...same.subject, fields: { ...fields, ...o } } }))], key, by.chat);
      return { made: await run.create(() => cloud("runs.create", args)), sent: args.uuid };
    });
  };
  const made = await startedOnce(who, [uuid, by.finding ?? null, chosen], start);
  return { ...made, ...(fits ? {} : { note: OTHER_PAGE_VERSIONS }) };
}
/** Whether a comparison started earlier is still there to go to: not deleted, stopped or failed. */
async function stands(who: { token: string; team: NonNullable<TeamId> }, made: Pick<Result<"web", "runs.create">, "uuid" | "status">): Promise<boolean> {
  if (made.status === "failed" || made.status === "interrupted") return false;
  try { await cloud("runs.get", { token: who.token, team: who.team, uuid: made.uuid }); return true; } catch (e) { if ((e as { code?: string }).code === "not_found") return false; throw e; }
}
/** The names programs use for a test's settings, where they differ from ours. */
const outside: Record<string, string> = { count: "visitors", spendLimit: "credits_limit", set: "visitor_set", visitorModel: "visitor_model", reportModel: "report_model", other: "compare_with", ownLanguage: "own_language", condition: "trial_condition", landing: "landing_page" };
/** Zod's own words are for programmers ("Too small: expected array to have >=1 items"). Messages written here stay as they are. */
function plain(i: z.core.$ZodIssue): string {
  if (i.code === "too_small" && i.message.startsWith("Too small")) {
    const least = Number(i.minimum) + (i.inclusive === false ? 1 : 0);
    return i.origin === "array" || i.origin === "set" ? `Add at least ${least}.` : i.origin === "string" ? (least === 1 ? "This can’t be empty." : `Use at least ${least} characters.`) : i.inclusive === false ? `Use more than ${i.minimum}.` : `Use ${i.minimum} or more.`;
  }
  if (i.code === "too_big" && i.message.startsWith("Too big")) return i.origin === "array" || i.origin === "set" ? `Keep it to ${i.maximum} at most.` : i.origin === "string" ? `Keep it to ${i.maximum} characters.` : i.inclusive === false ? `Use less than ${i.maximum}.` : `Use ${i.maximum} or less.`;
  return i.message;
}
export const readable = (e: z.ZodError) => { const i = e.issues[0]!; return i.code === "custom" ? i.message : `${i.path.map((p) => outside[String(p)] ?? String(p)).join(".") || "The request"}: ${plain(i)}`; };

export function assemble(stored: { body: string; visits: { visit: string; body: string }[] }): Run {
  const run = JSON.parse(stored.body) as Run;
  run.visits = everyVisit(run.setup, stored.visits.map((v) => JSON.parse(v.body) as Visit));
  return withoutOldName(run);
}
/** A stored test's result as the assistant and programs read it, with a word when the site is a competitor's. Programs get it as it leaves the app (`shared`): no real rival is named in it. */
export const resultOf = (stored: Parameters<typeof assemble>[0] & { competitor?: boolean }, where: Where = "team") => ({ ...summaryOf(where === "shared" ? withoutRivals(assemble(stored)) : assemble(stored), where), ...(stored.competitor ? { competitor: "This is a competitor’s website that the team watches, not its own. The team can’t fix what is found here." } : {}) });
/** What the API and MCP answer for a finished test: the findings, without every step of every visit. A search ad and an email add what people did there and what that can't tell. */
/** How far people got in a deck or a proposal, in the report's own words. Null for every other test. */
const sheetsOf = (run: Run) => { const t = sheetText(run); return t && { readers: t.readers, reached_the_last: t.finished, [`${t.one}s`]: t.sheets.map((s) => ({ number: s.n, title: s.title || null, says: s.says })), notes: t.notes }; };
export function summaryOf(run: Run, where: Where = "team") {
  const kind = kindOf(run.setup), note = kind.caveat ?? null, stops = stopsSummary(run);
  return {
    site: run.site ?? null, quick_check: run.setup.quick === true, mode: title("mode", run.setup.mode), task: run.setup.task || null, visitors: run.setup.personas.length, finished: completed(run).length, ...(run.setup.copy ? { saved_copy: copySaid(run) } : {}),
    ...(run.setup.battle ? { wanted: wanted(run), buyers_chose: results(run).map((r) => ({ business: r.site === NOTHING ? "Nothing" : (namesOf(run.setup.battle!.sites).get(r.site) ?? r.site), yours: run.setup.battle!.sites.some((s) => s.own && s.id === r.site), chosen_by: r.chosen, opened_by: r.site === NOTHING ? null : r.visited, reasons: r.reasons, did_better: r.better, ...(r.closed ? { closed: closedSaid(r) } : {}) })), not_visited: neverMet(run).map((x) => ({ business: namesOf(run.setup.battle!.sites).get(x.site) ?? x.site, why: x.why })), no_grade: noGrade(run) } : {}),
    analysis: run.analysis ? unsorted(run.analysis) : null, technical: run.audit?.checks ?? null, failure: run.failure ?? null, /* Its own firewall or shop kept climbOS out, which only whoever runs it can change. */ ...(run.refused ? { failure_code: "site_refused", refused_at: run.refused.host } : {}), ...(stops ?? {}),
    ...(kind.serp ? { searchers: adSummary(run), headlines: headlineTable(run), no_grade: noGrade(run), note } : kind.inbox ? { readers: inboxSummary(run), note } : kind.scene ? { ...(sheetsOf(run) ? { how_far_readers_got: sheetsOf(run) } : {}), no_grade: noGrade(run), note } : kind.reads ? { ...partsReport(run, where), no_grade: noGrade(run), note } : {}),
  };
}
