"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useTransition, type ComponentProps } from "react";
import { conditions, onPage, copyCantDo, confirmPeople, MOST_ASKERS, hostOf, isDocument, isEverydayType, isMore, testPeople, ids, isPrivate, model, title, webAddress, type Condition, type Devices, type Mode, READY, type Ready, likelyVisit, untimed, battleReady } from "@climbos/engine";
import { quickLimit } from "@/lib/doc-words";
import { call, refresh, useAct, useData } from "@/lib/call";
import { firstTime, hourName } from "@/lib/first-time";
import { About, about, credits as creditsOf, day, DOLLAR, limitSaid, mostBeside, mostSaid, plural } from "@/lib/format";
import { homeOf, NO_PROJECTS, projectsFor } from "@/lib/home";
import { usualReaders } from "@/lib/readers";
import { BlanksCard, fillsOf } from "./blanks-card";
import { SavedIn } from "./saved-in";
import { canBeQuick, HowThorough, Templates } from "./new-test-parts";
import { askMac, playHere, useMac, useMacInfo, useMacSignIns } from "@/lib/mac";
import { Button, ButtonLink, Card, cx, Field, Icon, IconButton, NumberField, Pad, Picks, Row, Select, Sheet, Switch, TextArea, Tiles, textLink, Notice, type IconName, Empty } from "@/ui/kit";
import { MOST_AUDIENCES } from "@climbos/cloud/audiences";
import { colorOf } from "@/lib/audience-colors";
import { blank, confirmDefault, draft, type Draft, type Kind, type Repeat, untouched, useApp, spends, VIEWER_NOTE } from "./app";
import { useMoreCredit } from "./more-credit";
import { REPEATS } from "@/lib/repeats";
import { useSets } from "./sets";
import { Glance } from "./badge";
import { SpreadCard } from "./spread-card";
import { SignInWindow } from "./window";
import { confirmNote } from "./seen-tag";
import { MoreCompetitors } from "./more-competitors";
import { ChatPrompt, RunOn, useConnected, useLocalMcpKnown } from "./chat-app";
import { CvForm, DeckForm, JobForm, PaperForm } from "./new-test-docs";
import { EVERYDAY_FORMS } from "./new-test-everyday";
import { visitSite } from "@/lib/everyday-draft";
import { audienceShares, eachShown, writingAhead } from "@/lib/ad-limits";
import { afterStart, fromLink, fromWatch, macFillsFiles, macPlaysCopies, macPlaysMore, macPlaysConfirm, macPlaysPanels, macSays, macUnheard, metByPart, opened, offersConfirm, offersMac, waitsForMac, pageOf, pickType, subjectStart, TypeChooser } from "./new-test-types";
import { importedOf, originsToKeep } from "@/lib/import";
import { edited } from "@/lib/templates";
import { keepDraft, keptDraft } from "@/lib/draft-kept";
import { noteStart } from "./start-note";
import { BattleForm, ToBattle } from "./new-test-battle";
import { ReadyTasks } from "./ready-tasks";
import { asCampaign, CampaignEntry, CampaignForm, ELSEWHERE } from "./new-test-campaign";
import { isInbox, SubjectForm, subjectWhy } from "./new-test-email";
import { AdForm, isSerp, StartState, testsLanding } from "./new-test-ad";
import { SocialForm } from "./new-test-social";
import { BannerForm, ProfileForm, PrototypeForm } from "./new-test-more";
import { forgetWorks, WRITING_FORMS, workSaid } from "./new-test-writing";
import { costAsked, forgetStored, sendWorks, versionsIn, wordsAbout } from "@/lib/writing-draft";
import { isWriting, MOST_BY_CHAT } from "@/lib/writing-words";
import { useWorks } from "@/lib/works";
import { useMedia } from "@/lib/media";
import { forgetSent, mediaCost, sendMedia, wordsOfMedia } from "@/lib/media-draft";
import { isMedia, NOT_NOW, thingOf } from "@/lib/media-words";
import { ALL_BLIND, isIdeas } from "@/lib/idea-words";
import { usePictures } from "@/lib/ideas";
import { forgetSentIdeas, ideasCost, sendIdeas, unseenIn, wordsOfIdeas } from "@/lib/ideas-draft";
import { forgetIdeas, IDEA_PAGES, ideasSaid, ideaThing } from "./new-test-ideas";
import { forgetMedia, listeningTo, MEDIA_PAGES, mediaSaid } from "./new-test-media";
import { ANSWER_LINE, MORE_FORMS, moreDoing, peopleNote, TranslatedSection } from "./new-test-kinds";
import { confirmCost, confirmReading, meanReading, readingCost, roomFor, shortOf, siteCost, testCost } from "@/lib/more-cost";
import { emailsOf, readersOf, translatedOf, translatedWhy, watchOf } from "@/lib/more-draft";
import { usePanel, WhoTests } from "./panel-card";
import { opensPage, playsOn, sceneOf, versionsOf } from "@/lib/social-draft";
import { addFiles, removeFile, retryFile, useDraftChanges } from "@/lib/uploads";
import { typeLook, wordsOf } from "@/lib/test-types";
import { WorldSheet } from "./world-sheet";
import { CopyRows, useSavedCopy } from "./new-test-copy";
import { SuggestedAudiences, useSuggestion, type Tested } from "./new-test-suggest";
import { Chosen, Disclosure, StepBar, StepHead, stepInAddress, stepOf, STEPS, StepsRow, type Line, type Reason, type Step } from "./new-test-steps";

const KINDS: { id: Kind; title: string; note: string; icon: IconName }[] = [
  { id: "full", title: "Full test", note: "A graded report with problems, replays and groups", icon: "users" },
  { id: "quick", title: "Quick check", note: "Three visitors and a one-page answer, usually under 200 credits", icon: "bolt" },
  { id: "competitor", title: "Compare with a competitor", note: "The same visitors try both websites", icon: "arrow-right-arrow-left" },
  { id: "versions", title: "Compare two versions", note: "The same visitors try two designs, before you choose one", icon: "code-compare" },
];
/** Motivation first: it is the default, and the one most tests should use. */
const MODES: Mode[] = ["motivation", "blind", "task"];
/** How ready people are to buy when they arrive, out of every five. */
const MIXES: Record<Ready, { title: string; note: string }> = {
  curious: { title: "Mostly curious", note: "Of 5 people, 3 are only curious and 2 are deciding" },
  mix: { title: "A mix", note: "Of 5 people, 1 is ready, 3 are deciding and 1 is only curious" },
  ready: { title: "Mostly ready to buy", note: "Of 5 people, 3 are ready and 2 are deciding" },
};
const MODE_ICONS: Record<Mode, IconName> = { blind: "eye", motivation: "message", task: "arrow-pointer" };
/** What a test drawn by a scene of its own is, for each scene: who takes part, what they do under the page's title, and its form. */
const SCENES = {
  feed: { who: "Who sees it", does: "meet it in a feed between other posts", Form: SocialForm },
  article: { who: "Who reads", does: "read an article with your banners in its ad places", Form: BannerForm },
  profile: { who: "Who visits", does: "look at your profile", Form: ProfileForm },
  screens: { who: "Who tries it", does: "click through your prototype", Form: PrototypeForm },
} as const;
/** The same for each document with a form of its own. A press release is found in an inbox, as an email is. */
const DOCS: Partial<Record<string, { who: string; does: string; Form: (p: ComponentProps<typeof JobForm>) => React.ReactNode }>> = {
  deck: { who: "Who reads", does: "flip through your deck", Form: DeckForm },
  proposal: { who: "Who reads", does: "read your proposal", Form: PaperForm },
  onePager: { who: "Who reads", does: "skim your one-pager", Form: PaperForm },
  cv: { who: "Who hires", does: "go through your CV as if it lay in a pile of applications", Form: CvForm },
  jobPost: { who: "Who looks for a job", does: "find your job post on a job site", Form: JobForm },
};
const PRESS = "journalists";
const COUNTS = [5, 10, 15, 25, 50], CUSTOM = -1, FORM = "new-test";
/** Pages the site's own checks may look at. More pages take longer but cost no credit. */
const PAGE_COUNTS = [5, 10, 25, 50];
const CONDITIONS = ["", ...Object.keys(conditions)] as (Condition | "")[];
const DAYS = Array.from({ length: 7 }, (_, n) => new Intl.DateTimeFormat("en", { weekday: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2027, 0, 3 + n)))); // 3 January 2027 is a Sunday
export function NewTest() {
  const { role } = useApp();
  if (!spends(role)) return (
    <Empty fill icon="eye" title="You can read this team’s reports" text={`${VIEWER_NOTE} Ask an admin to make you a member.`}><ButtonLink kind="primary" href="/app">Go to Home</ButtonLink></Empty>
  );
  return <Starting />;
}
function Starting() {
  const { team, me } = useApp(), router = useRouter(), q = useSearchParams(), { sets } = useSets(), { data: teamNow } = useData("teams.get", { team }), { data: credit } = useData("credits.balance", { team });
  /** The form with what this page's link asks for. */
  const asLinked = (d: Draft) => {
    const live = q.get("versions"), preview = q.get("with"), asked = q.get("repeat") === "week" && d.repeat === "once" ? { ...d, repeat: "week" as const, campaign: undefined } : d;
    return fromWatch(live && preview ? fromLink(asked, live, preview) : asked, { watch: q.get("watch"), type: q.get("type"), site: q.get("site") });
  }, link = [...q].filter(([k]) => k !== "step").join();
  const [fresh] = useState(untouched), [d, setD] = useState<Draft>(() => {
    const now = asLinked(draft.now);
    // The server draws this page for everyone, so what one person's link asks for is never kept there.
    if (typeof window !== "undefined") draft.now = now;
    return now;
  }), { busy: working, error, setError, act } = useAct();
  // Still busy while the next page opens, so a second press can't start the test twice.
  const [leaving, leave] = useTransition(), busy = working || leaving, go = (to: string) => leave(() => router.push(to));
  const [custom, setCustom] = useState(false), [asked, setAsked] = useState(opened.options), [adjusting, setAdjusting] = useState(false), [world, setWorld] = useState(false), /* A number typed above the most: it isn’t taken, and Start waits for another. */ [over, setOver] = useState<{ count?: string | null; limit?: string | null; drop?: string | null }>({}), /* A group just added, until the list has it: a test may not start with other people meanwhile. */ [coming, setComing] = useState<string | null>(null), { mcp, known: mcpKnown, here: macMay } = useLocalMcpKnown(), connected = useConnected(Boolean(mcp?.canStart));
  // The step is in the address too, so a reload or a link opens the same one. A schedule asked for with its website already there only needs checking.
  const inUrl = stepOf(q.get("step")), [seen, setSeen] = useState(inUrl), [at, setAt] = useState<{ step: Step; to?: string; n: number }>(() => ({ step: !q.get("step") && q.get("repeat") === "week" && webAddress(d.address) ? 3 : inUrl, n: 0 })), step = at.step;
  if (inUrl !== seen) { setSeen(inUrl); if (inUrl !== step) setAt((x) => ({ step: inUrl, n: x.n + 1 })); }
  // After a reload the form is the one the person was in. Not while it is first drawn: the server draws it too, and knows nothing of it.
  useLayoutEffect(() => { const was = fresh ? keptDraft(me.id, team) : null; if (was) setD((draft.now = was.link === link || !link ? was.draft : asLinked(was.draft))); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, before anything is typed
  // Not at every letter. What was typed last is kept as the page goes, and so is the empty form after a start.
  useEffect(() => { const t = setTimeout(() => keepDraft(me.id, team, link, draft.now), 300); return () => clearTimeout(t); }, [d, me.id, team, link]);
  useEffect(() => { const keep = () => keepDraft(me.id, team, link, draft.now); window.addEventListener("pagehide", keep); return () => { window.removeEventListener("pagehide", keep); keep(); }; }, [me.id, team, link]);
  const box = useRef<HTMLDivElement>(null), body = useRef<HTMLFormElement>(null), [spread, setSpread] = useState(opened.people);
  /** Opens a step, or one part of it. */
  const open = (to: Step, part?: string) => {
    stepInAddress(step, to);
    if (part === "options") setAsked((opened.options = true));
    setAt((x) => ({ step: to, to: part, n: x.n + 1 }));
  };
  // The keyboard goes where the person went: to the part asked for, or to the step's name with the step in view from its top.
  useEffect(() => {
    const find = (part: string) => body.current?.querySelector<HTMLElement>(`[data-at="${part}"] :is(input, textarea, button):not([disabled])`);
    if (!at.n) { if (at.step === 1) find("address")?.focus({ preventScroll: true }); return; }
    const part = at.to ? find(at.to) : null;
    if (part) { part.focus({ preventScroll: true }); part.scrollIntoView({ block: "center" }); return; }
    body.current?.querySelector<HTMLElement>(`[data-head="${at.step}"]`)?.focus({ preventScroll: true });
    const top = body.current?.offsetTop ?? 0;
    // Where the hill would leave little room for the step, the step comes first.
    box.current?.scrollTo?.({ top: top < box.current.clientHeight / 2 ? 0 : top });
  }, [at]);
  const set = (part: Partial<Draft>) => {
    // Who the person picks is kept for this type; another type starts with people who fit it.
    const chose = ("set" in part || "sets" in part) && !("type" in part) ? { picked: { ...draft.now.picked, [draft.now.type ?? "website"]: { set: part.set ?? draft.now.set, sets: part.sets ?? draft.now.sets } } } : {};
    // An address typed by hand is the project from then on, for whatever is tested next.
    draft.now = { ...draft.now, ...edited(part), ...chose, ...("address" in part && !("project" in part) ? { project: undefined } : {}) }; setD(draft.now); setError(null);
  };
  // Files keep uploading while the person is elsewhere; the form follows them here.
  useDraftChanges(useCallback(() => setD(draft.now), []));
  // Anything but a website is kept in a project, which New test chooses by itself: a website, or only a name.
  const { data: projects } = useData("projects.list", { team }), { data: named, error: unread } = useData("projects.names", { team }), known = named ?? (unread ? NO_PROJECTS : undefined);
  const page = pageOf(d), home = page ? homeOf(d, known) : null, /* The form as its checks read it: a project that is only a name has no address. */ placed: Draft = page ? { ...d, project: home?.project, address: home?.site ? `https://${home.site}` : "" } : d, words = wordsOf({ subject: page && { type: page.type, title: "", files: [], fields: page.fields ?? {} } });
  const macInfo = useMacInfo(), quick = d.kind === "quick", two = !page && (d.kind === "competitor" || d.kind === "versions");
  // Only the Mac app saves a website, and only it speaks of a copy.
  const mac = useMac(), mayCopy = !page && !two && mac && macPlaysCopies(macInfo), typedUrl = webAddress(d.address), copied = useSavedCopy(d, typedUrl ? hostOf(typedUrl) : "", mayCopy), copying = copied.on;
  const repeat = two || page || copying ? "once" : d.repeat, scheduled = repeat !== "once", usual = teamNow ? teamNow.defaults.spendLimit / DOLLAR : 20;
  // Only a Mac app that says it plays Page tests (or emails, or search ads) offers This Mac or a chat app for one. Until it has answered, such a test waits.
  const type = page?.type ?? "website", inbox = isInbox(type), serp = isSerp(type), scene = sceneOf(page?.type), media = isMedia(type) ? type : null, /* Met part by part, from a file that this browser made ready. */ ideas = isIdeas(type), written = isWriting(type) || media !== null || ideas, thing = media ? thingOf(media) : ideas ? ideaThing(page!) : "text", more = MORE_FORMS[type] ?? EVERYDAY_FORMS[type] ?? WRITING_FORMS[type] ?? MEDIA_PAGES[type] ?? IDEA_PAGES[type], looks = scene ? SCENES[scene] : DOCS[type] ?? more, translated = copying ? null : translatedOf(d), language = translated?.language, docs = isDocument(type), macPages = macMay && offersMac(type, macInfo) && (!language || macPlaysMore(macInfo)), asking = waitsForMac(type, macInfo) || (Boolean(language) && macInfo === undefined);
  // A social ad, a post or a banner set can be tested beside up to two more versions: one test each, on climbOS servers, with one group.
  const versions = page ? versionsOf(d).length + 1 : 1, compared = versions > 1, everyVersion = versions === 2 ? "both versions" : `all ${versions} versions`, plays = playsOn(d);
  // A novel, a script or an article: its text is in this browser, and what it takes is worked out on the server from how long its parts are.
  useWorks(); useMedia(); usePictures();
  const parts = media ? mediaCost(d) : ideas ? ideasCost(d) : written ? costAsked(d) : null, { data: may } = useData("assets.mayTest", written ? {} : null), { data: ears } = useData("media.about", media ? { team } : null), /* Nobody can listen now, so nothing of it could start. */ deaf = ears?.ready === false, [sending, setSending] = useState<number | null>(null);
  // What is met part by part plays on this Mac with its versions, one after another. Those of anything else are on climbOS servers.
  const steps = macPages && metByPart(type), alone = !two && !scheduled && (!compared || steps), letters = isWriting(type) ? Math.max(0, ...versionsIn(d).map((v) => v.laid?.words ?? 0)) : 0, tooLong = letters > MOST_BY_CHAT;
  const mayChat = mac && alone && !quick && macPages && type !== "aiAnswer", canChat = mayChat && Boolean(mcp?.canStart) && !tooLong;
  const ticked = (d.sets.length ? d.sets : [d.set]).flatMap((id) => sets.filter((x) => x.id === id)), whole = ticked.length ? ticked : [sets[0]!], /* Only people whose first language it is read a translated page. */ unseen = ideas && unseenIn(d), picked = language ? whole.map((g) => ({ ...g, people: readersOf(g.people, language) })) : /* There is only a picture, so the next ones take the place of whoever is blind. */ unseen ? whole.map((g) => ({ ...g, people: g.people.filter((x) => x.need !== "screenReader") })) : whole;
  // The website's panel, when it has one: the same people as last time, who remember. It plays one test at a time.
  const site = usePanel(placed, projects), wanted = d.count ?? teamNow?.defaults.visitorCount ?? 10;
  // Why this Mac can't play the chosen people, though it plays this type of test. A panel's people are only known to the server.
  const groups = d.kind === "full" && !compared ? picked : picked.slice(0, 1), unheard = macPages && !asking && !(d.panel && !quick && site.panel && macPlaysPanels(macInfo)) ? macUnheard(macInfo, groups.flatMap((g) => testPeople(g.people, (groups.length > 1 ? d.counts[g.id] : undefined) ?? wanted, quick))) : null;
  // In the Mac app a test starts on this Mac, with the chat app that is connected. What the person chooses instead holds for this test. Nobody but them ever turns a chat app's test into a paid one.
  const usualChat = d.place === "cloud" || d.signedIn || unheard ? null : (connected?.[0] ?? null), chat = canChat ? (d.by !== undefined ? d.by : usualChat) : null, /* Until it is known whether one is connected, nothing is started that takes credits. */ finding = mac && macPages && alone && d.place === undefined && (!mcpKnown || (mayChat && !tooLong && d.by === undefined && !d.signedIn && Boolean(mcp?.canStart) && connected === undefined));
  const onMac = mac && macPages && (d.place ?? "mac") === "mac" && !unheard;
  // The people who click a search ad go on to its landing page, on climbOS servers and with one group.
  const landing = testsLanding(d, chat !== null || (onMac && alone));
  const panelWhy = copying ? "A panel looks at the live website, so a group goes through the copy." : translated ? "A translated page is read by a group." : two || scheduled || compared || landing ? "The panel plays one test at a time, started now." : (chat !== null || onMac) && !macPlaysPanels(macInfo) ? "This Mac can’t play panel tests yet. Update climbOS, or run the test on climbOS servers." : null;
  const panel = d.panel && !quick && !panelWhy ? site.panel : null;
  // Several groups make an audience test: one test per group. Quick checks and comparisons use one.
  // Asked for again until it is there, in case the first try was lost.
  const late = coming !== null && !sets.some((x) => x.id === coming);
  useEffect(() => { if (!late) return; const again = setInterval(() => refresh("runs.sets"), 3000); return () => clearInterval(again); }, [late]);
  const single = d.kind !== "full" || landing || compared || panel !== null, many = !single && picked.length > 1, people = picked[0]!, most = Math.min(many ? Math.max(...picked.map((x) => x.people.length)) : people.people.length, type === "aiAnswer" ? MOST_ASKERS : Infinity), own = teamNow !== undefined && teamNow.pays !== "credit";
  const here = (onMac && alone && !many) || chat !== null, t = teamNow && { ...teamNow, costs: (here && !chat && teamNow.macCosts) || teamNow.costs };
  const { data: readings } = useData("tests.readingCost", parts && { team, ...parts, ...(here && !chat ? { mac: true } : {}) }), reading = readings && meanReading(readings);
  /** What is set aside while it is listened to: on average, and for the longest version. */
  const aside = reading?.aside ?? 0, asideMost = Math.max(0, ...(readings ?? []).map((r) => r.aside ?? 0)), /* Never less than it is. */ up = (units: number) => Math.ceil(units * 100 - 1e-9) / 100;
  const count = panel ? panel.size : quick ? testPeople(people.people, 0, true).length : Math.min(wanted, most);
  /** Visitors from one audience: its own number from Adjust, or the shared one, at most the group's size. */
  const countOf = (g: typeof people) => Math.min(d.counts[g.id] ?? count, g.people.length, most), counts = many ? picked.map(countOf) : [count], allSame = counts.every((n) => n === counts[0]);
  // The people the test will use, the same ones the server picks when it starts.
  const using = (many ? picked : [people]).flatMap((g) => testPeople(g.people, countOf(g), quick));
  // A competitor comparison takes up to two more websites. Blank boxes are left out.
  const typed = d.kind === "competitor" ? (d.more ?? []).filter((m) => m.trim()) : [], extras = typed.map((m) => webAddress(m)), sites = two ? 2 + typed.length : 1;
  const extraWrong = extras.some((x) => !x || isPrivate(x)) || new Set([webAddress(d.address), webAddress(d.other), ...extras]).size !== sites;
  const second = two ? webAddress(d.other) : null;
  // 3 more people can confirm the findings of one test of one group on credit. A quick check of an email does unless switched off.
  // On This Mac only when the Mac app says it plays the second group.
  // And only when the group has 3 people left who aren't in the test, whom this Mac can play too.
  const others = confirmPeople(people.people, using);
  // An AI answer test has room for ten questions, theirs included.
  const confirms = !panel && !two && !compared && !landing && !many && !scheduled && !chat && offersConfirm(here, macInfo) && (type !== "aiAnswer" || count + 3 <= MOST_ASKERS) && others.length > 0 && !(here && macUnheard(macInfo, others)), confirm = confirms && (d.confirm ?? confirmDefault(type, d.kind)), form = page?.fields?.form, visit = likelyVisit(page ? { subject: { type: page.type, fields: untimed(form) } } : {}), extra = !t ? 0 : written ? (reading ? confirmReading(reading, t.costs.prepare) : 0) : confirmCost(t.costs, visit);
  // What one side costs, and all of it: a landing page test costs at most as much as the ad's, when everyone clicks.
  // The one written call before some tests is counted once, however many tests share it. `likely` and `most` say what the visits cost, and what they would if everyone took every action.
  const ahead = { chat: chat !== null, fields: page?.fields }, emails = type === "sequence" && page?.files.length ? emailsOf(page).length : undefined, writing = t ? writingAhead(type, t, ahead) : 0, each = t && (!written || reading) ? counts.map((n) => testCost(t.costs, n, { type, emails, form, reading })) : [], sum = (of: "likely" | "most") => each.reduce((all, c) => all + c[of], 0), times = landing ? 2 : compared ? versions : sites, /* Several groups meet the same film, and it is written down once for all of them. */ shared = many ? (picked.length - 1) * (reading?.listening ?? 0) : 0, side = each.length ? sum("likely") - shared : null, cost = t && side !== null ? side * times + (confirm ? extra : 0) + writing : null;
  const priced = (units: number | null) => (units === null ? "…" : About(units));
  // Writing down what is seen and heard comes before anybody meets it, once for each test, and stands on a line of its own.
  const listens = !media ? null : reading?.listening === undefined ? (parts ? "…" : `Once the ${thing} is in`) : About(reading.listening * versions), listenNote = <>Once{many ? " for all audiences" : ""}, and part of the estimate.{aside > 0 && <span className="block">Up to {limitSaid(up(aside * versions))} are set aside until it is done. What it doesn’t take comes back.</span>}</>;
  // A long book takes more than most tests, so the usual limit makes room for it, as on the server.
  const room = written && side !== null ? roomFor(side * times, asideMost, many ? picked.length : versions) : 0;
  // The usual limit makes room for the second group.
  // An ad and its landing page share one limit, and so do versions, so the usual one is taken once for each.
  const plain = Math.min(500, (quick ? Math.min(usual, quickLimit(type, form)) : usual) * (landing ? 2 : versions)), /* A chat app spends only what listening takes, and nobody is asked for a limit then. */ limit = (chat ? null : d.limit) ?? Math.max(plain, room) + (confirm ? Math.ceil(extra) : 0), raised = d.limit === null && room > plain;
  // The most it can cost: every visit at its longest (a landing page's visit is a website's), and never past the limit, where the test pauses and asks.
  const longest = t && side !== null ? (landing ? sum("most") + counts.reduce((all, n) => all + testCost(t.costs, n).most, 0) : (sum("most") - shared) * times) + (confirm ? extra + testCost(t.costs, 3, { type, form, reading }).most - (written ? extra + t.costs.prepare + (reading?.listening ?? 0) : siteCost(t.costs, 3, visit)) : 0) + writing : 0;
  const cap = limit * (two ? sites : 1), mostLine = cost === null || !t ? null : mostBeside(cost, longest, cap), pauses = cost !== null && cost > cap ? "With this limit the test is likely to pause and ask before it is done." : null;
  /** What each test may spend, the way the server shares the limit out: writing an ad's results page, or a job post's other posts, comes off first. */
  const eachOf = (tests: number) => limitSaid(eachShown(type, t, limit, tests, ahead));
  /** The same for audiences, whose shares follow their size: one amount when they are alike, else the smallest and the largest. */
  const byAudience = () => { const all = t ? audienceShares(t.costs, limit, counts, { type, emails, reading, writing: writingAhead(type, t, ahead) }) : [eachShown(type, t, limit, picked.length, ahead)], [low, high] = [Math.min(...all), Math.max(...all)].map(limitSaid); return low === high ? `For all audiences together: ${low} each` : `For all audiences together, shared by size: ${low} to ${high} each`; };
  // A test whose limit is under what listening sets aside would wait before it began.
  const tight = media !== null && t !== undefined && asideMost > 0 && /* One of several groups listens for all of them, so one with the room is enough. */ Math.max(...(many ? audienceShares(t.costs, limit, counts, { type, reading }) : [eachShown(type, t, limit, versions, ahead)])) + 1e-9 < asideMost, least = up(asideMost) * (many ? picked.length : versions);
  const url = webAddress(placed.address), macSignIns = useMacSignIns(), local = !page && url !== null && isPrivate(url) && !here && !copying, /* Somebody has to listen first, and that always takes credits, whoever plays the test: they have to be free before it starts. */ short = media && credit && t && t.pays !== "climbos" ? shortOf(credit, aside, many ? 1 : versions) : 0, broke = media ? short > 0 : credit !== undefined && credit.balance <= 0 && !own && !chat;
  /** Both amounts, or somebody with none left would buy the few that listening needs and find the test at its end. Where Claude is paid for otherwise, listening is all there is to say. */
  const lacks = short > 0 ? `${cost === null || own || chat ? "Listening needs" : `The whole test is likely to take ${about(cost)}, and listening needs`} ${limitSaid(up(aside * (many ? 1 : versions)))} free now.` : "";
  const credits = useMoreCredit(broke && !me.staff);
  const host = url ? hostOf(url) : "", { data: kept } = useData("signIns.list", { team }), saved = here ? Boolean(macSignIns.hosts?.includes(host)) : Boolean(kept?.some((k) => k.host === host)), needs = !two && !page && d.signedIn && !saved && !chat && !copying, copyLacks = copying && d.mode === "task" && d.task.trim() ? copyCantDo(d.task, { page: d.goalPage.trim() || undefined, text: d.goalText.trim() || undefined }, (p) => copied.copy!.list.some((x) => onPage(x.url, p))) : null, copyStops = copyLacks !== null && !d.copy?.ends, typedWhy = subjectWhy(placed, type === "aiAnswer" ? Math.max(...counts) + (confirm ? 3 : 0) : Math.min(...counts)), subject = typedWhy ?? translatedWhy(d, picked), empty = panel || late ? undefined : (many ? picked : [people]).find((g) => !g.people.length), held = Boolean(over.count || over.limit || over.drop) || late || deaf || finding || tight || empty !== undefined || (page ? !home : !url) || local || needs || copyStops || copied.asking || asking || subject !== null || (written && !may?.on) || (chat !== null && unheard !== null) || (two && (!second || isPrivate(second) || second === url)) || (typed.length > 0 && extraWrong) || site.waits || (!page && d.mode === "task" && !d.task.trim()), [signing, setSigning] = useState(false);
  // Everything Start waits for, and the step where each is put right. One is said at a time.
  const reasons = ([
    deaf && { text: NOT_NOW, step: null },
    late && { text: "Loading the group you added.", step: null },
    subject && { text: subject, ...(typedWhy === null ? { step: 3, at: "options" } : /* Too few people for it, or something in its own form. */ subjectWhy(placed) === null ? { step: 2, at: "count" } : { step: 1 }) },
    written && subject === null && !may?.on && { text: may ? `Confirm that you may test this ${thing}.` : "Looking up your answer.", step: may ? 1 : null, at: "may" },
    empty && { text: unseen && whole.some((g) => g.id === empty.id && g.people.length) ? ALL_BLIND(empty.name) : `Nobody is in “${empty.name}” yet.`, step: 2 },
    (asking || finding) && { text: asking ? "Checking what this Mac can play." : mcpKnown ? "Checking which chat app is connected." : "Checking what this Mac can play.", step: null },
    chat && unheard && { text: unheard, step: 3, at: "when" },
    page && !home && { text: "Loading your projects.", step: null },
    !page && !url && { text: "Type the website’s address.", step: 1, at: "address" },
    local && { text: "That address isn’t open to the internet.", step: 1, at: "address" },
    two && !second && { text: "Type the second address.", step: 1, at: "other" },
    second && (isPrivate(second) || second === url) && { text: "Check the second address.", step: 1, at: "other" },
    needs && { text: "Sign in to the website first.", step: 3, at: "options" },
    copied.asking && { text: "Looking up the saved copy.", step: null },
    copyStops && { text: "This task needs more than the saved copy has.", step: 3, at: "when" },
    typed.length > 0 && extraWrong && { text: "Check the competitors’ addresses.", step: 1, at: "more" },
    !page && d.mode === "task" && !d.task.trim() && { text: "Type the task for visitors.", step: 2, at: "task" },
    site.waits && { text: site.lost ?? "Looking up the panel.", step: site.lost ? 2 : null },
    over.count && { text: `${over.count} ${words.many} can take part.`, step: 2, at: "count" },
    over.limit && { text: `The limit can be a${over.limit.slice(1)} credits.`, step: 3, at: "limit" },
    over.drop && { text: `The grade can drop by a${over.drop.slice(1)} points.`, step: 3, at: "drop" },
    tight && { text: `Set the limit to ${limitSaid(least)} or more.`, step: 3, at: "limit" },
    broke && !scheduled && { text: media ? lacks : "The team has no credit.", step: null },
  ] as (Reason | false | null)[]).filter((x): x is Reason => Boolean(x)), reason = reasons[0] ?? null, ready = (n: Step) => !reasons.some((x) => x.step === n);
  /** Next, and Enter in a field. Something left out on this step is shown first, when it is one field; it never starts a test. */
  const next = () => { const left = reasons.find((x) => x.step === step && x.at); if (left) open(step, left.at); else if (step < 3) open((step + 1) as Step); };
  // What was changed under More options, so a closed list never hides something that shapes the test.
  const changed = [translated && "a translation", confirms && confirm && "findings confirmed", !quick && !page && !copying && (d.pages ?? 5) !== 5 && `up to ${d.pages} pages`, !two && !page && !copying && d.signedIn && "signed in", d.kind === "full" && !scheduled && !many && !page && !copying && d.condition && conditions[d.condition].title.toLowerCase()].filter((x): x is string => Boolean(x));
  const inside = [!two && !page && !copying && "a translated page", confirms && "confirming findings", !quick && !page && !copying && "pages to check", !two && !page && !copying && "sign-in", d.kind === "full" && !scheduled && !many && !page && !copying && "trial conditions"].filter((x): x is string => Boolean(x)).join(", "), hasOptions = inside !== "" || compared;
  const optionsOpen = asked ?? Boolean(translated || (!copying && (d.signedIn || d.condition)));
  const watch = watchOf(placed), { data: watches } = useData("watches.list", watch ? { team } : null), watched = watch && (watches?.find((w) => w.id === watch.id)?.name ?? watch.host);
  const start = () => act(async () => {
    // Only now does the text leave this browser. What was sent stays known, so a second try sends nothing twice.
    const works: ReturnType<typeof subjectStart> | null = written ? await (media ? sendMedia : ideas ? sendIdeas : sendWorks)(team, draft.now, setSending).finally(() => setSending(null)) : null, started = draft.now;
    const fills = page && !chat ? fillsOf(d) : undefined, test = { team, url: d.address, mode: d.mode, task: d.task, devices: d.devices, ...(mixes && d.ready ? { ready: d.ready } : {}), ...(panel ? { panel: panel.id } : { set: people.id, count }), spendLimit: limit, signedIn: !two && !copying && d.signedIn, ...(copying ? { copy: { id: copied.copy!.id, ...(d.copy?.ends && copyLacks ? { ends: true } : {}) } } : {}), quick: quick || undefined, ownLanguage: d.ownLanguage || undefined, ...(translated ? { translated: { language: translated.language, from: translated.from.trim() || undefined } } : {}), ...(watch && !scheduled && !copying ? { watch: watch.id } : {}), confirm: confirm || undefined,
      goal: d.mode === "task" && (d.goalPage.trim() || d.goalText.trim()) ? { page: d.goalPage.trim() || undefined, text: d.goalText.trim() || undefined } : undefined, condition: d.kind === "full" && !scheduled && !many && !copying ? d.condition || undefined : undefined,
      ...(many ? { sets: picked.map((x) => x.id), counts: Object.fromEntries(picked.map((x) => [x.id, countOf(x)])) } : {}), ...(!quick && !page && !copying && (d.pages ?? 5) !== 5 ? { pages: d.pages } : {}),
      // Anything but a website is met as it is, so (but for a prototype, which can have a task) there is no task, sign-in or trial condition, and the website only names the brand.
      ...(page ? { mode: ideas ? ("blind" as const) : ("motivation" as const), task: "", ...(works ?? subjectStart({ ...d, landing, subject: page })), url: "", project: home!.project, ...(fills ? { fills } : {}), ...(d.again ? { again: d.again } : {}), signedIn: false, goal: undefined, condition: undefined } : {}) };
    const run = scheduled ? await call("schedules.create", { ...test, every: repeat, firstAt: repeat === "update" ? 0 : firstTime(repeat, d.day, d.hour), drop: d.drop }).then(() => null)
      : many ? await call("tests.startAudiences", { ...test, ...(chat ? { chat, signedIn: false } : {}), ...macSays(macInfo) }) : await call("tests.start", { ...test, place: here ? "mac" : undefined, ...macSays(macInfo), macConfirm: macPlaysConfirm(macInfo) || undefined, macPanels: macPlaysPanels(macInfo) || undefined, ...(chat ? { chat, signedIn: false } : {}), other: two ? { url: d.other, relation: d.kind as "competitor" | "versions", ...(typed.length ? { more: typed } : {}) } : undefined });
    // Where the ad or email came from, so a report can fetch its real numbers. The test has started, so a failure here is no reason to say it hasn't.
    const from = importedOf(page);
    if (from) for (const uuid of originsToKeep(run)) void call("origins.remember", { team, uuid, origin: from }).catch(() => undefined);
    if (media) { forgetSent(started); forgetMedia(started, me.id, team); } else if (ideas) { forgetSentIdeas(started); forgetIdeas(started, me.id, team); } else if (written) { forgetStored(started); forgetWorks(started, me.id, team); }
    draft.now = afterStart(draft.now, type);
    refresh("runs.list", "schedules.list", "projects.list", "projects.names", "panels.ofHost");
    if (run && "runs" in run) { if (chat) await playHere(team, run.runs[0]!).catch(() => undefined); noteStart(run, `/app/studies/${run.study}`); go(`/app/studies/${run.study}`); return; }
    const next = !run ? "/app/schedules" : run.pair ? `/app/compare/${run.pair}` : `/app/tests/${run.uuid}`;
    // Something to know about the start, such as an earlier results page that couldn't be reused, is said on the next page.
    noteStart(run, next);
    if (run && here) await playHere(team, run.uuid).catch((e: unknown) => { noteStart(run, `/app/tests/${run.uuid}`); go(`/app/tests/${run.uuid}`); throw e; });
    go(next);
  });
  const files = scene && page!.files.length > 0, opens = scene && (opensPage(type) || Boolean(page!.link && page!.fields?.from === "link"));
  const doing = written ? (sending === null ? "Starting the test" : sending ? `Sending ${media ? "the last of it" : ideas ? "it" : "the text"}, ${Math.round(sending * 100)}%` : `Getting the ${thing} ready`) : more ? moreDoing(type, chat !== null) : type === "jobPost" ? (chat ? "Starting the test" : page!.fields?.boardOf?.trim() ? "Getting the earlier test’s other posts. This can take half a minute." : "Writing the other posts. This can take half a minute.") : docs ? (page!.files.length || page!.link ? "Checking the file. This can take half a minute." : "Starting the test") : scene ? (files && opens ? "Checking the files and the page it opens. This can take half a minute." : files ? "Checking the files. This can take half a minute." : opens ? "Opening the link" : "Starting the test") : undefined;
  // A search ad can take half a minute to start, and so can reading a video or a document, or opening a landing page.
  const slow = Boolean(serp || scene || docs || more);
  const label = busy ? (scheduled ? "Saving…" : "Starting…") : scheduled ? "Schedule tests" : two ? (sites > 2 ? `Start ${sites} tests` : "Start both tests") : landing ? "Start both tests" : compared ? `Start ${versions} tests` : quick ? "Start quick check" : many ? `Start ${picked.length} tests` : "Start test";
  // Who fits this test, asked for once the website is known, so it is ready when the person gets to who goes.
  const [typedIt, setTypedIt] = useState(false), testing: Tested | null = page ? (home ? { host: home.project, type, words: (media ? wordsOfMedia(page) : ideas ? wordsOfIdeas(page) : written ? wordsAbout(page) : [page.title, ...Object.values(page.fields ?? {}), page.text]).filter((x) => x.trim()).join("\n").slice(0, 6000) } : null) : url && !local ? { host, type: "website", url } : null;
  // A quick check, a panel and a translation bring their own people. With a chat app chosen, it says who fits too.
  const suggests = !quick && !panel && !translated && !d.campaign && !d.battling && Boolean(t) && !broke, { got: suggestion, ask: askAgain, done: suggested } = useSuggestion(team, testing, suggests && (step > 1 || (typedIt && !page)), chat);
  const mixes = (!page || type === "page") && (page ? true : d.mode === "motivation");
  /** A suggested group takes the place of the usual one. Where several can be tested, the next one is added beside it. */
  const takeGroup = (id: string, written = false) => {
    const now = picked.map((x) => x.id), ours = suggestion?.data && !("unread" in suggestion.data) ? [...suggestion.data.picks.map((x) => x.id), suggestion.data.fresh.made] : [];
    const kept = now.filter((x) => ours.includes(x)), next = now.includes(id) && !written ? now.filter((x) => x !== id) : single ? [id] : [...kept.filter((x) => x !== id), id].slice(-MOST_AUDIENCES);
    if (next.length) set({ set: next[0]!, sets: next.length > 1 ? next : [] });
  };
  if (d.campaign) return <CampaignForm d={d} set={set} />;
  if (d.battling && d.battle && battleReady()) return <BattleForm d={d} set={set} />;
  // The words beside Start, on the hill and in the list of what was chosen.
  const all = two ? (sites > 2 ? ` for all ${sites}` : " for both") : landing ? " for both" : compared ? ` for ${everyVersion}` : many ? " for all audiences" : "", price = chat ? (listens ?? "$0") : written && !parts ? "No estimate yet" : `${priced(cost)}${all}${scheduled ? " each time" : ""}`;
  const who = many ? `${picked.length} audiences, ${allSame ? `${counts[0]} ${words.many} each` : `${counts.reduce((a, b) => a + b, 0)} ${words.many}`}` : `${count} from ${panel ? panel.name : people.name}`, given = page && (media ? mediaSaid(page) : ideas ? ideasSaid(page) : written ? workSaid(page) : (visitSite(page) && home?.site) || page.title.trim() || [page.text.trim() && (scene ? "Text" : "Pasted text"), page.files.length && plural(page.files.length, "file")].filter(Boolean).join(", "));
  const others2 = [second, ...extras].map((x) => (x ? hostOf(x) : "…")).join(", "), now = repeat === "once" ? (chat ? `Now, with ${chat}` : here ? "Now, on this Mac" : "Now") : REPEATS[repeat as Exclude<Repeat, "once">], hasWhen = !two && (!page || canChat || (mac && (!many || compared)));
  const told = {
    1: { answer: page ? given || `${typeLook(page.type).title}, nothing added yet` : url ? (two ? `${host} and ${second ? others2 : "…"}` : host) : "No address yet", done: ready(1) },
    2: { answer: who, done: ready(2) },
    3: { answer: scheduled ? `${now}, ${priced(cost).toLowerCase()}` : price, done: reasons.length === 0 },
  };
  const lines: Line[] = [
    { name: "Test", value: page ? `${typeLook(page.type).title}${quick ? ", quick check" : ""}` : KINDS.find((k) => k.id === d.kind)!.title, step: 1, at: "type" },
    ...(page ? [{ name: "Content", value: given || "Nothing added yet", missing: !given, step: 1 as const }] : []),
    ...(compared ? [{ name: "Versions", value: `${versions}, compared`, step: 1 as const }] : []),
    page ? { name: "Saved in", value: home?.name ?? "…", step: 1, at: "project" } : { name: "Website", value: url ? `${host}${copying ? ", saved copy" : ""}` : "Not chosen yet", missing: !url, step: 1, at: "address" },
    ...(two ? [{ name: d.kind === "competitor" ? (typed.length ? "Competitors" : "Competitor") : "Version B", value: second ? others2 : "Not chosen yet", missing: !second, step: 1 as const, at: "other" }] : []),
    ...(landing ? [{ name: "Then", value: "The landing page, for people who click", step: 1 as const }] : []),
    { name: many ? "Audiences" : words.Many, value: who, step: 2 },
    ...(!page ? [{ name: "Told", value: `${title("mode", d.mode)}${mixes && d.ready && d.ready !== "mix" ? `, ${MIXES[d.ready].title.toLowerCase()}` : ""}${d.mode === "task" ? `: ${d.task.trim() || "no task yet"}` : ""}`, missing: d.mode === "task" && !d.task.trim(), step: 2 as const, at: d.mode === "task" ? "task" : "told" }] : []),
    ...(written ? [] : [{ name: "Devices", value: title("devices", plays.devices), ...(plays.why ? {} : { step: 2 as const, at: "devices" }) }]),
    ...(d.ownLanguage || language ? [{ name: "Language", value: "They think in their own language", ...(language ? {} : { step: 2 as const, at: "language" }) }] : []),
    { name: "When", value: now, ...(hasWhen ? { step: 3 as const, at: "when" } : {}) },
  ];
  const fitting = usualReaders(type);
  const names: Record<Step, string> = page ? { ...STEPS, 2: serp ? "Who searches" : (looks?.who ?? "Who reads it") } : STEPS;
  const says = serp ? "Simulated searchers meet your ad on a results page and tell you what they think." : looks ? `Simulated ${words.many} ${looks.does} and tell you what they think.` : page ? `Simulated ${words.many} ${inbox ? "find" : "read"} your ${typeLook(page.type).title.toLowerCase()}${inbox ? " in their inbox" : ""} and tell you what they think.` : "Simulated visitors explore your website and tell you what they think.";
  return (
    <>
      {world && <WorldSheet onClose={() => setWorld(false)} onDone={(id) => { setWorld(false); setComing(id); set(!single && d.sets.length > 1 ? { sets: [...d.sets.filter((x) => x !== id), id].slice(-MOST_AUDIENCES) } : { set: id, sets: [] }); }} />}
      <div ref={box} className="relative min-h-0 flex-1 scroll-pb-20 overflow-y-auto">
        <StepsRow step={step} told={told} names={names} text={page ? "Add it here. The rest is filled in for you." : two ? "Two addresses are enough. The rest is filled in for you." : "An address is enough. The rest is filled in for you."} onStep={(n) => open(n)} />
        <form ref={body} id={FORM} className="mx-auto flex w-full max-w-[calc(760px+2*var(--spacing-gutter))] flex-col gap-7 px-gutter pb-12 pt-7" onSubmit={(e) => { e.preventDefault(); /* A dialog's own form isn't this one. */ if (e.target === e.currentTarget) next(); }}>
          {broke && <Notice tone="amber" text={media ? `${lacks} The team has ${creditsOf(Math.max(0, credit!.balance - credit!.held))} free. ${me.staff ? "Give the team some in Admin." : `${credits.ask}.`}` : me.staff ? "This team has no credits. Give it some in Admin, or choose that climbOS pays." : `This team has no credits left. ${credits.ask}.`}>{me.staff && <Link href="/app/admin" className="font-medium underline underline-offset-2">Open Admin</Link>}{!me.staff && credits.buys && <ButtonLink size="small" href="/app/settings/credits">Buy credits</ButtonLink>}</Notice>}
          {watch && <div className="flex items-center justify-between gap-3 rounded-card border border-line-2 bg-surface px-4 py-2"><p>For your watch on {watched}.</p><IconButton name="xmark" kind="ghost" title="Leave it out of the watch" className="!h-7 !w-7" onClick={() => set({ watch: undefined })} /></div>}
          {/* The first step stays drawn while another is open: a file or a link being read there goes on. */}
          <div hidden={step !== 1} className="flex flex-col gap-7">
            <StepHead step={1} text={says} />
          <section data-at="type" className="flex flex-col gap-2"><h2 className="text-section-title">What do you want to test?</h2><TypeChooser value={page?.type ?? "website"} onChange={(type) => set(pickType(draft.now, type))} websites={<ToBattle set={set} />}>
            <CampaignEntry on={false} why={chat && d.by ? ELSEWHERE.chat : onMac && d.place === "mac" ? ELSEWHERE.mac : null} onChoose={() => set(asCampaign(draft.now))} /></TypeChooser></section>
            {!page && <section data-at="address" className="flex flex-col gap-2">
            <h2 className="text-section-title">{d.kind === "competitor" ? "Your website" : d.kind === "versions" ? "Version A" : "Which website?"}</h2>
            <div className="relative"><Icon name="globe" size={16} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-fg-3" /><Field label="Website" inputMode="url" enterKeyHint="next" placeholder="example.com" height="h-13" className="!pl-11 text-[17px]" value={d.address} onChange={(address) => set({ address })} onBlur={() => setTypedIt(true)} autoCapitalize="none" spellCheck={false} /></div>
            {local ? <p className="text-meta text-amber">That address is only reachable from your own computer or network. {mac && !two && !scheduled ? "To test it, choose This Mac under When and where in step 3." : "climbOS can only test websites that are open to the internet."}</p> : <p className="text-meta text-fg-2">Test websites that are yours or that you have permission to test.</p>}
          </section>}
          {page && d.again && <Notice tone="sage" text="This is what you tested before. Put the new version in its place. With the same people, the report compares the two."><Button size="small" kind="ghost" onClick={() => set({ again: undefined })}>It’s something else</Button></Notice>}
          {page && serp ? <AdForm d={d} set={set} here={here && (d.place === "mac" || Boolean(d.by))} chat={chat !== null} landing={landing} /> : looks ? <looks.Form key={type} d={d} set={set} {...(type === "jobPost" ? { chat: chat !== null } : {})} team={team} add={(files, into) => addFiles(team, files, into)} remove={removeFile} retry={(key) => retryFile(team, key)} /> : page ? <SubjectForm d={d} set={set} add={(files) => addFiles(team, files)} remove={removeFile} retry={(key) => retryFile(team, key)} /> : <>
          <section className="flex flex-col gap-2"><h2 className="text-section-title">Kind of test</h2><Tiles<Kind> label="Kind of test" value={d.kind} onChange={(kind) => set({ kind, limit: null })} options={panel ? KINDS.filter((k) => k.id !== "quick") : KINDS} /></section>
          {two && <section data-at="other" className="flex flex-col gap-2">
            <h2 className="text-section-title">{d.kind === "competitor" ? "Competitor" : "Version B"}</h2>
            <Field label={d.kind === "competitor" ? "Competitor" : "Version B"} inputMode="url" placeholder={d.kind === "competitor" ? "competitor.com" : "new.example.com"} height="h-11" className="text-[15px]" value={d.other} onChange={(other) => set({ other })} autoCapitalize="none" spellCheck={false} />
            {d.kind === "competitor" && <div data-at="more"><MoreCompetitors value={d.more ?? []} onChange={(more) => set({ more })} /></div>}
            <p className={second && (isPrivate(second) || second === url) ? "text-meta text-amber" : "text-meta text-fg-2"}>{second && isPrivate(second) ? "That address is only reachable from your own computer or network." : second && second === url ? "Type two different addresses." : d.kind === "competitor" ? "Visitors look around like anyone else. They never submit a form or buy." : "Both versions need a public address, such as a preview link from your host."}</p>
          </section>}
          </>}
          {page && <BlanksCard d={d} set={set} people={using} old={here && macInfo !== undefined && !macFillsFiles(macInfo)} />}
          {type === "aiAnswer" && <p className="text-meta text-fg-2">{ANSWER_LINE}</p>}
          {/* A key of its own: two siblings with one key are drawn twice as soon as another beside them comes or goes. */}
          {page && <Templates key={`templates-${type}`} d={d} set={set} />}
          {page && !visitSite(page) && <div data-at="project"><SavedIn home={home} projects={projectsFor(projects ?? [], known)} onChoose={(project) => set({ project })} /></div>}
          </div>
          {step === 2 && <>
          <StepHead step={2} name={names[2]} text={page ? `The ${words.many} who take part.` : "The people who visit, and what they are told."} />
          {suggests && testing && <SuggestedAudiences key={testing.host + type} team={team} of={testing} got={suggestion} ask={askAgain} chat={chat} done={suggested} sets={sets} chosen={picked.map((x) => x.id)} onChoose={takeGroup} onMade={(id) => { setComing(id); takeGroup(id, true); }} cost={t ? (n) => t.costs.traffic.base + n * t.costs.traffic.each : null} many={words.many} />}
          <Card title={words.Many} note={quick ? "Three people who know technology poorly, fairly well and well. They find the obvious problems and miss others." : undefined}>
            {(site.panel || site.gone || site.lost) && <WhoTests panel={site.panel} gone={site.gone} lost={site.lost} on={panel !== null} why={panelWhy} host={host} type={type} onChange={(on) => set(on ? { panel: site.panel!.id, ...(quick ? { kind: "full" as const, limit: null } : {}) } : { panel: undefined })} />}
            {!panel && <><Row title={serp ? "Who searches" : looks ? looks.who : page ? "Who reads" : "Who visits"} note={!many && people.id === fitting.set && !quick ? fitting.why : landing ? "An ad and its landing page use one group." : compared ? "Every version meets the same group." : single ? "Quick checks and comparisons use one group." : "Tick several groups to test each as its own audience."}>
              {single ? <Select label="Who visits" value={people.id} options={sets.map((s) => s.id)} title={(id) => sets.find((s) => s.id === id)?.name ?? ""} onChange={(id) => set({ set: id, sets: [] })} />
                : <Picks label="Who visits" value={picked.map((x) => x.id)} options={sets.map((s) => s.id)} most={MOST_AUDIENCES} title={(id) => sets.find((s) => s.id === id)?.name ?? ""} note={(id) => plural(sets.find((s) => s.id === id)?.people.length ?? 0, "person", "people")} onChange={(ids) => set({ set: ids[0]!, sets: ids })} />}
              <Button icon="globe" onClick={() => setWorld(true)}>From a country</Button>
            </Row>
            {type === "pressRelease" && !picked.some((g) => g.id === PRESS) && sets.some((g) => g.id === PRESS) && <Row title={<span className="text-fg-2">Journalists read press releases differently from other people.</span>}><Button size="small" onClick={() => set({ set: PRESS, sets: [] })}>Use {sets.find((g) => g.id === PRESS)!.name}</Button></Row>}
            {many ? <Pad className="flex flex-col gap-2">
              <ul className="flex flex-col gap-1.5" aria-label="Audiences">{picked.map((g, n) => <li key={g.id} className="flex items-center gap-2.5"><span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: colorOf(n) }} /><span className="min-w-0 flex-1 truncate">{g.name}</span><span className="tabular-nums text-fg-2">{plural(countOf(g), words.one)}</span></li>)}</ul>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1"><p className="text-fg-2">{picked.length} audiences · {allSame ? `${counts[0]} ${words.many} each` : `${counts.reduce((a, b) => a + b, 0)} ${words.many} in all`} · {cost === null ? "…" : `${about(cost).toLowerCase()} in all`}</p><Button size="small" onClick={() => setAdjusting(true)}>Adjust</Button></div>
              <p className="text-meta text-fg-2">Each audience gets its own report, and a combined report puts them side by side.</p>
            </Pad> : !quick && <Pad><Glance set={people} /></Pad>}
</>}
            {!quick && !panel && most > 0 && <div data-at="count"><Row title={many ? `${words.Many} per audience` : `Number of ${words.many}`} note={peopleNote(d) ?? (many ? "The same for each, unless you adjust one" : `Up to ${most} in this group`)}>{(custom || !COUNTS.includes(count)) && <NumberField label="Number of visitors" min={1} max={most} value={count} onChange={(n) => set({ count: n })} onWrong={(count) => setOver((o) => ({ ...o, count }))} />}<Select label="Number of visitors" value={custom || !COUNTS.includes(count) ? CUSTOM : count} options={[...COUNTS.filter((n) => n <= most), CUSTOM]} title={(n) => (n === CUSTOM ? "Custom" : String(n))} onChange={(n) => { setCustom(n === CUSTOM); if (n !== CUSTOM) set({ count: n }); }} /></Row></div>}
            {mixes && <div data-at="ready"><Row title="How ready they are to buy" note={MIXES[d.ready ?? "mix"].note}><Select<Ready> label="How ready they are to buy" value={d.ready ?? "mix"} options={READY} title={(id) => MIXES[id].title} onChange={(ready) => set({ ready })} /></Row></div>}
          </Card>
          {!page && <>
          <section data-at="told" className="flex flex-col gap-2"><h2 className="text-section-title">What visitors are told</h2>
            <Tiles<Mode> columns={3} label="What visitors are told" value={d.mode} onChange={(mode) => set({ mode })} options={MODES.map((id) => ({ id, title: title("mode", id), note: title("modeHelp", id), icon: MODE_ICONS[id] }))} />
          </section>
          {d.mode === "task" && <div data-at="task"><Card title="Task">
            <Pad className="flex flex-col gap-3">
              {d.mode === "task" && <TextArea label="Task" rows={3} maxLength={1000} placeholder="Find out what delivery to Spain costs" value={d.task} onChange={(task) => set({ task })} />}
              <ReadyTasks d={d} set={set} />
              {d.mode === "task" && <div className="flex flex-col gap-2">
                <p><span className="font-medium">What counts as success</span> <span className="text-fg-2">Optional. climbOS then sees for itself who got there, and doesn’t rely on what visitors say. Nobody gets past the last button, so for a thank-you page, pressing that button counts.</span></p>
                <div className="grid gap-2 @min-[640px]/page:grid-cols-2"><Field label="Page they reach" placeholder="Page they reach, such as /delivery" maxLength={500} value={d.goalPage} onChange={(goalPage) => set({ goalPage })} autoCapitalize="none" spellCheck={false} /><Field label="Words on the screen" placeholder="Words on the screen, such as €12" maxLength={200} value={d.goalText} onChange={(goalText) => set({ goalText })} /></div>
              </div>}
            </Pad>
          </Card></div>}
          </>}
          <Card title={written ? "Language" : "Devices and language"}>
            {/* Reading is the same on any device. */}
            {!written && <div data-at="devices"><Row title="Devices" note={plays.why}>{plays.why ? <span className="text-fg-2">{title("devices", plays.devices)}</span> : <Select label="Devices" value={d.devices} options={ids<Devices>("devices")} title={(id) => title("devices", id)} onChange={(devices) => set({ devices })} />}</Row></div>}
            <div data-at="language"><Row title="Think in their own language" note={page ? `${words.Many} who grew up with another language think in it. Reports stay in English.` : "Visitors who grew up with another language think in it, and get your site in it if it has one. Reports stay in English."}><Switch label="Think in their own language" on={d.ownLanguage || Boolean(language)} disabled={Boolean(language)} onChange={(ownLanguage) => set({ ownLanguage })} /></Row></div>
          </Card>
          {!panel && <section className="flex flex-col gap-2">
            <Disclosure title={`More about the ${words.many}`} note="Their ages, countries, devices and skill" open={spread} onToggle={() => setSpread((opened.people = !spread))} />
            {spread && <div className="rounded-card border border-line-2 bg-surface px-4"><SpreadCard people={using} devices={plays.devices} fixed={Boolean(plays.why)} audiences={many ? picked.length : undefined} words={words} /></div>}
          </section>}
          </>}
          {step === 3 && <>
          <StepHead step={3} text={scheduled ? "Read it through, then schedule it." : "Read it through, then start."} />
          <section className="flex flex-col gap-2"><Chosen lines={lines} onChange={open} />{type === "aiAnswer" && <p className="text-meta text-fg-2">{ANSWER_LINE}</p>}</section>
          {page && canBeQuick(type) && !panel && <HowThorough d={d} set={set} />}
          {hasWhen && <div data-at="when"><Card title="When and where" note={here ? `${written || copying ? "" : "This Mac can also reach websites that run on it or on your network. "}${macInfo?.carriesOn ? `If climbOS is closed, the test waits up to 7 days for this Mac and goes on ${chat ? `once ${chat} calls` : "by itself"}.` : "Keep it awake until the test is done."}` : repeat === "update" ? "climbOS looks at the page once a day. On the Schedules page you get an address your host can call after each update." : undefined}>
            {mayCopy && !scheduled && <CopyRows d={d} set={set} url={url} host={host} copy={copied.copy} needsMore={copyLacks} />}
            {!two && !page && !copying && <Row title="Repeat"><Select label="Repeat" value={repeat} options={["once", "week", "month", "update"] as Repeat[]} title={(r) => (r === "once" ? "Only once" : REPEATS[r])} onChange={(r) => set({ repeat: r, day: 1 })} /></Row>}
            {canChat && <Row title="AI" note={chat ? `${chat} plays every ${words.one} on your own plan. ${media ? "Only listening takes credits." : "No credit is used."}${written ? ` It keeps its own copy of the chat, with ${thing === "text" ? "the text" : "what it is shown"}.` : ""}${unheard ? ` ${unheard}` : ""}` : undefined}><RunOn label="AI" value={chat} also={usualChat} onChange={(by) => set({ by })} /></Row>}
            {tooLong && mayChat && mcp?.canStart && <Row title={<span className="text-fg-2">A chat app reads up to {MOST_BY_CHAT.toLocaleString("en-US")} words, and this text has {letters.toLocaleString("en-US")}. climbOS’s own Claude reads it, for {priced(cost).toLowerCase()}.</span>} />}
            {chat && <div className="px-4 pb-3"><p className="pb-2 text-meta text-fg-2">After you press Start, paste this into {chat}:</p><ChatPrompt app={chat} />{!mcp?.seen && <p className="pt-2 text-meta text-amber">No chat app has called climbOS yet. <Link href="/app/settings/connections" className={textLink}>Connect {chat} and test the connection</Link> first.</p>}</div>}
            {macMay && !macPages && !compared && !asking && !many && <Row title={<span className="text-fg-2">Update climbOS to play {language ? "translated" : docs || isMore(type) || isEverydayType(type) ? typeLook(type).title.toLowerCase() : inbox ? "email" : serp ? "search ad" : looks ? typeLook(type).title.toLowerCase() : "Page"} tests on this Mac or with a chat app.</span>} />}
            {mac && compared && !steps && <Row title="Runs on" note="A comparison of versions runs on climbOS servers."><Select label="Runs on" value="cloud" disabled options={["cloud"] as const} title={() => "climbOS servers"} onChange={() => {}} /></Row>}
            {mac && macPages && alone && !many && !chat && <Row title="Runs on" note={unheard ?? (compared ? "The versions play one after another." : undefined)}><Select label="Runs on" value={unheard ? "cloud" : (d.place ?? "mac")} disabled={unheard !== null} options={["cloud", "mac"] as const} title={(p) => (p === "mac" ? "This Mac" : "climbOS servers")} onChange={(place) => set({ place })} /></Row>}
            {(repeat === "week" || repeat === "month") && <Row title="On" note={`First test ${new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "short" }).format(firstTime(repeat, d.day, d.hour))}`}>
              <Select label="Day" value={d.day} options={repeat === "week" ? [1, 2, 3, 4, 5, 6, 0] : Array.from({ length: 31 }, (_, n) => n + 1)} title={(n) => (repeat === "week" ? DAYS[n]! : `Day ${n}`)} onChange={(day) => set({ day })} /><Select label="Hour" value={d.hour} options={Array.from({ length: 24 }, (_, n) => n)} title={hourName} onChange={(hour) => set({ hour })} />
            </Row>}
            {scheduled && <div data-at="drop"><Row title="Email me when the grade drops by"><NumberField label="Points the grade drops" min={1} max={50} value={d.drop} onChange={(drop) => set({ drop })} onWrong={(drop) => setOver((o) => ({ ...o, drop }))} /><span className="text-fg-2">points</span></Row></div>}
          </Card></div>}
          {chat ? <Card title="Cost">{listens !== null && <Row title={listeningTo(times, type === "video")} note={listenNote}><span className="tabular-nums text-fg-2">{listens}</span></Row>}<Row title={media ? `The ${words.many}` : "Estimate"}><span className="text-fg-2">No credits, on your {chat} plan</span></Row></Card> : <Card title="Cost" note={t && <>{t.pays === "key" ? (media ? `Your team’s own key pays for the ${words.many}. Listening takes credits.` : "Your team’s own key pays, so no credits are taken.") : t.pays === "climbos" ? "climbOS pays for this test, so no credits are taken." : "A test takes the credits it used, not the estimate."}{t.use && <> Visitors play on {model(t.use.visitors).title}; change that in <Link href="/app/settings/testing" className={textLink}>Settings</Link>.</>}</>}>
            {landing && <><Row title="The ad"><span className="tabular-nums text-fg-2">{priced(side)}</span></Row><Row title="The landing page" note="Less when fewer people click"><span className="tabular-nums text-fg-2">{side === null ? "…" : `Up to ${mostSaid(side)}`}</span></Row></>}
            {listens !== null && <Row title={listeningTo(times, type === "video")} note={listenNote}><span className="tabular-nums text-fg-2">{listens}</span></Row>}
            <Row title={scheduled ? (many ? "Estimate for each run of all audiences" : "Estimate for each test") : two || landing ? "Estimate for both" : compared ? `Estimate for ${everyVersion}` : many ? "Estimate for all audiences" : "Estimate"} note={mostLine ?? undefined}><span className="tabular-nums text-fg-2">{written && !parts ? `Once the ${thing} is in` : priced(cost)}</span></Row>
            {pauses && <div className="px-4 py-2.5 text-meta text-amber">{pauses}</div>}
            {tight && <div className="px-4 py-2.5 text-meta text-amber">Listening to this sets aside up to {limitSaid(up(asideMost))}{versions > 1 ? " for each version" : ""}, so set the limit to {limitSaid(least)} or more.</div>}
            <div data-at="limit"><Row title="Pause and ask at" note={two ? "For each website" : landing ? `For the ad and its landing page together: ${eachOf(2)} each` : compared ? `For all versions together: ${eachOf(versions)} each` : many ? byAudience() : raised ? `Higher than your usual ${limitSaid(plain)}, because this ${thing} is long` : undefined}><NumberField label="Credits to pause and ask at" min={100} max={50_000} value={Math.round(limit * 100)} onChange={(n) => set({ limit: Math.round(n) / 100 })} live onWrong={(limit) => setOver((o) => ({ ...o, limit }))} /><span className="text-fg-2">credits</span></Row></div>
          </Card>}
          {hasOptions && <Disclosure title="More options" note={changed.length ? `Changed: ${changed.join(", ")}` : inside ? `${inside.charAt(0).toUpperCase()}${inside.slice(1)}` : "Confirming findings"} open={optionsOpen} onToggle={() => setAsked((opened.options = !optionsOpen))} />}
          {hasOptions && optionsOpen && <div data-at="options" className="flex flex-col gap-7">
          {!two && !page && !copying && <TranslatedSection d={d} set={set} groups={single ? whole.slice(0, 1) : whole} team={team} writes={t?.costs.people} />}
          {(confirms || compared || (!quick && !page && !copying)) && <Card title="Findings and checks">
            {confirms && <Row title="Confirm findings" note={confirmNote(t ? extra : null)}><Switch label="Confirm findings" on={confirm} onChange={(on) => set({ confirm: on })} /></Row>}
            {compared && <Row title="Confirm findings" note="Not with a comparison of versions."><Switch label="Confirm findings" on={false} disabled onChange={() => {}} /></Row>}
            {!quick && !page && !copying && <Row title="Pages to check" note={(d.pages ?? 5) > 5 ? "Speed, accessibility and links on more of the site. Respects robots.txt." : "Speed, accessibility and links on the home page and its menu."}><Select label="Pages to check" value={d.pages ?? 5} options={PAGE_COUNTS} title={(n) => (n === 5 ? "5 (usual)" : `Up to ${n}`)} onChange={(pages) => set({ pages })} /></Row>}
          </Card>}
          {!two && !page && !copying && <Card title="Signing in" note={d.signedIn && "Use a test account if you can. Visitors act inside this account, and what it shows goes to Anthropic in screenshots. climbOS stops buttons and requests that would change the account, but a website can work in ways it doesn’t recognize."}>
            {!chat && <Row title="Visit while signed in"><Switch label="Visit while signed in" on={d.signedIn} onChange={(signedIn) => set({ signedIn })} /></Row>}
            {d.signedIn && !chat && (url && !local ? <Row title={host}><span className="text-fg-2">{saved ? "Sign-in saved" : "Not signed in"}</span><Button disabled={busy} onClick={() => (here ? void act(async () => { if (await askMac("signIn", { url: url!, host })) macSignIns.again(); }) : setSigning(true))}>{saved ? "Sign in again…" : "Sign in…"}</Button></Row> : <Row title={<span className="text-fg-2">Enter the website first.</span>} />)}
          </Card>}
          {d.kind === "full" && !scheduled && !many && !page && !copying && <Card title="Trial conditions" note="Experimental. They show problems an ordinary visit hides. Such a test gets no grade and isn’t compared with others.">
            <Row title="Make it harder" note={d.condition ? conditions[d.condition].plans : "Visitors browse as usual."}><Select label="Trial conditions" value={d.condition} options={CONDITIONS} title={(id) => (id ? conditions[id].title : "None")} onChange={(condition) => set({ condition })} /></Row>
          </Card>}
          </div>}
          </>}
        </form>
      </div>
      <StepBar form={FORM} next={step < 3} price={price} warn={!chat && pauses !== null} limit={chat ? `On your ${chat} plan` : pauses ? `Likely to pause and ask at ${limitSaid(limit)}` : `Pauses and asks at ${limitSaid(limit)}${two ? " for each website" : ""}`} reason={busy || error ? null : reason} onReason={() => reason?.step && open(reason.step, reason.at)} onBack={step > 1 ? () => open((step - 1) as Step) : undefined}
        state={(busy || error) && <StartState busy={busy} error={error} chat={chat !== null} doing={slow ? doing : scheduled ? "Saving the schedule" : "Starting the test"} className="mb-3" />}
        start={<Button className="hill-go order-4 !h-11 min-w-0 !px-5 !text-[15px] @max-[768px]/page:flex-1 @min-[768px]/page:order-none" icon={scheduled ? "calendar-clock" : "play"} aria-describedby={`${FORM}-why`} disabled={busy || held || (broke && !scheduled)} onClick={() => void start()}>{label}</Button>} />
      {signing && url && <SignInWindow address={url} host={host} onClose={() => setSigning(false)} />}
      {adjusting && <Sheet open title="Visitors per audience" onClose={() => setAdjusting(false)} footer={<><Button onClick={() => set({ counts: {} })}>Use {count} for all</Button><Button kind="primary" onClick={() => setAdjusting(false)}>Done</Button></>}>
        <div className="flex flex-col gap-3">
          <p className="text-fg-2">A bigger audience gives steadier numbers, and costs more.</p>
          {picked.map((g, n) => <div key={g.id} className="flex items-center gap-3"><span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: colorOf(n) }} /><span className="min-w-0 flex-1"><span className="block truncate">{g.name}</span><span className="block text-meta text-fg-2">Up to {g.people.length}</span></span><NumberField label={`Visitors from ${g.name}`} min={1} max={g.people.length} value={countOf(g)} onChange={(v) => set({ counts: { ...d.counts, [g.id]: v } })} /></div>)}
        </div>
      </Sheet>}
    </>
  );
}
