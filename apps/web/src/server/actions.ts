// Everything a signed-in browser may ask for. The Mac app shows the same pages, so it asks in the same way. `direct` goes straight to the backend, which checks who is asking.
// `custom` needs work here first: a cookie, a check, a picture or another service.
import { cut } from "@climbos/cloud/cut";
import { fitsTraffic } from "@climbos/cloud/traffic";
import { decide, open as openChat, say } from "./assistant";
import "server-only";
import { teamFor } from "./early";
import { createHmac } from "node:crypto";
import { promises as dns } from "node:dns";
import sharp from "sharp";
import type { Args, Result } from "@climbos/cloud/client";
import { inCredit } from "@climbos/cloud/money";
import { estimateQuestion, estimateTranslation, fixTask, fixTitle, hostOf, isComplete, withFaces, withoutRivals, type Brain, type ModelUse, type Persona, type Run, type SubjectType } from "@climbos/engine";
import { costsOf, figuresOf, readingOf } from "@/lib/costs";
import { isWriting } from "@/lib/writing-words";
import { isMedia, MOST_MINUTES } from "@/lib/media-words";
import { isIdeas } from "@/lib/idea-words";
import { listener, pictureOf, videoAt } from "./youtube";
import { z } from "zod";
import { cloud, CloudError, env, site } from "./cloud";
import { act, answerOf, claudeInCloud, describePeople, gateway, plainly, testType, translateAll, writePeople } from "./people";
import { others, ready, readyGroup } from "./world";
import { plan as planSearch, rank as rankSearch, type Plan } from "./ask";
import { askEveryone, askLabel, MOST_ROUNDS } from "./ask-all";
import { readListing } from "./listing";
import { pictures } from "./import";
import { textsOf } from "./report";
import { deviceName, forget, ipOf, isMacApp, keep } from "./session";
import type { CampaignInput } from "./campaign-start";
import { siteNamed } from "./battle-start";
import { assemble, audiencesOf, groupPeople, people, prepare, prepareAudiences, retest, startAudiences, startTest, adVersions, subjectVersions, type StartInput } from "./tests";
import { createPanel, panelRemembers } from "./panel";
import { suggest, suggestedMade, suggestion, type SuggestAsk } from "./suggest";
import { subjectOptions } from "./rewrite";
import { adOptions } from "./rewrite-ad";
import { socialOptions, socialVersions } from "./rewrite-social";
import { looseFindings, MATCH_LABEL, matchFindings } from "./match";
import { chatTool, queue as queueJob, queueAssistant, readNotes, rewrittenBy } from "./chat-jobs";
import { type Act, actIn, closeWindow, keepWindow, lookAt, openWindow } from "./window";
import { readBy } from "./look";
import { begin as beginAudit } from "./intake";
import { draftFor } from "./brief";
import { askingCost, askOne, reviewAgain, reviewCost, startReview, type StartReview } from "./critics";
import { type AskCouncil, askCouncil, councilAgain, councilAskCost, councilCost, councilFix, councilImage, startCouncil, type StartCouncil } from "./council";
import { startWork, workAgain, workCost, type StartWork } from "./works";
import { type Picture, PICTURES } from "@climbos/engine/brand";
import { drawPicture, readFont, seen } from "./look-files";
import { sampleReport, type Typed } from "./look-sample";

export const direct = [
  "auth.changePassword", "auth.finish", "auth.beginTotp", "auth.confirmTotp", "auth.turnOffTotp", "auth.proveByPassword", "auth.sendProof", "auth.proveByCode", "auth.checkSecond", "auth.renewRecovery", "auth.me", "auth.seen", "auth.sessions", "auth.endSession", "auth.rename", "auth.chooseTeam",
  "teams.create", "teams.rename", "teams.setDefaults", "teams.invite", "teams.cancelInvite", "teams.answerInvite", "teams.setRole", "teams.remove", "teams.handOver", "teams.destroy",
  "teams.setBranding", "looks.get", "looks.preview", "looks.test", "looks.set", "looks.setWording", "looks.resetWording", "teams.setDomain", "senders.get", "teams.history", "credits.history", "credits.balance", "credits.checkout", "spending.list", "spending.steps",
  "runs.list", "runs.get", "runs.forMac", "runs.line", "runs.pair", "runs.file", "runs.control", "runs.remove", "runs.deleteFiles", "runs.rename", "runs.sets",
  "projects.list", "projects.names", "projects.rename", "projects.tests", "projects.set", "projects.reorder", "projects.remove", "projects.setAudiences",
  "studies.get", "studies.ofHost", "studies.setWeight", "shares.createStudy", "shares.removeStudy", "shares.ofStudy",
  "schedules.list", "schedules.change", "schedules.remove", "watches.list", "watches.tests", "topUp.set", "topUp.stop", "topUp.again",
  "problems.list", "problems.ofReport", "problems.mark", "problems.join", "problems.separate", "problems.assign", "afterwards.questions", "afterwards.languages", "fixes.connect", "fixes.disconnect", "fixes.of",
  "passes.get", "passes.setShopify", "passes.make", "passes.remove",
  "signIns.list", "signIns.remove", "shares.create", "shares.remove", "shares.of", "shares.listed", "intake.create", "intake.change", "intake.renew", "intake.remove", "intake.list", "intake.asks", "intake.refuse", "intake.forget", "doors.list", "doors.setAll", "doors.setTeam", "keys.create", "keys.remove", "keys.list", "keys.client", "keys.approve", "keys.disconnect", "hooks.add", "hooks.remove", "hooks.list",
  "models.get", "models.set", "models.account", "models.removeKey", "models.setMonthLimit", "models.setLiveView", "models.setSignUp", "models.listenAccount", "models.removeListenKey", "models.setListen", "admin.payFor", "models.setForTeam", "admin.overview", "admin.totals", "admin.daily", "admin.health", "admin.tests", "admin.activity", "admin.critics", "models.pricing", "models.setProfit", "models.setBills", "admin.page", "admin.team", "admin.needs", "admin.dealtWith", "admin.search", "admin.allowCustomKey", "admin.allowFixes", "admin.grant", "admin.suspend", "admin.resetSecond", "admin.invite", "admin.invites", "requests.list", "requests.remove", "admin.teams", "admin.resendInvite", "admin.cancelInvite", "chats.list", "chats.remove",
  "admin.deleteTeam",
  "insights.site", "insights.addNote", "insights.removeNote", "digest.of", "digest.set", "ready.of", "ready.set",
  "comments.of", "comments.start", "comments.reply", "comments.edit", "comments.remove", "comments.resolve", "comments.assign", "comments.inbox", "comments.read",
  "checks.history", "shares.setParts", "shares.setNames", "links.setAccess",
  "savedSearches.list", "savedSearches.save", "savedSearches.change", "savedSearches.remove", "savedSearches.results",
  "channels.list", "channels.add", "channels.change", "channels.remove", "channels.test",
  "votes.set", "votes.mine", "briefs.get", "briefs.list", "briefs.type", "briefs.settle", "briefs.hear", "briefs.settleHeard", "briefs.halt", "reviews.list", "reviews.todo", "reviews.get", "reviews.mark", "reviews.rate", "reviews.rename", "reviews.remove", "reviews.removeSite", "reviews.share", "reviews.halt", "ownCritics.list", "ownCritics.save", "ownCritics.remove",
  "council.list", "council.get", "council.next", "council.stop", "council.mark", "council.useful", "council.rename", "council.remove", "council.share",
  "desk.list", "desk.get", "desk.rename", "desk.remove", "desk.removeSite", "desk.share", "desk.choose", "desk.halt",
  "outcomes.add", "outcomes.remove", "outcomes.forRun", "outcomes.score", "outcomes.byType", "outcomes.models", "assets.mayTest", "assets.setMayTest", "assets.uploadUrl", "assets.add", "assets.drop", "localMcp.status", "localMcp.list", "localMcp.cancel", "localMcp.seen", "localMcp.adminOf", "localMcp.adminSet",
  "copies.uploadUrl", "copies.add", "copies.ofHost", "copies.remove", "panels.ofHost", "panels.retire", "panels.previous",
  // connections.finish is called by the server alone, when a provider sends the person back.
  "connections.on", "connections.begin", "connections.list", "connections.remove", "connections.switches", "connections.setSwitch",
  "gmail.list", "gmail.take", "gmail.replies",
  "googleAds.accounts", "googleAds.ads", "googleAds.take", "googleAds.results",
  "meta.accounts", "meta.ads", "meta.take", "meta.results", "meta.pages", "meta.posts", "meta.takePost",
  "origins.remember", "origins.of",
] as const;
export type Direct = (typeof direct)[number];

/** Refuses unless the check says a person asks. */
const person = (answer: unknown, ip: string) => cloud("bots.check", { answer: typeof answer === "string" ? answer : null, ip });
type Ask = { token: string | null; request: Request };
/** What a Mac app said it plays. A page from before that says nothing. */
const playsOf = (x: unknown) => (Array.isArray(x) ? x.slice(0, 50).map((k) => String(k).slice(0, 40)) : []);
const signedIn = (a: Ask): string => a.token ?? (() => { throw new CloudError("signed_out", "Sign in to continue."); })();
type Team = Args<"web", "teams.get">["team"];
type User = Args<"web", "pictures.set">["user"];
function searchText(q: unknown) {
  const r = z.string().trim().min(2, "Type what you’re looking for.").max(300, "Keep the search under 300 characters.").safeParse(q);
  if (!r.success) throw new CloudError("invalid", r.error.issues[0]!.message);
  return r.data;
}
const planShape = z.object({
  types: z.array(z.enum(["reports", "findings", "visitors", "checks"])).max(4), hosts: z.array(z.string().max(253)).max(10), terms: z.array(z.string().max(80)).max(12),
  minScore: z.number().optional(), maxScore: z.number().optional(), maxTechnical: z.number().optional(), severities: z.array(z.string().max(20)).max(4), leave: z.array(z.string().max(30)).max(13), days: z.number().optional(),
});

/** What to put in DNS so the address is known to be theirs. */
const proof = (team: string, host: string) => `climbos-${createHmac("sha256", env("WEB_SECRET")).update(`domain:${team}:${host}`).digest("hex").slice(0, 32)}`;
const CNAME = "cname.vercel-dns.com";
const lookup = async <T>(answer: Promise<T[]>) => await answer.catch(() => [] as T[]);

/** Tells Vercel to answer for the address. Adding one it already has is fine. */
async function serveDomain(host: string) {
  const { VERCEL_TOKEN: token, VERCEL_PROJECT: project, VERCEL_TEAM: team } = process.env;
  if (!token || !project) return false;
  const r = await fetch(`https://api.vercel.com/v10/projects/${encodeURIComponent(project)}/domains${team ? `?teamId=${encodeURIComponent(team)}` : ""}`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ name: host }), signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  return r !== null && (r.ok || r.status === 409);
}

const from = (a: Ask) => ({ ip: ipOf(a.request.headers), client: isMacApp(a.request.headers) ? ("mac" as const) : ("web" as const), device: deviceName(a.request.headers.get("user-agent") ?? "") });
/** Keeps the session in a cookie. The page only hears which step comes next. */
async function opened(a: Ask, r: Result<"web", "auth.enter">) {
  if (!r.ok) return r;
  await keep(r.token, isMacApp(a.request.headers) ? 180 : 30);
  return { ok: true as const, stage: r.stage };
}
/** Stores a file of a team's own look. The address comes first, since only owners and admins get one, and `make` then checks and draws. */
async function storeLook(token: string, team: Team, make: () => Promise<[Buffer, string]>) {
  const url = await cloud("teams.logoUploadUrl", { token, team }), [body, type] = await make();
  const sent = await fetch(url, { method: "POST", headers: { "content-type": type }, body: new Uint8Array(body) }).catch(() => null);
  if (!sent?.ok) throw new CloudError("server", "The file couldn’t be saved. Try again.");
  return ((await sent.json()) as { storageId: NonNullable<Args<"web", "looks.setPicture">["file"]> }).storageId;
}
/** Asks Anthropic whether the key works, which is free. */
async function works(key: string) {
  if (!/^sk-ant-[\w-]{20,200}$/.test(key)) throw new CloudError("invalid", "That isn’t an Anthropic API key.");
  const r = await fetch("https://api.anthropic.com/v1/models?limit=1", { headers: { "x-api-key": key, "anthropic-version": "2023-06-01" }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (!r) throw new CloudError("offline", "Anthropic couldn’t be reached. Try again in a minute.");
  if (r.status === 401 || r.status === 403) throw new CloudError("invalid", "Anthropic doesn’t accept this key.");
}

/** The same at Google, whose model listens. It is asked in a header: an address is written down in many places. */
async function listens(key: string) {
  if (!/^[\w.-]{20,200}$/.test(key) || key.startsWith("sk-")) throw new CloudError("invalid", "That isn’t a Google AI key.");
  const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", { headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (r && [400, 401, 403].includes(r.status)) throw new CloudError("invalid", "Google doesn’t accept this key.");
  if (!r?.ok) throw new CloudError("offline", "Google couldn’t be reached. Try again in a minute.");
}

/** What newer Mac apps said they play besides: what is met part by part with versions of it, and battles. */
type OnMac = { macReads?: boolean; macBattles?: boolean; macEveryday?: boolean; macCopies?: boolean };
const readsOn = (p: OnMac): OnMac => ({ macReads: p.macReads === true, macBattles: p.macBattles === true, macEveryday: p.macEveryday === true, macCopies: p.macCopies === true });

/** Who plays the versions of "Fix and test again", when the person chose a chat app on their Mac, and what its app said it plays. */
type OnThisMac = { chat?: string | null; macEmails?: boolean; macAds?: boolean; macSocial?: boolean; macMore?: boolean; macDocs?: boolean; macScreenReader?: boolean };
/** The chat app that does work besides tests, as the page names it. The backend looks whether this person may use one here. */
const byChat = (chat: unknown): { chat?: string } => (typeof chat === "string" && chat.trim() ? { chat: chat.trim().slice(0, 40) } : {});
const playedBy = (p: OnThisMac) => (p.chat ? { chat: String(p.chat).slice(0, 40), macEmails: p.macEmails === true, macAds: p.macAds === true, macSocial: p.macSocial === true, macMore: p.macMore === true, macDocs: p.macDocs === true, macScreenReader: p.macScreenReader === true } : {});

/** What is asked for in "Suggested for this test". */
function askedOf(p: SuggestAsk): SuggestAsk {
  const text = (most: number) => z.string().max(most).optional(), type = p.type === "website" ? "website" as const : testType(p.type);
  if (!type) throw new CloudError("invalid", "Choose what to test first.");
  return { host: String(p.host ?? ""), type, url: text(2000).parse(p.url), words: text(20_000).parse(p.words), about: text(300).parse(p.about), again: p.again === true };
}

export const custom = {
  /** Marketing critics, a tool of its own: starts a review, goes on with one that stopped, and says what one takes, where 1 is 100 credits. */
  "critics.start": async (a: Ask, p: StartReview) => await startReview(signedIn(a), { ...p, chat: undefined, ...byChat(p.chat) }),
  /** `chat` and `credit` as for a desk tool. */
  "critics.again": async (a: Ask, p: { team: StartReview["team"]; uuid: string; without?: boolean; chat?: string; credit?: boolean }) => { await reviewAgain(signedIn(a), { team: p.team, uuid: p.uuid, without: p.without === true, ...byChat(p.chat), ...(p.credit === true ? { credit: true } : {}) }); },
  /** The desk tools: starts one, goes on with one that stopped, and says what one takes, where 1 is 100 credits. */
  "desk.start": async (a: Ask, p: Omit<StartWork, "strict">) => await startWork(signedIn(a), { team: p.team, uuid: p.uuid, tool: p.tool, ask: p.ask, ...(p.project ? { project: p.project } : {}), ...(p.brief === false ? { brief: false } : {}), ...byChat(p.chat) }),
  /** `chat` has it done by a chat app on this Mac, and `credit` says the person chose climbOS for what a chat app was doing. */
  "desk.again": async (a: Ask, p: { team: StartWork["team"]; uuid: string; chat?: string; credit?: boolean }) => { await workAgain(signedIn(a), { team: p.team, uuid: p.uuid, ...byChat(p.chat), ...(p.credit === true ? { credit: true } : {}) }); },
  "desk.cost": async (a: Ask, p: { team: StartWork["team"]; tool: unknown; letters: number }) => await workCost(signedIn(a), p),
  /** The business brief of a project, drafted from its website. Without `go`: what that would take. */
  "briefs.draft": async (a: Ask, p: { team: StartReview["team"]; host: string; go: boolean; /** A chat app on this Mac writes it. */ chat?: string }) => await draftFor(signedIn(a), { team: p.team, host: String(p.host), go: p.go === true, ...byChat(p.chat) }),
  "critics.ask": async (a: Ask, p: Parameters<typeof askOne>[1]) => await askOne(signedIn(a), { ...p, chat: undefined, ...byChat(p.chat) }),
  "critics.askCost": async (a: Ask, p: Parameters<typeof askingCost>[1]) => await askingCost(signedIn(a), p),
  "critics.cost": async (a: Ask, p: Parameters<typeof reviewCost>[1]) => await reviewCost(signedIn(a), p),
  /** The Design council, a tool of its own: starts a review and answers at once, goes on with one that stopped, and says what one takes in whole credits and in seconds. */
  "council.start": async (a: Ask, p: StartCouncil) => await startCouncil(signedIn(a), p),
  "council.again": async (a: Ask, p: { team: StartCouncil["team"]; uuid: string; without?: boolean }) => { await councilAgain(signedIn(a), p); },
  "council.cost": async (a: Ask, p: Parameters<typeof councilCost>[1]) => await councilCost(signedIn(a), p),
  /** Asks one member about a finished review. */
  "council.ask": async (a: Ask, p: AskCouncil) => await askCouncil(signedIn(a), p),
  "council.askCost": async (a: Ask, p: Parameters<typeof councilAskCost>[1]) => await councilAskCost(signedIn(a), p),
  /** The text for a coding tool, for some points or for all. */
  "council.fix": async (a: Ask, p: Parameters<typeof councilFix>[1]) => await councilFix(signedIn(a), p),
  /** The address of a picture of a review, for the browser. */
  "council.image": async (a: Ask, p: Parameters<typeof councilImage>[0]) => { signedIn(a); return councilImage(p); },
  /** The team, with what tests take in credits. Which models play is said only to a team that may choose them, and what anything costs at Anthropic to nobody. */
  "teams.get": async (a: Ask, p: { team: Team }) => await teamFor(signedIn(a), p.team, isMacApp(a.request.headers)),
  /** Anthropic's prices and what each job costs with these models. The backend answers only the platform's people. */
  "models.figures": async (a: Ask, p: { use: ModelUse }) => { await cloud("models.get", { token: signedIn(a) }); return figuresOf(p.use, 10); },
  /** The public key of the check that a person asks. */
  "bots.key": async () => ({ key: (await cloud("auth.openings", {})).bot }),
  "requests.ask": async (a: Ask, p: { email: string; answer?: string | null }) => { const ip = ipOf(a.request.headers); await person(p.answer, ip); return await cloud("requests.ask", { email: String(p.email), ip }); },
  "requests.add": async (a: Ask, p: { email: string; key: string; site: string; wants: string }) => { await cloud("requests.add", { email: String(p.email), key: String(p.key), site: String(p.site), wants: String(p.wants), ip: ipOf(a.request.headers) }); },
  "auth.start": async (a: Ask, p: { email: string; answer?: string | null }) => { const ip = ipOf(a.request.headers); await person(p.answer, ip); await cloud("auth.start", { email: String(p.email), ip }); },
  "auth.enter": async (a: Ask, p: { email: string; password: string }) => await opened(a, await cloud("auth.enter", { email: String(p.email), password: String(p.password), ...from(a) })),
  "auth.choose": async (a: Ask, p: { email: string; code: string; password: string }) => await opened(a, await cloud("auth.choose", { email: String(p.email), code: String(p.code), password: String(p.password), ...from(a) })),
  "auth.signOut": async (a: Ask, _: object) => {
    // This browser forgets the person even when the backend can't be told.
    try { if (a.token) await cloud("auth.signOut", { token: a.token }); } finally { await forget(); }
  },
  "auth.deleteAccount": async (a: Ask, _: object) => { await cloud("auth.deleteAccount", { token: signedIn(a) }); await forget(); },

  /** Someone's yes to an audit asked for on another website. Its test starts once this has answered. */
  "intake.approve": async (a: Ask, p: { team: Team; id: string }) => { beginAudit(await cloud("intake.approve", { token: signedIn(a), team: p.team, id: p.id as never })); },
  "tests.start": async (a: Ask, p: StartInput & { team: Team; signedIn?: boolean; /** "mac" plays it in the Mac app, with `chat` by a chat app on that Mac. The backend lets only staff do that. */ place?: "cloud" | "mac"; chat?: string; /** The Mac app said it plays Page tests. */ macPages?: boolean; /** And newsletter and cold email tests. */ macEmails?: boolean; /** And search ad tests. */ macAds?: boolean; /** And social ad, post, banner, profile and prototype tests. */ macSocial?: boolean; /** And document tests. */ macDocs?: boolean; /** And the types in MORE, with translated pages. */ macMore?: boolean; /** And people who use a screen reader. */ macScreenReader?: boolean; /** And the second group that confirms findings. */ macConfirm?: boolean; /** And panel tests. */ macPanels?: boolean } & OnMac) => {
    const token = signedIn(a), start = await cloud("teams.get", { token, team: p.team });
    const mac = p.place === "mac", chat = mac && p.chat ? String(p.chat).slice(0, 40) : undefined;
    return await startTest({ token, team: p.team, source: chat ? "chat" : mac ? "mac" : "web", place: mac ? "mac" : "cloud", chat, signedIn: p.signedIn === true, macPages: p.macPages === true, macEmails: p.macEmails === true, macAds: p.macAds === true, macSocial: p.macSocial === true, macDocs: p.macDocs === true, macMore: p.macMore === true, macScreenReader: p.macScreenReader === true, macConfirm: p.macConfirm === true, macPanels: p.macPanels === true, ...readsOn(p) }, p, start);
  },
  /** What a website calls itself and where its address leads, for the form of a battle. Only its own robots.txt lets it be opened. */
  "tests.siteName": async (a: Ask, p: { team: Team; url: string }) => {
    if ((await cloud("teams.get", { token: signedIn(a), team: p.team })).role === "viewer") throw new CloudError("forbidden", "Viewers can’t start tests. Ask a member to do it.");
    return await siteNamed(String(p.url).slice(0, 2000), a.request.signal);
  },
  /** What a novel, a script, a video or a song takes, for each of the works given: how long their parts are, never their words. The page works out any number of readers from it. */
  "tests.readingCost": async (a: Ask, p: { team: Team; type: SubjectType; form: string; looks: boolean; works: { bytes: number; stills?: number; own?: number }[][]; /** How long each is, for something watched or heard. */ seconds?: number[]; /** It would play on a Mac. */ mac?: boolean }) => {
    const part = z.object({ bytes: z.number().min(0).max(5e6), stills: z.number().int().min(0).max(6).optional(), own: z.number().min(0).max(5e6).optional() }), of = z.object({ type: z.custom<SubjectType>((t) => typeof t === "string" && (isWriting(t) || isMedia(t) || isIdeas(t))), form: z.string().max(40), looks: z.boolean(), works: z.array(z.array(part).max(200)).min(1).max(3), seconds: z.array(z.number().min(1).max(MOST_MINUTES * 60)).optional() }).refine((x) => (isMedia(x.type) ? x.seconds?.length === x.works.length : x.seconds === undefined)).safeParse(p);
    if (!of.success) throw new CloudError("invalid", "The cost of this test can’t be worked out.");
    const { use } = await cloud("teams.get", { token: signedIn(a), team: p.team }), { type, form, looks, works, seconds } = of.data, model = seconds && (await listener()).model;
    return works.map((parts, n) => readingOf(use, { type: type as Exclude<SubjectType, "website">, form, looks, parts, mac: p.mac === true, ...(seconds ? { listen: { seconds: seconds[n]!, model } } : {}) }));
  },
  /** Whether video and sound can be tested now, and whether from a YouTube link too. */
  "media.about": async (a: Ask, _: { team: Team }) => { signedIn(a); const { ready, links } = await listener(); return { ready, links }; },
  /** What YouTube says of a public video, for the form: its title, who made it and its picture. Starts and stores nothing. */
  "media.link": async (a: Ask, p: { team: Team; link: string }) => {
    const t = await cloud("teams.get", { token: signedIn(a), team: p.team });
    if (t.role === "viewer") throw new CloudError("forbidden", "Viewers can’t start tests. Ask a member to do it.");
    const video = await videoAt(String(p.link ?? "").slice(0, 2000));
    return { id: video.id, title: video.title, by: video.by, picture: await pictureOf(video) };
  },
  /** An ad, the page it opens and the emails that follow, met by the same people. `key` is the form's own, kept until what it asks for changes, so a second press or a lost answer never starts another. */
  "tests.startCampaign": async (a: Ask, p: CampaignInput & { team: Team; key: string; /** What the Mac app and chat apps send for a test. A campaign is refused there. */ place?: "cloud" | "mac"; chat?: string }) => {
    const token = signedIn(a), key = String(p.key ?? "");
    if (!/^[\w-]{16,64}$/.test(key)) throw new CloudError("invalid", "Reload this page and start the campaign again.");
    return await startTest({ token, team: p.team, source: "web", place: p.place === "mac" || p.chat ? "mac" : "cloud", key: `campaign:${key}` }, { ad: p.ad, page: p.page, emails: p.emails, limit: p.limit }, await cloud("teams.get", { token, team: p.team }));
  },
  /** What an app's public page says of itself, for the person to check in the form. Starts and stores nothing. */
  "listing.read": async (a: Ask, p: { team: Team; address: string }) => {
    const t = await cloud("teams.get", { token: signedIn(a), team: p.team });
    if (t.role === "viewer") throw new CloudError("forbidden", "Viewers can’t start tests. Ask a member to do it.");
    return await readListing(String(p.address ?? "").slice(0, 2000), a.request.signal);
  },
  /** The pictures of an ad or post taken from a connected account, kept as the team's uploads. */
  "import.pictures": pictures,
  /** The website's panel, made from one of the team's groups. */
  "panels.create": async (a: Ask, p: { team: Team; host: string; name: string; set: string; size: number }) => await createPanel({ token: signedIn(a), team: p.team }, p),
  /** How many of its people remember an earlier test. */
  "panels.remember": async (a: Ask, p: { team: Team; panel: string }) => await panelRemembers({ token: signedIn(a), team: p.team }, String(p.panel)),
  /** An audience test: the same choices as a test, with two groups or more in `sets`. One linked test per audience. */
  "tests.startAudiences": async (a: Ask, p: StartInput & { team: Team; signedIn?: boolean; /** A chat app on the Mac plays every audience, one after another. */ chat?: string; /** It plays what is met part by part. */ macReads?: boolean; /** The Mac app said it plays Page tests. */ macPages?: boolean; /** And newsletter and cold email tests. */ macEmails?: boolean; /** And search ad tests. */ macAds?: boolean; /** And social ad, post, banner, profile and prototype tests. */ macSocial?: boolean; /** And document tests. */ macDocs?: boolean; /** And the types in MORE, with translated pages. */ macMore?: boolean; /** And people who use a screen reader. */ macScreenReader?: boolean }) => {
    const token = signedIn(a), sets = audiencesOf(p), chat = p.chat ? String(p.chat).slice(0, 40) : undefined;
    if (!sets) throw new CloudError("invalid", "Choose two groups of visitors or more.");
    return await startAudiences({ token, team: p.team, source: "web", signedIn: p.signedIn === true, ...(chat ? { place: "mac" as const, chat, macPages: p.macPages === true, macEmails: p.macEmails === true, macAds: p.macAds === true, macSocial: p.macSocial === true, macDocs: p.macDocs === true, macMore: p.macMore === true, macScreenReader: p.macScreenReader === true, ...readsOn(p) } : {}) }, p, await cloud("teams.get", { token, team: p.team }), sets);
  },
  /** The same choices as a test, started by the clock or by an update. */
  "schedules.create": async (a: Ask, p: StartInput & { team: Team; signedIn?: boolean; every: "week" | "month" | "update"; firstAt: number; drop: number }) => {
    if (p.subject) throw new CloudError("invalid", "A test of something other than a website can’t be scheduled yet.");
    if (p.panel) throw new CloudError("invalid", "A panel test can’t be scheduled yet.");
    if (p.battle) throw new CloudError("invalid", "A battle can’t be scheduled.");
    if (p.copy) throw new CloudError("invalid", "A saved copy doesn’t change, so a test on one can’t be scheduled.");
    // The second group would be left out of the schedule's count of people, and the New test page doesn't offer it.
    if (p.confirm) throw new CloudError("invalid", "Confirming findings works with a test started now.");
    const token = signedIn(a), who = { token, team: p.team, signedIn: p.signedIn === true }, start = await cloud("teams.get", { token, team: p.team }), sets = audiencesOf(p);
    // Every audience at once: the schedule keeps one setup per audience and starts them as an audience test.
    const parts = sets ? await prepareAudiences(who, p, start, sets) : null, { setup, limit, kind, other } = parts ? parts[0]! : await prepare(who, { ...p, sets: undefined, counts: undefined }, start);
    if (other) throw new CloudError("invalid", "A comparison can’t be scheduled. Schedule a test of your own website.");
    return await cloud("schedules.create", { ...who, url: setup.url, host: hostOf(setup.url), setup: JSON.stringify(setup), visitors: setup.personas.length, limit, kind, every: p.every, firstAt: Number(p.firstAt), drop: Number(p.drop),
      ...(parts ? { audiences: parts.map((x) => ({ set: x.audience.set, name: x.audience.name, setup: JSON.stringify(x.setup), visitors: x.setup.personas.length, limit: x.limit })) } : {}) });
  },
  /** A monthly test of a competitor's public site. The limit is the one the person typed: nothing here fills one in. */
  "watches.create": async (a: Ask, p: { team: Team; name: string; url: string; set?: string; visitors: number; limit?: number | null; firstAt: number }) => {
    if (typeof p.limit !== "number" || !(p.limit > 0)) throw new CloudError("invalid", "Set a limit for each month’s test.");
    const token = signedIn(a), who = { token, team: p.team }, start = await cloud("teams.get", who);
    const { setup, host, limit, kind } = await prepare(who, { url: String(p.url), mode: "motivation", set: p.set, count: Number(p.visitors), spendLimit: p.limit }, start);
    return await cloud("watches.create", { ...who, name: String(p.name), url: setup.url, host, setup: JSON.stringify({ ...setup, polite: true }), visitors: setup.personas.length, kind, every: "month", limit, firstAt: Number(p.firstAt), drop: 10 });
  },
  /** Smart search, in two steps so the page can say what is happening: the question as filters, then the best matches. Both are one action in Spending. */
  "search.plan": async (a: Ask, p: { team: Team; query: string }) => {
    const token = signedIn(a), query = searchText(p.query), what = act("search", `Searched: ${query.length > 70 ? `${cut(query, 70)}…` : query}`);
    return { act: what.id, plan: await plainly(() => planSearch(gateway(token, p.team, what), query, new Date().toISOString().slice(0, 10), a.request.signal)) };
  },
  "search.rank": async (a: Ask, p: { team: Team; query: string; act: string; plan: Plan }) => {
    const token = signedIn(a), query = searchText(p.query), plan = planShape.parse(p.plan), id = z.uuid().parse(p.act);
    const found = await cloud("search.candidates", { token, team: p.team, ...plan });
    const what = { id, label: `Searched: ${query.length > 70 ? `${cut(query, 70)}…` : query}`, kind: "search" as const };
    return { ...(await plainly(() => rankSearch(gateway(token, p.team, what), query, found.items, a.request.signal))), scanned: found.scanned, considered: found.items.length };
  },
  /**
   * The one matching pass of an audience test, once every audience has finished: Haiku says which findings without a shared problem key
   * are the same problem. Charged as credit and shown in Spending. Answers null while someone else's pass is going.
   */
  "studies.match": async (a: Ask, p: { team: Team; uuid: string; again?: boolean }) => {
    const token = signedIn(a), which = { token, team: p.team, uuid: String(p.uuid) }, again = p.again === true, study = await cloud("studies.get", which);
    if (study.matching && !(again && study.matchingFailed)) return study.matching;
    const claim = await cloud("studies.claimMatching", { ...which, again });
    if (claim === "busy") return null;
    if (claim === "done") return (await cloud("studies.get", which)).matching ?? [];
    // From here the pass is ours. If it fails, the claim is let go; once Claude has answered (and so charged), an empty result is kept instead.
    let paid = false;
    try {
      const parts = await Promise.all(study.audiences.filter((x) => x.test?.status === "finished").map(async (x) => ({ uuid: x.run, run: assemble(await cloud("runs.get", { token, team: p.team, uuid: x.run })) })));
      const brain = gateway(token, p.team, { id: `study:${study.uuid}:match`, label: MATCH_LABEL, kind: "matching" });
      const counted: Brain = { send: async (request, signal) => { const reply = await brain.send(request, signal); paid = true; return reply; } };
      const groups = await plainly(() => matchFindings(counted, looseFindings(parts), a.request.signal));
      await cloud("studies.saveMatching", { ...which, groups });
      return groups;
    } catch (e) {
      await cloud("studies.releaseMatching", { ...which, paid }).catch(() => undefined);
      throw e;
    }
  },
  /** `chat` plays it with a chat app on this Mac; `credit` says the person chose climbOS's own Claude for a report a chat app made. */
  "tests.retest": async (a: Ask, p: { team: Team; uuid: string; finding: string; chat?: string | null; credit?: boolean; macPages?: boolean; macEmails?: boolean; macAds?: boolean; macSocial?: boolean; macDocs?: boolean; /** And the types in MORE, with translated pages. */ macMore?: boolean; macScreenReader?: boolean }) =>
    await retest({ token: signedIn(a), team: p.team, source: "web" }, String(p.uuid), String(p.finding), { ...(p.chat ? { chat: String(p.chat).slice(0, 40) } : {}), credit: p.credit === true, macPages: p.macPages === true, macEmails: p.macEmails === true, macAds: p.macAds === true, macSocial: p.macSocial === true, macDocs: p.macDocs === true, macMore: p.macMore === true, macScreenReader: p.macScreenReader === true }),
  /** Fix and test again: two subject lines climbOS writes for a subject-line or preview finding, with what testing them would cost. Members and up. */
  "tests.subjectOptions": async (a: Ask, p: { team: Team; uuid: string; finding: string; /** The `set` to write others than. */ fresh?: string; /** Only wait for ones being written. */ wait?: boolean; /** The chat app's job that wrote them. */ job?: string }) =>
    await subjectOptions({ token: signedIn(a), team: p.team }, String(p.uuid), String(p.finding), a.request.signal, typeof p.fresh === "string" ? p.fresh.slice(0, 40) : undefined, p.wait === true,
      p.job ? await rewrittenBy({ token: signedIn(a), team: p.team }, String(p.job), { what: "subject", uuid: String(p.uuid), finding: String(p.finding) }) : undefined),
  /** Tests the original subject line beside one or two the person chose, with the same people. `credit` for a report a chat app made. */
  "tests.compareSubjects": async (a: Ask, p: { team: Team; uuid: string; finding: string; options: { subject: string; preview: string }[]; credit?: boolean } & OnThisMac) =>
    await subjectVersions({ token: signedIn(a), team: p.team, source: "web" }, String(p.uuid), Array.isArray(p.options) ? p.options.map((o) => ({ subject: String(o?.subject ?? ""), preview: String(o?.preview ?? "") })) : [],
      { finding: String(p.finding), credit: p.credit === true, ...playedBy(p) }),
  /** Fix and test again for a search ad: two sets of headlines and descriptions climbOS writes for a finding about them, with what testing them may spend. Members and up. */
  "tests.adOptions": async (a: Ask, p: { team: Team; uuid: string; finding: string; /** The `set` to write others than. */ fresh?: string; /** Only wait for ones being written. */ wait?: boolean; /** The chat app's job that wrote them. */ job?: string }) =>
    await adOptions({ token: signedIn(a), team: p.team }, String(p.uuid), String(p.finding), a.request.signal, typeof p.fresh === "string" ? p.fresh.slice(0, 40) : undefined, p.wait === true,
      p.job ? await rewrittenBy({ token: signedIn(a), team: p.team }, String(p.job), { what: "ad", uuid: String(p.uuid), finding: String(p.finding) }) : undefined),
  /** Tests the original ad beside one or two sets the person chose, with the same searchers and results page. `credit` for a report a chat app made. */
  "tests.compareAds": async (a: Ask, p: { team: Team; uuid: string; finding: string; options: { headlines: string[]; descriptions: string[] }[]; credit?: boolean } & OnThisMac) => {
    const list = (v: unknown) => (Array.isArray(v) ? v.slice(0, 50).map((t) => String(t).slice(0, 1000)) : []);
    return await adVersions({ token: signedIn(a), team: p.team, source: "web" }, String(p.uuid), Array.isArray(p.options) ? p.options.slice(0, 3).map((o) => ({ headlines: list(o?.headlines), descriptions: list(o?.descriptions) })) : [],
      { finding: String(p.finding), credit: p.credit === true, ...playedBy(p) });
  },
  /** Fix and test again for a social ad or a post: two versions of its words for a finding about them, with what testing them may spend. Members and up. */
  "tests.socialOptions": async (a: Ask, p: { team: Team; uuid: string; finding: string; /** The `set` to write others than. */ fresh?: string; /** Only wait for ones being written. */ wait?: boolean; /** The chat app's job that wrote them. */ job?: string }) =>
    await socialOptions({ token: signedIn(a), team: p.team }, String(p.uuid), String(p.finding), a.request.signal, typeof p.fresh === "string" ? p.fresh.slice(0, 40) : undefined, p.wait === true,
      p.job ? await rewrittenBy({ token: signedIn(a), team: p.team }, String(p.job), { what: "social", uuid: String(p.uuid), finding: String(p.finding) }) : undefined),
  /** Tests the original words beside one or two versions the person chose, with the same viewers, files and feed. `credit` for a report a chat app made. */
  "tests.compareSocial": async (a: Ask, p: { team: Team; uuid: string; finding: string; options: { text: string; headline: string }[]; credit?: boolean } & OnThisMac) =>
    await socialVersions({ token: signedIn(a), team: p.team, source: "web" }, String(p.uuid), Array.isArray(p.options) ? p.options.slice(0, 3).map((o) => ({ text: String(o?.text ?? "").slice(0, 100_000), headline: String(o?.headline ?? "").slice(0, 2000) })) : [],
      { finding: String(p.finding), credit: p.credit === true, ...playedBy(p) }),
  "visitor.ask": async (a: Ask, p: { team: Team; uuid: string; visit: string; question: string }) => {
    const token = signedIn(a), which = { token, team: p.team, uuid: String(p.uuid) }, question = z.string().trim().min(1, "Type a question.").max(500, "Keep the question under 500 characters.").safeParse(p.question);
    if (!question.success) throw new CloudError("invalid", question.error.issues[0]!.message);
    const [stored, before, { use }] = await Promise.all([cloud("runs.get", which), cloud("afterwards.questions", which), cloud("teams.get", { token, team: p.team })]), run = assemble(stored), visit = run.visits.find((v) => v.id === p.visit);
    if (!visit || !isComplete(visit)) throw new CloudError("invalid", "This visitor didn’t finish the visit, so there is nobody to ask.");
    const answer = await answerOf(token, p.team, use.questions, run, visit, before.filter((q) => q.visit === visit.id), question.data, a.request.signal);
    await cloud("afterwards.answered", { ...which, visit: visit.id, question: question.data, answer });
    return answer;
  },
  /** One question to every visitor who finished. Without `go`: how many would answer and what it would cost, where 1 is 100 credits. */
  "visitor.askAll": async (a: Ask, p: { team: Team; uuid: string; question: string; go: boolean }) => {
    const token = signedIn(a), which = { token, team: p.team, uuid: String(p.uuid) };
    const [stored, before, t] = await Promise.all([cloud("runs.get", which), cloud("afterwards.questions", which), cloud("teams.get", { token, team: p.team })]), run = assemble(stored), count = run.visits.filter(isComplete).length;
    const cost = inCredit(estimateQuestion(t.use.questions) * count, count);
    if (!p.go) return { count, cost, answers: [] as { visit: string; answer: string }[], failed: 0 };
    if (t.role === "viewer") throw new CloudError("forbidden", "Viewers can’t ask visitors. Ask a member to do it.");
    const question = z.string().trim().min(1, "Type a question.").max(500, "Keep the question under 500 characters.").safeParse(p.question);
    if (!question.success) throw new CloudError("invalid", question.error.issues[0]!.message);
    if (!count) throw new CloudError("invalid", "Nobody finished this test, so there is nobody to ask.");
    const brain = gateway(token, p.team, act("questions", askLabel(count, question.data)));
    if (new Set(before.flatMap((q) => (q.batch ? [q.batch] : []))).size >= MOST_ROUNDS) throw new CloudError("invalid", `This report has had ${MOST_ROUNDS} questions to everyone, the most it can take.`);
    // The round is held before Claude is asked, so two people asking at once can't pass the limit together.
    const batch = crypto.randomUUID(), round = { ...which, batch };
    await cloud("afterwards.holdRound", round);
    let all: Awaited<ReturnType<typeof askEveryone>>;
    try { all = await plainly(() => askEveryone(brain, t.use.questions, run, before, question.data, a.request.signal)); }
    catch (e) { await cloud("afterwards.releaseRound", round).catch(() => {}); throw e; }
    const answers = all.flatMap((x) => ("answer" in x ? [x] : []));
    if (!answers.length) {
      // Nothing came back, so nothing is kept: the round is let go.
      await cloud("afterwards.releaseRound", round).catch(() => {});
      const first = all.find((x) => "error" in x); throw new CloudError("claude", first && "error" in first ? first.error : "Nobody could answer. Try again in a minute.");
    }
    // Claude was paid: the answers go into the held round. A second try stores only what the first missed, in the same round.
    const store = () => cloud("afterwards.answeredMany", { ...round, question: question.data, answers });
    await store().catch(async () => { await new Promise((r) => setTimeout(r, 1000)); await store(); });
    return { count, cost, answers, failed: all.length - answers.length };
  },
  /** Without `go`: what the translation would cost, where 1 is 100 credits. */
  "report.translate": async (a: Ask, p: { team: Team; uuid: string; language: string; go: boolean }) => {
    const token = signedIn(a), which = { token, team: p.team, uuid: String(p.uuid) }, language = String(p.language), { known, missing } = await textsOf({ token, team: p.team }, which.uuid, language);
    if (!missing.length) return { ready: true, cost: 0 };
    const t = await cloud("teams.get", { token, team: p.team });
    if (!p.go) return { ready: false, cost: inCredit(estimateTranslation(missing, t.use.translate), 3) };
    await translateAll(token, p.team, t.use.translate, missing, language, a.request.signal, async (words) => { await cloud("afterwards.keep", { ...which, key: `language:${language}`, body: JSON.stringify({ ...known, ...words }) }); });
    return { ready: true, cost: 0 };
  },
  "fixes.send": async (a: Ask, p: { team: Team; uuid: string; finding: string; tracker: string }) => {
    const token = signedIn(a), which = { token, team: p.team, uuid: String(p.uuid) }, /* A task is read outside the team, by whoever sees that repository or project. */ run = withoutRivals(assemble(await cloud("runs.get", which))), finding = run.analysis?.findings.find((f) => f.id === p.finding);
    if (!finding) throw new CloudError("not_found", "That finding doesn’t exist.");
    return await cloud("fixes.send", { ...which, finding: finding.id, tracker: p.tracker as Args<"web", "fixes.send">["tracker"], title: fixTitle(finding), markdown: fixTask(run, finding, `${site()}/app/tests/${which.uuid}?tab=findings`) });
  },
  // Opens the front page once with the key the team set for it. The key itself goes from the cloud to the runner and never comes by here.
  "passes.check": async (a: Ask, p: { team: Team; host: string }): Promise<{ got: boolean; why?: string }> => {
    const which = { token: signedIn(a), team: p.team, host: String(p.host) }, { url } = await cloud("passes.beginCheck", which);
    const found = await readBy<{ got: boolean; why?: string }>({ url, team: p.team, enters: true }, "The website couldn’t be checked. Try again in a minute.");
    await cloud("passes.tried", { ...which, got: found.got });
    return found;
  },
  "window.open": async (a: Ask, p: { team: Team; url: string }) => await openWindow(signedIn(a), p.team, String(p.url)),
  "window.act": async (a: Ask, p: { id: string; acts: Act[] }) => await actIn(signedIn(a), String(p.id), p.acts),
  "window.look": async (a: Ask, p: { id: string; seen: string }) => await lookAt(signedIn(a), String(p.id), String(p.seen)),
  "window.close": async (a: Ask, p: { id: string }) => await closeWindow(signedIn(a), String(p.id)),
  "window.keep": async (a: Ask, p: { team: Team; id: string; url: string }) => await keepWindow(signedIn(a), p.team, String(p.id), String(p.url)),
  /** Local MCP, in the Mac app only: work queued for a chat app, and what the chat app calls through the Mac app. The backend checks the switch and the Mac session. */
  "chat.queue": async (a: Ask, p: { team: Team; app: string; job: Record<string, unknown> }) => await queueJob({ token: signedIn(a), team: p.team }, p.job, String(p.app ?? "").slice(0, 40)),
  "chat.assistant": async (a: Ask, p: { team: Team; app: string; id: string | null; text?: string; yes?: boolean; asked?: string; page: string; /** The Mac app said it plays Page tests. */ macPages?: boolean; /** And newsletter and cold email tests. */ macEmails?: boolean; /** And search ad tests. */ macAds?: boolean; /** And social ad, post, banner, profile and prototype tests. */ macSocial?: boolean; /** And document tests. */ macDocs?: boolean; /** And the types in MORE, with translated pages. */ macMore?: boolean; /** And people who use a screen reader. */ macScreenReader?: boolean }) =>
    await queueAssistant({ token: signedIn(a), team: p.team }, String(p.app ?? "").slice(0, 40), { id: p.id ? String(p.id) : null, ...(p.text !== undefined ? { text: String(p.text) } : { yes: p.yes === true, asked: String(p.asked) }), page: String(p.page ?? "").slice(0, 300), macPages: p.macPages === true, macEmails: p.macEmails === true, macAds: p.macAds === true, macSocial: p.macSocial === true, macDocs: p.macDocs === true, macMore: p.macMore === true, macScreenReader: p.macScreenReader === true }),
  "chat.tool": async (a: Ask, p: { team: Team; app: string; tool: string; args: Record<string, unknown>; /** Which Mac asks, and what its app plays. */ mac?: string; plays?: string[] }) => await chatTool({ token: signedIn(a), team: p.team }, String(p.app ?? "").slice(0, 40), String(p.tool), p.args ?? {}, { ...(p.mac ? { mac: String(p.mac) } : {}), plays: playsOf(p.plays) }),
  "chat.job": async (a: Ask, p: { team: Team; uuid: string }) => { const { input: _, answers: __, ...job } = await cloud("localMcp.get", { token: signedIn(a), team: p.team, uuid: String(p.uuid) }); return job; },
  /**
   * Hands a test to the Mac app, with the address it sends requests to Claude. From here on the test's lease is all it needs.
   * `gateway` is the runner's, the only one older apps know. The cloud's own goes with the test, which every app passes on to its helper as it is.
   */
  "runs.take": async (a: Ask, p: { team: Team; uuid: string; /** Which Mac asks, and what its app plays. */ mac?: string; plays?: string[] }) => { const test = await cloud("runs.take", { token: signedIn(a), team: p.team, uuid: String(p.uuid), ...(p.mac ? { mac: String(p.mac) } : {}), plays: playsOf(p.plays) }), claude = claudeInCloud(); return { test: { ...test, ...(claude ? { claude } : {}) }, gateway: env("RUNNER_URL") }; },

  /** climbOS's assistant: a message, a yes or no to what it proposes, or an old chat to read. */
  "assistant.say": async (a: Ask, p: { team: Team; id: string | null; text: string; page: string }) => await say({ token: signedIn(a), team: p.team, signal: a.request.signal }, p.id ? String(p.id) : null, String(p.text ?? ""), String(p.page ?? "").slice(0, 300)),
  "assistant.decide": async (a: Ask, p: { team: Team; id: string; yes: boolean; /** The proposal they saw. */ asked: string; page: string }) => await decide({ token: signedIn(a), team: p.team, signal: a.request.signal }, String(p.id), p.yes === true, String(p.page ?? "").slice(0, 300), String(p.asked)),
  "assistant.open": async (a: Ask, p: { team: Team; id: string }) => await openChat({ token: signedIn(a), team: p.team, signal: a.request.signal }, String(p.id)),

  /** People for an audience. With customer notes (pasted text, uploaded files) the description may be empty; the files are deleted once read. */
  "people.write": async (a: Ask, p: { team: Team; audience: string; count: number; notes?: string; files?: string[]; /** A country, by its two letters. */ country?: string; /** The type of test they are for, when it isn't a website. */ type?: SubjectType }) => {
    const token = signedIn(a), notes = readNotes(p.notes, p.files), audience = z.string().trim().max(2000).parse(p.audience ?? ""), count = z.number().int().min(1).max(50).parse(p.count);
    const country = z.string().regex(/^[a-z]{2}$/).optional().parse(p.country);
    if (ready.some((c) => c.code === country)) throw new CloudError("invalid", "People from this country are ready to add.");
    if (country && notes) throw new CloudError("invalid", "People for a country are written without customer notes.");
    if (!audience && !notes && !country) throw new CloudError("invalid", "Say who the visitors are, or add what you know about your customers.");
    const { use } = await cloud("teams.get", { token, team: p.team });
    return await writePeople(token, p.team, audience, count, use.people, a.request.signal, notes, testType(p.type), country);
  },
  /** Which groups fit what is about to be tested, and one new one described for it. Kept, so it is asked once. */
  "people.suggest": async (a: Ask, p: { team: Team } & SuggestAsk) => await suggest({ token: signedIn(a), team: p.team, signal: a.request.signal }, askedOf(p)),
  /** What needs nobody to be asked: an answer that was kept, or that it can't be read. Null when a chat app has to be asked (`chat.queue`). */
  "people.suggestion": async (a: Ask, p: { team: Team } & SuggestAsk) => await suggestion({ token: signedIn(a), team: p.team }, askedOf(p)),
  "people.suggested": async (a: Ask, p: { team: Team; host: string; type: string; id: string }) => await suggestedMade({ token: signedIn(a), team: p.team }, { host: String(p.host), type: String(p.type), id: z.string().max(64).parse(p.id) }),
  /** Countries with people of their own, whether the team has them already, and every other country. */
  "world.list": async (a: Ask, p: { team: Team }) => {
    const have = new Set((await cloud("runs.sets", { token: signedIn(a), team: p.team })).map((s) => s.id));
    return { ready: ready.map((c) => ({ ...c, groups: c.groups.map((g) => ({ ...g, added: have.has(g.id) })) })), others };
  },
  /** Puts a country's group with the team's own. One that is there already stays as it is, with whatever the team changed. */
  "world.add": async (a: Ask, p: { team: Team; id: string }) => {
    const token = signedIn(a), g = readyGroup(String(p.id));
    if (!g) throw new CloudError("invalid", "Choose a group from the list.");
    await cloud("runs.saveSet", { token, team: p.team, id: g.id, name: g.name, about: g.about, people: JSON.stringify(g.people), count: g.people.length, onlyNew: true });
    return { id: g.id };
  },
  /** A short description of a group, written by Claude from its people. */
  "people.describe": async (a: Ask, p: { team: Team; people: Persona[]; /** The type of test they are for, when it isn't a website. */ type?: SubjectType }) => {
    const token = signedIn(a), list = people.parse(p.people) as Persona[];
    if (!list.length) throw new CloudError("invalid", "Add visitors first, then Claude can describe them.");
    const { use } = await cloud("teams.get", { token, team: p.team });
    return await describePeople(token, p.team, list, use.people, a.request.signal, testType(p.type));
  },
  "people.save": async (a: Ask, p: { team: Team; id: string; name: string; about?: string; people: Persona[] | null; hidden?: boolean; basedOn?: string; /** The shares its people were matched to. Empty clears them. */ traffic?: string }) => {
    const list = p.people === null ? null : withFaces(groupPeople.parse(p.people) as Persona[]);
    const about = z.string().trim().max(200, "Keep the description to 200 characters.").optional().parse(p.about);
    // The one line about customer notes or traffic. Never the notes or the file themselves.
    const basedOn = z.string().trim().max(200).regex(/^[^\r\n]*$/).optional().parse(p.basedOn), traffic = z.string().optional().parse(p.traffic);
    if (traffic && !fitsTraffic(traffic)) throw new CloudError("invalid", "That traffic summary can’t be read.");
    await cloud("runs.saveSet", { token: signedIn(a), team: p.team, id: p.id, name: p.name, ...(about === undefined ? {} : { about }), people: list && JSON.stringify(list), count: list?.length ?? 0, hidden: p.hidden === true || undefined, ...(basedOn ? { basedOn } : {}), ...(traffic === undefined ? {} : { traffic }) });
  },

  /** The team's own key, kept sealed. */
  "key.save": async (a: Ask, p: { team: Team; key: string | null }) => {
    const token = signedIn(a), key = p.key === null ? null : String(p.key).trim();
    if (key !== null) {
      if (!(await cloud("teams.get", { token, team: p.team })).customKey.allowed) throw new CloudError("forbidden", "This team uses climbOS credits.");
      await works(key);
    }
    await cloud("teams.setCustomKey", { token, team: p.team, key });
  },
  /** climbOS's own key, which pays for everyone else. The platform owner only. */
  "models.saveKey": async (a: Ask, p: { key: string }) => {
    const token = signedIn(a), key = String(p.key).trim();
    await cloud("models.account", { token });
    await works(key);
    await cloud("models.setKey", { token, key });
  },
  /** Google's key, for listening. The platform owner only. */
  "models.saveListenKey": async (a: Ask, p: { key: string }) => {
    const token = signedIn(a), key = String(p.key).trim();
    await cloud("models.listenAccount", { token });
    await listens(key);
    await cloud("models.setListenKey", { token, key });
  },

  "logo.save": async (a: Ask, p: { team: Team; /** Base64. */ picture: string | null }) => {
    const token = signedIn(a), { team } = p;
    if (p.picture === null) { await cloud("teams.setLogo", { token, team, logo: null }); return; }
    const raw = Buffer.from(String(p.picture), "base64");
    if (raw.length > 4_000_000) throw new CloudError("invalid", "Use a picture under 4 MB.");
    const url = await cloud("teams.logoUploadUrl", { token, team });
    // Drawn again from its pixels, so nothing else in the file is kept.
    const png = await (async () => {
      const image = sharp(raw, { limitInputPixels: 40_000_000 }), { format } = await image.metadata();
      if (!["png", "jpeg", "webp"].includes(format)) throw new Error("format");
      return await image.rotate().resize({ width: 800, height: 320, fit: "inside", withoutEnlargement: true }).png().toBuffer();
    })().catch(() => { throw new CloudError("invalid", "Use a PNG, JPEG or WebP picture."); });
    const sent = await fetch(url, { method: "POST", headers: { "content-type": "image/png" }, body: new Uint8Array(png) });
    if (!sent.ok) throw new CloudError("server", "The logo couldn’t be saved. Try again.");
    await cloud("teams.setLogo", { token, team, logo: ((await sent.json()) as { storageId: NonNullable<Args<"web", "teams.setLogo">["logo"]> }).storageId, drawn: await seen(png) });
  },
  /** A picture of the team's own look, or null to remove it. */
  "look.picture": async (a: Ask, p: { team: Team; picture: Picture; /** Base64. */ file: string | null }) => {
    const token = signedIn(a), { team, picture } = p;
    if (!PICTURES.includes(picture)) throw new CloudError("invalid", "That picture has no place.");
    if (p.file === null) { await cloud("looks.setPicture", { token, team, picture, file: null }); return; }
    let drawn: Args<"web", "looks.setPicture">["drawn"];
    const file = await storeLook(token, team, async () => { const png = await drawPicture(Buffer.from(String(p.file), "base64"), picture); drawn = await seen(png); return [png, "image/png"]; });
    await cloud("looks.setPicture", { token, team, picture, file, drawn });
  },
  /** The team's own font for headings or for text, or null to remove it. */
  "look.font": async (a: Ask, p: { team: Team; part: "heading" | "text"; /** Base64. */ file: string | null; /** The file's name, which becomes the font's. */ name?: string; /** Somebody ticked that the team may use it. */ may?: boolean }) => {
    const token = signedIn(a), { team, part } = p;
    if (p.file === null) { await cloud("looks.setFont", { token, team, part, font: null }); return; }
    if (p.may !== true) throw new CloudError("invalid", "Tick that your team may use this font first.");
    const raw = Buffer.from(String(p.file), "base64"), file = await storeLook(token, team, async () => [raw, readFont(raw)]);
    await cloud("looks.setFont", { token, team, part, font: { file, name: String(p.name ?? "").replace(/\.(woff2?|ttf|otf)$/i, "") } });
  },
  /** A made-up report in the team's look with what isn't saved yet, for the preview. */
  "look.report": async (a: Ask, p: { team: Team; medium: "report" | "pdf" } & Typed) => ({ html: await sampleReport(await cloud("looks.get", { token: signedIn(a), team: p.team }), { medium: p.medium === "pdf" ? "pdf" : "report", part: p.part, brand: p.brand }) }),
  /** A person's own picture, or, with `team`, the picture of someone in a team the caller runs. The browser sends a square; it is drawn again here. */
  "picture.save": async (a: Ask, p: { user: User; team?: Team; /** Base64, or null to remove it. */ picture: string | null }) => {
    const token = signedIn(a), who = { token, user: p.user, ...(p.team ? { team: p.team } : {}) };
    if (p.picture === null) { await cloud("pictures.set", { ...who, picture: null }); return; }
    const raw = Buffer.from(String(p.picture), "base64");
    if (raw.length > 2_000_000) throw new CloudError("invalid", "Use a picture under 2 MB.");
    const url = await cloud("pictures.uploadUrl", who);
    const webp = await (async () => {
      const image = sharp(raw, { limitInputPixels: 40_000_000 }), { format } = await image.metadata();
      if (!["png", "jpeg", "webp"].includes(format)) throw new Error("format");
      return await image.rotate().resize({ width: 256, height: 256, fit: "cover", position: "centre" }).webp({ quality: 86 }).toBuffer();
    })().catch(() => { throw new CloudError("invalid", "Use a PNG, JPEG or WebP picture."); });
    const sent = await fetch(url, { method: "POST", headers: { "content-type": "image/webp" }, body: new Uint8Array(webp) });
    if (!sent.ok) throw new CloudError("server", "The picture couldn’t be saved. Try again.");
    await cloud("pictures.set", { ...who, picture: ((await sent.json()) as { storageId: NonNullable<Args<"web", "pictures.set">["picture"]> }).storageId });
  },
  /** The team's own picture, from an owner or admin. The browser sends a square; it is drawn again here. */
  "teamPicture.save": async (a: Ask, p: { team: Team; /** Base64, or null to remove it. */ picture: string | null }) => {
    const token = signedIn(a), who = { token, team: p.team };
    if (p.picture === null) { await cloud("pictures.setTeam", { ...who, picture: null }); return; }
    const raw = Buffer.from(String(p.picture), "base64");
    if (raw.length > 2_000_000) throw new CloudError("invalid", "Use a picture under 2 MB.");
    const url = await cloud("pictures.teamUploadUrl", who);
    const webp = await (async () => {
      const image = sharp(raw, { limitInputPixels: 40_000_000 }), { format } = await image.metadata();
      if (!["png", "jpeg", "webp"].includes(format)) throw new Error("format");
      return await image.rotate().resize({ width: 256, height: 256, fit: "cover", position: "centre" }).webp({ quality: 86 }).toBuffer();
    })().catch(() => { throw new CloudError("invalid", "Use a PNG, JPEG or WebP picture."); });
    const sent = await fetch(url, { method: "POST", headers: { "content-type": "image/webp" }, body: new Uint8Array(webp) });
    if (!sent.ok) throw new CloudError("server", "The picture couldn’t be saved. Try again.");
    await cloud("pictures.setTeam", { ...who, picture: ((await sent.json()) as { storageId: NonNullable<Args<"web", "pictures.setTeam">["picture"]> }).storageId });
  },

  "domain.records": async (a: Ask, p: { team: Team }) => {
    const { domain } = await cloud("teams.get", { token: signedIn(a), team: p.team });
    return domain && [{ type: "CNAME", name: domain.host, value: CNAME }, { type: "TXT", name: `_climbos.${domain.host}`, value: proof(p.team, domain.host) }];
  },
  /** The team's own sending address. What it returns is `senders.get` as it is now, with the DNS records to set. */
  "sender.add": async (a: Ask, p: { team: Team; address: string }) => await cloud("senders.add", { token: signedIn(a), team: p.team, address: String(p.address ?? "").slice(0, 300) }),
  "sender.check": async (a: Ask, p: { team: Team }) => await cloud("senders.check", { token: signedIn(a), team: p.team }),
  "sender.remove": async (a: Ask, p: { team: Team }) => { await cloud("senders.remove", { token: signedIn(a), team: p.team }); },
  "domain.check": async (a: Ask, p: { team: Team }) => {
    const token = signedIn(a), { domain } = await cloud("teams.get", { token, team: p.team });
    if (!domain) throw new CloudError("invalid", "Add an address first.");
    const [txt, cname] = await Promise.all([lookup(dns.resolveTxt(`_climbos.${domain.host}`)), lookup(dns.resolveCname(domain.host))]);
    const owned = txt.some((t) => t.join("") === proof(p.team, domain.host)), pointed = cname.some((c) => c.toLowerCase().replace(/\.$/, "").endsWith("vercel-dns.com"));
    const served = owned && pointed && (await serveDomain(domain.host));
    await cloud("teams.markDomain", { token, team: p.team, host: domain.host, verified: served });
    return {
      verified: served,
      problem: served ? null : !owned ? "The TXT record isn’t there yet. DNS changes can take an hour." : !pointed ? "The CNAME record isn’t there yet. DNS changes can take an hour." : "The records are right, but the address couldn’t be switched on. Contact climbOS support.",
    };
  },
};

type Custom = typeof custom;
type Asked<F extends Direct> = Args<"web", F> extends { token: string } ? Omit<Args<"web", F>, "token"> : never;
/** What each call takes and answers, for the browser. */
export type Calls = { [F in Direct]: { args: Asked<F>; result: Result<"web", F> } } & { [F in keyof Custom]: { args: Parameters<Custom[F]>[1]; result: Awaited<ReturnType<Custom[F]>> } };

export async function perform(a: Ask, fn: string, args: Record<string, unknown>) {
  if (Object.hasOwn(custom, fn)) return await (custom[fn as keyof Custom] as (a: Ask, p: object) => Promise<unknown>)(a, args);
  if ((direct as readonly string[]).includes(fn)) return await cloud(fn as Direct, { ...args, token: signedIn(a) } as never);
  throw new CloudError("unknown", "Unknown function");
}
