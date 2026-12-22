"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useState, useTransition, type ComponentProps } from "react";
import { conditions, confirmPeople, estimate, estimateConfirm, MOST_ASKERS, hostOf, isDocument, isMore, testPeople, ids, isPrivate, model, title, webAddress, type Condition, type Devices, type Mode, likelyVisit } from "@climbos/engine";
import { quickLimit } from "@/lib/doc-words";
import { call, refresh, useAct, useData } from "@/lib/call";
import { firstTime, hourName } from "@/lib/first-time";
import { about, DOLLAR, money, plural } from "@/lib/format";
import { askMac, playHere, useMac, useMacInfo, useMacSignIns } from "@/lib/mac";
import { Button, ButtonLink, Card, cx, Field, Icon, IconButton, NumberField, Pad, PageHeader, Picks, Row, Scroll, Select, Sheet, Switch, TextArea, Tiles, textLink, Notice, Empty, type IconName } from "@/ui/kit";
import { MOST_AUDIENCES } from "@climbos/cloud/audiences";
import { colorOf } from "@/lib/study";
import { blank, confirmDefault, draft, type Draft, type Kind, type Repeat, useApp, spends, VIEWER_NOTE } from "./app";
import { useMoreCredit } from "./more-credit";
import { REPEATS } from "./schedules";
import { useSets } from "./sets";
import { Glance } from "./visitors";
import { SpreadCard } from "./spread-card";
import { SignInWindow } from "./window";
import { confirmNote } from "./seen-tag";
import { MoreCompetitors } from "./compare-extra";
import { ChatPrompt, RunOn, useChatApp, useLocalMcp } from "./chat-app";
import { DeckForm, JobForm, PaperForm } from "./new-test-docs";
import { audienceShares, eachShown, writingAhead } from "@/lib/ad-limits";
import { afterStart, fromLink, fromWatch, macPlaysMore, macPlaysConfirm, macPlaysPanels, macSays, macUnheard, opened, offersConfirm, offersMac, waitsForMac, pageOf, pickType, subjectStart, TypeChooser } from "./new-test-types";
import { importedOf, originsToKeep } from "@/lib/import";
import { edited } from "@/lib/templates";
import { noteStart } from "./start-note";
import { asCampaign, CampaignEntry, CampaignForm, ELSEWHERE } from "./new-test-campaign";
import { isInbox, SubjectForm, subjectWhy } from "./new-test-email";
import { AdForm, isSerp, StartState, testsLanding } from "./new-test-ad";
import { SocialForm } from "./new-test-social";
import { BannerForm, ProfileForm, PrototypeForm } from "./new-test-more";
import { ANSWER_LINE, MORE_FORMS, moreDoing, peopleNote, TranslatedSection } from "./new-test-kinds";
import { testCost } from "@/lib/more-cost";
import { emailsOf, readersOf, translatedOf, translatedWhy, watchOf } from "@/lib/more-draft";
import { usePanel, WhoTests } from "./panel-card";
import { opensPage, playsOn, sceneOf, versionsOf } from "@/lib/social-draft";
import { addFiles, removeFile, retryFile, useDraftChanges } from "@/lib/uploads";
import { typeLook, wordsOf } from "@/lib/test-types";

const KINDS: { id: Kind; title: string; note: string; icon: IconName }[] = [
  { id: "full", title: "Full test", note: "A graded report with problems, replays and groups", icon: "users" },
  { id: "quick", title: "Quick check", note: "Three visitors and a one-page answer, for a dollar or two", icon: "bolt" },
  { id: "competitor", title: "Compare with a competitor", note: "The same visitors try both websites", icon: "arrow-right-arrow-left" },
  { id: "versions", title: "Compare two versions", note: "The same visitors try two designs, before you choose one", icon: "code-compare" },
];
/** Motivation first: it is the default, and the one most tests should use. */
const MODES: Mode[] = ["motivation", "blind", "task"];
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
  jobPost: { who: "Who looks for a job", does: "find your job post on a job site", Form: JobForm },
};
const PRESS = "journalists";
const COUNTS = [5, 10, 15, 25, 50], CUSTOM = -1, WIDE = "max-w-[1120px]";
/** Pages the site's own checks may look at. More pages take longer but cost no credit. */
const PAGE_COUNTS = [5, 10, 25, 50];
const CONDITIONS = ["", ...Object.keys(conditions)] as (Condition | "")[];
const DAYS = Array.from({ length: 7 }, (_, n) => new Intl.DateTimeFormat("en", { weekday: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2027, 0, 3 + n)))); // 3 January 2027 is a Sunday
export function NewTest() {
  const { role } = useApp();
  if (!spends(role)) return <><PageHeader title="New test" /><Scroll center><Empty icon="eye" title="You can read this team’s reports" text={`${VIEWER_NOTE} Ask an admin to make you a member.`} /></Scroll></>;
  return <Starting />;
}
function Starting() {
  const { team, me } = useApp(), router = useRouter(), q = useSearchParams(), { sets } = useSets(), { data: t } = useData("teams.get", { team }), { data: credit } = useData("credits.balance", { team });
  const [d, setD] = useState<Draft>(() => { if (q.get("repeat") === "week" && draft.now.repeat === "once") draft.now = { ...draft.now, repeat: "week", campaign: undefined }; const live = q.get("versions"), preview = q.get("with"); if (live && preview) draft.now = fromLink(draft.now, live, preview); draft.now = fromWatch(draft.now, { watch: q.get("watch"), type: q.get("type"), site: q.get("site") }); return draft.now; }), { busy: working, error, setError, act } = useAct();
  // Still busy while the next page opens, so a second press can't start the test twice.
  const [leaving, leave] = useTransition(), busy = working || leaving, go = (to: string) => leave(() => router.push(to));
  const [custom, setCustom] = useState(false), [asked, setAsked] = useState(opened.options), [adjusting, setAdjusting] = useState(false), mcp = useLocalMcp(), [chatApp, setChatApp] = useChatApp(), [byChat, setByChat] = useState(false);
  const set = (part: Partial<Draft>) => { draft.now = { ...draft.now, ...edited(part) }; setD(draft.now); setError(null); };
  // Files keep uploading while the person is elsewhere; the form follows them here.
  useDraftChanges(useCallback(() => setD(draft.now), []));
  // A page belongs to a website: the project tested last, unless the person came from another project's page.
  const { data: projects } = useData("projects.list", { team }), lastProject = projects?.filter((p) => !p.archived).sort((a, b) => b.latest.date - a.latest.date)[0]?.host;
  const page = pageOf(d), words = wordsOf({ subject: page && { type: page.type, title: "", files: [], fields: {} } });
  const macInfo = useMacInfo(), quick = d.kind === "quick", two = !page && (d.kind === "competitor" || d.kind === "versions"), repeat = two || page ? "once" : d.repeat, scheduled = repeat !== "once", usual = t ? t.defaults.spendLimit / DOLLAR : 20;
  // Only a Mac app that says it plays Page tests (or emails, or search ads) offers This Mac or a chat app for one. Until it has answered, such a test waits.
  const type = page?.type ?? "website", inbox = isInbox(type), serp = isSerp(type), scene = sceneOf(page?.type), more = MORE_FORMS[type], looks = scene ? SCENES[scene] : DOCS[type] ?? more, translated = translatedOf(d), language = translated?.language, docs = isDocument(type), macPages = offersMac(type, macInfo) && (!language || macPlaysMore(macInfo)), asking = waitsForMac(type, macInfo) || (Boolean(language) && macInfo === undefined);
  // A social ad, a post or a banner set can be tested beside up to two more versions: one test each, on climbOS servers, with one group.
  const versions = page ? versionsOf(d).length + 1 : 1, compared = versions > 1, plays = playsOn(d);
  const canChat = Boolean(mcp?.canStart) && !compared && !two && !scheduled && !quick && macPages && type !== "aiAnswer", chat = canChat && byChat ? chatApp : null, mac = useMac();
  const ticked = (d.sets.length ? d.sets : [d.set]).flatMap((id) => sets.filter((x) => x.id === id)), whole = ticked.length ? ticked : [sets[0]!], /* Only people whose first language it is read a translated page. */ picked = language ? whole.map((g) => ({ ...g, people: readersOf(g.people, language) })) : whole;
  // The website's panel, when it has one: the same people as last time, who remember. It plays one test at a time.
  const site = usePanel(d, projects), wanted = d.count ?? t?.defaults.visitorCount ?? 10;
  // Why this Mac can't play the chosen people, though it plays this type of test. A panel's people are only known to the server.
  const groups = d.kind === "full" && !compared ? picked : picked.slice(0, 1), unheard = macPages && !asking && !(d.panel && !quick && site.panel && macPlaysPanels(macInfo)) ? macUnheard(macInfo, groups.flatMap((g) => testPeople(g.people, (groups.length > 1 ? d.counts[g.id] : undefined) ?? wanted, quick))) : null;
  const onMac = mac && macPages && d.place === "mac" && !unheard;
  // The people who click a search ad go on to its landing page, on climbOS servers and with one group.
  const landing = testsLanding(d, chat !== null || onMac);
  const panelWhy = translated ? "A translated page is read by a group." : two || scheduled || compared || landing ? "The panel plays one test at a time, started now." : (chat !== null || onMac) && !macPlaysPanels(macInfo) ? "This Mac can’t play panel tests yet. Update climbOS, or run the test on climbOS servers." : null;
  const panel = d.panel && !quick && !panelWhy ? site.panel : null;
  // Several groups make an audience test: one test per group. Quick checks and comparisons use one.
  const single = d.kind !== "full" || landing || compared || panel !== null, many = !single && picked.length > 1, people = picked[0]!, most = Math.min(many ? Math.max(...picked.map((x) => x.people.length)) : people.people.length, type === "aiAnswer" ? MOST_ASKERS : Infinity), own = t !== undefined && t.pays !== "credit", real = own || me.staff;
  const count = panel ? panel.size : quick ? testPeople(people.people, 0, true).length : Math.min(wanted, most);
  /** Visitors from one audience: its own number from Adjust, or the shared one, at most the group's size. */
  const countOf = (g: typeof people) => Math.min(d.counts[g.id] ?? count, g.people.length, most), counts = many ? picked.map(countOf) : [count], allSame = counts.every((n) => n === counts[0]);
  // The people the test will use, the same ones the server picks when it starts.
  const using = (many ? picked : [people]).flatMap((g) => testPeople(g.people, countOf(g), quick));
  // A competitor comparison takes up to two more websites. Blank boxes are left out.
  const typed = d.kind === "competitor" ? (d.more ?? []).filter((m) => m.trim()) : [], extras = typed.map((m) => webAddress(m)), sites = two ? 2 + typed.length : 1;
  const extraWrong = extras.some((x) => !x || isPrivate(x)) || new Set([webAddress(d.address), webAddress(d.other), ...extras]).size !== sites;
  const second = two ? webAddress(d.other) : null;
  const here = (onMac && !compared && !two && !scheduled && !many) || chat !== null;
  // 3 more people can confirm the findings of one test of one group on credit. A quick check of an email does unless switched off.
  // On This Mac only when the Mac app says it plays the second group.
  // And only when the group has 3 people left who aren't in the test, whom this Mac can play too.
  const others = confirmPeople(people.people, using);
  // An AI answer test has room for ten questions, theirs included.
  const confirms = !panel && !two && !compared && !landing && !many && !scheduled && !chat && offersConfirm(here, macInfo) && (type !== "aiAnswer" || count + 3 <= MOST_ASKERS) && others.length > 0 && !(here && macUnheard(macInfo, others)), confirm = confirms && (d.confirm ?? confirmDefault(type, d.kind)), visit = likelyVisit(page ? { subject: { type: page.type } } : {}), extra = t ? estimateConfirm(t.use, visit) : 0;
  // What one side costs, and all of it: a landing page test costs at most as much as the ad's, when everyone clicks.
  // The one writing call before some tests is counted once, however many tests share it. `likely` and `most` say what the visits cost, and what they would if everyone took every action.
  const ahead = { chat: chat !== null, fields: page?.fields }, emails = type === "sequence" && page?.files.length ? emailsOf(page).length : undefined, writing = t ? writingAhead(type, t, ahead) / (t.pays === "credit" ? 1.5 : 1) : 0, each = t ? counts.map((n) => testCost(t.use, n, { type, emails })) : [], sum = (of: "likely" | "most") => each.reduce((all, c) => all + c[of], 0), times = landing ? 2 : compared ? versions : sites, side = t ? sum("likely") * (real ? 1 : 1.5) : null, cost = t && side !== null ? side * times + ((confirm ? extra : 0) + writing) * (real ? 1 : 1.5) : null;
  const priced = (dollars: number | null) => (dollars === null ? "…" : quick ? `About ${money(dollars * DOLLAR)}` : about(dollars));
  // The usual limit makes room for the second group. The limit counts credit, which costs half again.
  // An ad and its landing page share one limit, and so do versions, so the usual one is taken once for each.
  const limit = d.limit ?? Math.min(500, (quick ? Math.min(usual, quickLimit(type)) : usual) * (landing ? 2 : versions)) + (confirm ? Math.ceil(extra * (own ? 1 : 1.5)) : 0);
  // The most it can cost: every visit at its longest (a landing page's visit is a website's), and never past the limit, where the test pauses and asks.
  const longest = t ? (landing ? sum("most") + counts.reduce((all, n) => all + testCost(t.use, n).most, 0) : sum("most") * times) + (confirm ? extra + testCost(t.use, 3, { type }).most - estimate(t.use, 3, visit) : 0) + writing : 0;
  const cap = (limit * (two ? sites : 1)) / (real && !own ? 1.5 : 1), atMost = cost === null || !t ? null : Math.min(longest * (real ? 1 : 1.5), cap), mostLine = atMost === null ? null : `At most $${Math.ceil(atMost)}`, pauses = cost !== null && cost > cap ? "With this limit the test is likely to pause and ask before it is done." : null;
  /** What each test may spend, the way the server shares the limit out: writing an ad's results page, or a job post's other posts, comes off first. */
  const eachOf = (tests: number) => eachShown(type, t, limit, tests, ahead).toFixed(2);
  /** The same for audiences, whose shares follow their size: one amount when they are alike, else the smallest and the largest. */
  const byAudience = () => { const all = t ? audienceShares(t.use, limit, counts, { type, emails, writing: writingAhead(type, t, ahead) }) : [Number(eachOf(picked.length))], [low, high] = [Math.min(...all), Math.max(...all)].map((n) => n.toFixed(2)); return low === high ? `For all audiences together: $${low} each` : `For all audiences together, shared by size: $${low} to $${high} each`; };
  const url = webAddress(d.address), macSignIns = useMacSignIns(), local = url !== null && isPrivate(url) && !here, broke = credit !== undefined && !own && credit.balance <= 0 && !chat;
  const credits = useMoreCredit(broke && !me.staff);
  const host = url ? hostOf(url) : "", { data: kept } = useData("signIns.list", { team }), saved = here ? Boolean(macSignIns.hosts?.includes(host)) : Boolean(kept?.some((k) => k.host === host)), needs = !two && !page && d.signedIn && !saved && !chat, subject = subjectWhy(d, type === "aiAnswer" ? Math.max(...counts) + (confirm ? 3 : 0) : Math.min(...counts)) ?? translatedWhy(d, picked), held = !url || local || needs || asking || subject !== null || (chat !== null && unheard !== null) || (two && (!second || isPrivate(second) || second === url)) || (typed.length > 0 && extraWrong) || site.waits || (!page && d.mode === "task" && !d.task.trim()), [signing, setSigning] = useState(false);
  const why = subject ? subject : asking ? "Checking what this Mac can play." : chat && unheard ? unheard : !url ? "Type the website’s address." : local ? "That address isn’t open to the internet." : two && !second ? "Type the second address." : two && second && (isPrivate(second) || second === url) ? "Check the second address." : needs ? "Sign in to the website first." : typed.length > 0 && extraWrong ? "Check the competitors’ addresses." : !page && d.mode === "task" && !d.task.trim() ? "Type the task for visitors." : site.waits ? site.lost ?? "Looking up the panel." : broke && !scheduled ? "The team has no credit." : null;
  // What was changed under More options, so a closed list never hides something that shapes the test.
  const changed = [translated && "a translation", !plays.why && d.devices !== blank().devices && title("devices", d.devices).toLowerCase(), !language && d.ownLanguage && "their own language", confirms && confirm && "findings confirmed", !quick && !page && (d.pages ?? 5) !== 5 && `up to ${d.pages} pages`, !two && !page && d.signedIn && "signed in", d.kind === "full" && !scheduled && !many && !page && d.condition && conditions[d.condition].title.toLowerCase()].filter((x): x is string => Boolean(x));
  const optionsOpen = asked ?? Boolean(translated || d.signedIn || d.condition);
  const watch = watchOf(d), { data: watches } = useData("watches.list", watch ? { team } : null), watched = watch && (watches?.find((w) => w.id === watch.id)?.name ?? watch.host);
  const start = () => act(async () => {
    const test = { team, url: d.address, mode: d.mode, task: d.task, devices: d.devices, ...(panel ? { panel: panel.id } : { set: people.id, count }), spendLimit: limit, signedIn: !two && d.signedIn, quick: quick || undefined, ownLanguage: d.ownLanguage || undefined, ...(translated ? { translated: { language: translated.language, from: translated.from.trim() || undefined } } : {}), ...(watch && !scheduled ? { watch: watch.id } : {}), confirm: confirm || undefined,
      goal: d.mode === "task" && (d.goalPage.trim() || d.goalText.trim()) ? { page: d.goalPage.trim() || undefined, text: d.goalText.trim() || undefined } : undefined, condition: d.kind === "full" && !scheduled && !many ? d.condition || undefined : undefined,
      ...(many ? { sets: picked.map((x) => x.id), counts: Object.fromEntries(picked.map((x) => [x.id, countOf(x)])) } : {}), ...(!quick && !page && (d.pages ?? 5) !== 5 ? { pages: d.pages } : {}),
      // Anything but a website is met as it is, so (but for a prototype, which can have a task) there is no task, sign-in or trial condition, and the website only names the brand.
      ...(page ? { mode: "motivation" as const, task: "", ...subjectStart({ ...d, landing, subject: page }), signedIn: false, goal: undefined, condition: undefined } : {}) };
    const run = scheduled ? await call("schedules.create", { ...test, every: repeat, firstAt: repeat === "update" ? 0 : firstTime(repeat, d.day, d.hour), drop: d.drop }).then(() => null)
      : many ? await call("tests.startAudiences", { ...test, ...(chat ? { chat, signedIn: false } : {}), ...macSays(macInfo) }) : await call("tests.start", { ...test, place: here ? "mac" : undefined, ...macSays(macInfo), macConfirm: macPlaysConfirm(macInfo) || undefined, macPanels: macPlaysPanels(macInfo) || undefined, ...(chat ? { chat, signedIn: false } : {}), other: two ? { url: d.other, relation: d.kind as "competitor" | "versions", ...(typed.length ? { more: typed } : {}) } : undefined });
    // Where the ad or email came from, so a report can fetch its real numbers. The test has started, so a failure here is no reason to say it hasn't.
    const from = importedOf(page);
    if (from) for (const uuid of originsToKeep(run)) void call("origins.remember", { team, uuid, origin: from }).catch(() => undefined);
    draft.now = afterStart(draft.now, type);
    refresh("runs.list", "schedules.list", "projects.list", "panels.ofHost");
    if (run && "runs" in run) { if (chat) await playHere(team, run.runs[0]!).catch(() => undefined); noteStart(run, `/app/studies/${run.study}`); go(`/app/studies/${run.study}`); return; }
    const next = !run ? "/app/schedules" : run.pair ? `/app/compare/${run.pair}` : `/app/tests/${run.uuid}`;
    // Something to know about the start, such as an earlier results page that couldn't be reused, is said on the next page.
    noteStart(run, next);
    if (run && here) await playHere(team, run.uuid).catch((e: unknown) => { noteStart(run, `/app/tests/${run.uuid}`); go(`/app/tests/${run.uuid}`); throw e; });
    go(next);
  });
  const files = scene && page!.files.length > 0, opens = scene && (opensPage(type) || Boolean(page!.link && page!.fields?.from === "link"));
  const doing = more ? moreDoing(type, chat !== null) : type === "jobPost" ? (chat ? "Starting the test" : page!.fields?.boardOf?.trim() ? "Getting the earlier test’s other posts. This can take half a minute." : "Writing the other posts. This can take half a minute.") : docs ? (page!.files.length || page!.link ? "Checking the file. This can take half a minute." : "Starting the test") : scene ? (files && opens ? "Checking the files and the page it opens. This can take half a minute." : files ? "Checking the files. This can take half a minute." : opens ? "Opening the link" : "Starting the test") : undefined;
  // A search ad can take half a minute to start, and so can reading a video or a document, or opening a landing page.
  const slow = Boolean(serp || scene || docs || more);
  const label = busy ? (scheduled ? "Saving…" : "Starting…") : scheduled ? "Schedule tests" : two ? (sites > 2 ? `Start ${sites} tests` : "Start both tests") : landing ? "Start both tests" : compared ? `Start ${versions} tests` : quick ? "Start quick check" : many ? `Start ${picked.length} tests` : "Start test";
  if (d.campaign) return <CampaignForm d={d} set={set} />;
  return (
    <>
      <PageHeader width={WIDE} title="New test" subtitle={serp ? "Simulated searchers meet your ad on a results page and tell you what they think" : looks ? `Simulated ${words.many} ${looks.does} and tell you what they think` : page ? `Simulated ${words.many} ${inbox ? "find" : "read"} your ${typeLook(page.type).title.toLowerCase()}${inbox ? " in their inbox" : ""} and tell you what they think` : "Simulated visitors explore your website and tell you what they think"}>
        <Button kind="primary" className="xl:hidden" icon={scheduled ? "calendar-clock" : "play"} disabled={busy || held || (broke && !scheduled)} onClick={() => void start()}>{label}</Button>
      </PageHeader>
      {/* What a slow start is doing. Under the button, wherever the button is. */}
      {slow && (busy || error) && <div className="shrink-0 px-gutter pt-3 xl:hidden"><StartState busy={busy} error={error} chat={chat !== null} doing={doing} className={`mx-auto w-full ${WIDE}`} /></div>}
      {/* Why Start waits. On a wide screen the summary says it under its own button. */}
      {why && !busy && !error && <div className="shrink-0 px-gutter pt-3 xl:hidden"><p className={`mx-auto w-full text-right text-meta text-fg-2 ${WIDE}`}>{why}</p></div>}
      {type === "aiAnswer" && <div className="shrink-0 px-gutter pt-3 xl:hidden"><p className={`mx-auto w-full text-meta text-fg-2 ${WIDE}`}>{ANSWER_LINE}</p></div>}
      <Scroll width={WIDE}>
        <div className="grid items-start gap-8 xl:grid-cols-[minmax(0,1fr)_300px]">
        <form className="flex min-w-0 flex-col gap-7" onSubmit={(e) => { e.preventDefault(); if (!held && !busy && (!broke || scheduled)) void start(); }}>
          {error && !slow && <Notice text={error} />}
          {broke && <Notice tone="amber" text={me.staff ? "This team has no credit. Give it some in Admin, or choose that climbOS pays." : `This team has no credit left. ${credits.ask}.`}>{me.staff && <Link href="/app/admin" className="font-medium underline underline-offset-2">Open Admin</Link>}{!me.staff && credits.buys && <ButtonLink size="small" href="/app/settings/credits">Add credit</ButtonLink>}</Notice>}
          {watch && <div className="flex items-center justify-between gap-3 rounded-card border border-line-2 bg-surface px-4 py-2"><p>For your watch on {watched}.</p><IconButton name="xmark" kind="ghost" title="Leave it out of the watch" className="!h-7 !w-7" onClick={() => set({ watch: undefined })} /></div>}
          <section className="flex flex-col gap-2"><h2 className="text-section-title">What to test</h2><TypeChooser value={page?.type ?? "website"} onChange={(type) => set({ ...pickType(draft.now, type), ...(type !== "website" && !opensPage(type) && !draft.now.address.trim() && lastProject ? { address: `https://${lastProject}` } : {}) })}>
            <CampaignEntry on={false} why={chat ? ELSEWHERE.chat : onMac ? ELSEWHERE.mac : null} onChoose={() => set(asCampaign(draft.now))} /></TypeChooser></section>
          {page && serp ? <AdForm d={d} set={set} here={here} chat={chat !== null} landing={landing} /> : looks ? <looks.Form key={type} d={d} set={set} {...(type === "jobPost" ? { chat: chat !== null } : {})} team={team} add={(files, into) => addFiles(team, files, into)} remove={removeFile} retry={(key) => retryFile(team, key)} /> : page ? <SubjectForm d={d} set={set} add={(files) => addFiles(team, files)} remove={removeFile} retry={(key) => retryFile(team, key)} /> : <>
          <section className="flex flex-col gap-2">
            <h2 className="text-section-title">{d.kind === "competitor" ? "Your website" : d.kind === "versions" ? "Version A" : "Website"}</h2>
            <div className="relative"><Icon name="globe" size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-fg-3" /><Field label="Website" inputMode="url" placeholder="example.com" height="h-11" className="!pl-10 text-[15px]" value={d.address} onChange={(address) => set({ address })} autoCapitalize="none" spellCheck={false} /></div>
            {local ? <p className="text-meta text-amber">That address is only reachable from your own computer or network. {mac && !two && !scheduled ? "To test it, choose This Mac under When and where." : "climbOS can only test websites that are open to the internet."}</p> : <p className="text-meta text-fg-2">Test websites that are yours or that you have permission to test.</p>}
          </section>
          <section className="flex flex-col gap-2"><h2 className="text-section-title">Kind of test</h2><Tiles<Kind> label="Kind of test" value={d.kind} onChange={(kind) => set({ kind, limit: null })} options={panel ? KINDS.filter((k) => k.id !== "quick") : KINDS} /></section>
          {two && <section className="flex flex-col gap-2">
            <h2 className="text-section-title">{d.kind === "competitor" ? "Competitor" : "Version B"}</h2>
            <Field label={d.kind === "competitor" ? "Competitor" : "Version B"} inputMode="url" placeholder={d.kind === "competitor" ? "competitor.com" : "new.example.com"} height="h-11" className="text-[15px]" value={d.other} onChange={(other) => set({ other })} autoCapitalize="none" spellCheck={false} />
            {d.kind === "competitor" && <MoreCompetitors value={d.more ?? []} onChange={(more) => set({ more })} />}
            <p className={second && (isPrivate(second) || second === url) ? "text-meta text-amber" : "text-meta text-fg-2"}>{second && isPrivate(second) ? "That address is only reachable from your own computer or network." : second && second === url ? "Type two different addresses." : d.kind === "competitor" ? "Visitors look around like anyone else. They never submit a form or buy." : "Both versions need a public address, such as a preview link from your host."}</p>
          </section>}
          <section className="flex flex-col gap-2"><h2 className="text-section-title">What visitors are told</h2>
            <Tiles<Mode> columns={3} label="What visitors are told" value={d.mode} onChange={(mode) => set({ mode })} options={MODES.map((id) => ({ id, title: title("mode", id), note: title("modeHelp", id), icon: MODE_ICONS[id] }))} />
          </section>
          {d.mode === "task" && <Card title="Task">
            <Pad className="flex flex-col gap-3">
              {d.mode === "task" && <TextArea label="Task" rows={2} maxLength={1000} placeholder="Find out what delivery to Spain costs" value={d.task} onChange={(task) => set({ task })} />}
              {d.mode === "task" && <div className="flex flex-col gap-2">
                <p><span className="font-medium">What counts as success</span> <span className="text-fg-2">Optional. climbOS then sees for itself who got there, and doesn’t rely on what visitors say.</span></p>
                <div className="grid gap-2 sm:grid-cols-2"><Field label="Page they reach" placeholder="Page they reach, such as /delivery" maxLength={500} value={d.goalPage} onChange={(goalPage) => set({ goalPage })} autoCapitalize="none" spellCheck={false} /><Field label="Words on the screen" placeholder="Words on the screen, such as €12" maxLength={200} value={d.goalText} onChange={(goalText) => set({ goalText })} /></div>
              </div>}
            </Pad>
          </Card>}
          </>}
          <Card title={words.Many} note={quick ? "Three people who know technology poorly, fairly well and well. They find the obvious problems and miss others." : undefined}>
            {(site.panel || site.gone || site.lost) && <WhoTests panel={site.panel} gone={site.gone} lost={site.lost} on={panel !== null} why={panelWhy} host={host} type={type} onChange={(on) => set(on ? { panel: site.panel!.id, ...(quick ? { kind: "full" as const, limit: null } : {}) } : { panel: undefined })} />}
            {!panel && <><Row title={serp ? "Who searches" : looks ? looks.who : page ? "Who reads" : "Who visits"} note={landing ? "An ad and its landing page use one group." : compared ? "Every version meets the same group." : single ? "Quick checks and comparisons use one group." : "Tick several groups to test each as its own audience."}>
              {single ? <Select label="Who visits" value={people.id} options={sets.map((s) => s.id)} title={(id) => sets.find((s) => s.id === id)?.name ?? ""} onChange={(id) => set({ set: id, sets: [] })} />
                : <Picks label="Who visits" value={picked.map((x) => x.id)} options={sets.map((s) => s.id)} most={MOST_AUDIENCES} title={(id) => sets.find((s) => s.id === id)?.name ?? ""} note={(id) => plural(sets.find((s) => s.id === id)?.people.length ?? 0, "person", "people")} onChange={(ids) => set({ set: ids[0]!, sets: ids })} />}
            </Row>
            {type === "pressRelease" && !picked.some((g) => g.id === PRESS) && sets.some((g) => g.id === PRESS) && <Row title={<span className="text-fg-2">Journalists read press releases differently from other people.</span>}><Button size="small" onClick={() => set({ set: PRESS, sets: [] })}>Use {sets.find((g) => g.id === PRESS)!.name}</Button></Row>}
            {many ? <Pad className="flex flex-col gap-2">
              <ul className="flex flex-col gap-1.5" aria-label="Audiences">{picked.map((g, n) => <li key={g.id} className="flex items-center gap-2.5"><span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: colorOf(n) }} /><span className="min-w-0 flex-1 truncate">{g.name}</span><span className="tabular-nums text-fg-2">{plural(countOf(g), words.one)}</span></li>)}</ul>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1"><p className="text-fg-2">{picked.length} audiences · {allSame ? `${counts[0]} ${words.many} each` : `${counts.reduce((a, b) => a + b, 0)} ${words.many} in all`} · {cost === null ? "…" : `${about(cost).toLowerCase()} in all`}</p><Button size="small" onClick={() => setAdjusting(true)}>Adjust</Button></div>
              <p className="text-meta text-fg-2">Each audience gets its own report, and a combined report puts them side by side.</p>
            </Pad> : !quick && <Pad><Glance set={people} /></Pad>}
</>}
            {!quick && !panel && most > 0 && <Row title={many ? `${words.Many} per audience` : `Number of ${words.many}`} note={peopleNote(d) ?? (many ? "The same for each, unless you adjust one" : `Up to ${most} in this group`)}>{(custom || !COUNTS.includes(count)) && <NumberField label="Number of visitors" min={1} max={most} value={count} onChange={(n) => set({ count: n })} />}<Select label="Number of visitors" value={custom || !COUNTS.includes(count) ? CUSTOM : count} options={[...COUNTS.filter((n) => n <= most), CUSTOM]} title={(n) => (n === CUSTOM ? "Custom" : String(n))} onChange={(n) => { setCustom(n === CUSTOM); if (n !== CUSTOM) set({ count: n }); }} /></Row>}
          </Card>
          {!two && (!page || canChat || (mac && (!many || compared))) && <Card title="When and where" note={here ? "This Mac can also reach websites that run on it or on your network. Keep it awake until the test is done." : repeat === "update" ? "climbOS looks at the page once a day. On the Schedules page you get an address your host can call after each update." : undefined}>
            {!two && !page && <Row title="Repeat"><Select label="Repeat" value={repeat} options={["once", "week", "month", "update"] as Repeat[]} title={(r) => (r === "once" ? "Only once" : REPEATS[r])} onChange={(r) => set({ repeat: r, day: 1 })} /></Row>}
            {canChat && <Row title="AI" note={chat ? `${chat} plays every visitor on your own plan. No credit is used.${unheard ? ` ${unheard}` : ""}` : undefined}><RunOn label="AI" value={chat} onChange={(app) => { setByChat(app !== null); if (app) setChatApp(app); }} /></Row>}
            {chat && <div className="px-4 pb-3"><p className="pb-2 text-meta text-fg-2">After you press Start, paste this into {chat}:</p><ChatPrompt app={chat} />{!mcp?.seen && <p className="pt-2 text-meta text-amber">No chat app has called climbOS yet. <Link href="/app/settings/connections" className={textLink}>Connect {chat} and test the connection</Link> first.</p>}</div>}
            {mac && !macPages && !compared && !asking && !many && <Row title={<span className="text-fg-2">Update climbOS to play {language ? "translated" : docs || isMore(type) ? typeLook(type).title.toLowerCase() : inbox ? "email" : serp ? "search ad" : looks ? typeLook(type).title.toLowerCase() : "Page"} tests on this Mac or with a chat app.</span>} />}
            {mac && compared && <Row title="Runs on" note="A comparison of versions runs on climbOS servers."><Select label="Runs on" value="cloud" disabled options={["cloud"] as const} title={() => "climbOS servers"} onChange={() => {}} /></Row>}
            {mac && macPages && !compared && !two && !scheduled && !many && !chat && <Row title="Runs on" note={unheard ?? undefined}><Select label="Runs on" value={unheard ? "cloud" : d.place} disabled={unheard !== null} options={["cloud", "mac"] as const} title={(p) => (p === "mac" ? "This Mac" : "climbOS servers")} onChange={(place) => set({ place })} /></Row>}
            {(repeat === "week" || repeat === "month") && <Row title="On" note={`First test ${new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "short" }).format(firstTime(repeat, d.day, d.hour))}`}>
              <Select label="Day" value={d.day} options={repeat === "week" ? [1, 2, 3, 4, 5, 6, 0] : Array.from({ length: 31 }, (_, n) => n + 1)} title={(n) => (repeat === "week" ? DAYS[n]! : `Day ${n}`)} onChange={(day) => set({ day })} /><Select label="Hour" value={d.hour} options={Array.from({ length: 24 }, (_, n) => n)} title={hourName} onChange={(hour) => set({ hour })} />
            </Row>}
            {scheduled && <Row title="Email me when the grade drops by"><NumberField label="Points the grade drops" min={1} max={50} value={d.drop} onChange={(drop) => set({ drop })} /><span className="text-fg-2">points</span></Row>}
          </Card>}
          <section className="flex flex-col gap-2">
            <button type="button" aria-expanded={optionsOpen} onClick={() => setAsked((opened.options = !optionsOpen))} className="flex items-center gap-3 rounded-card border border-line-2 bg-surface px-4 py-2.5 text-left hover:bg-surface-2">
              <span className="min-w-0 flex-1"><span className="block font-medium">More options</span><span className="block text-meta text-fg-2">{changed.length ? `Changed: ${changed.join(", ")}` : plays.why ?? `Devices, language${confirms ? ", confirming findings" : ""}${page ? "" : ", pages to check, sign-in"}`}</span></span>
              <Icon name="chevron-right" size={12} className={cx("text-fg-2 transition-transform duration-150", optionsOpen && "rotate-90")} />
            </button>
          </section>
          {optionsOpen && <>
          {!two && !page && <TranslatedSection d={d} set={set} groups={single ? whole.slice(0, 1) : whole} team={team} use={t?.use} credit={!real} />}
          <Card title={`More about the ${words.many}`}>
            {!panel && <Pad><SpreadCard people={using} devices={plays.devices} fixed={Boolean(plays.why)} audiences={many ? picked.length : undefined} words={words} /></Pad>}
            <Row title="Devices" note={plays.why}>{plays.why ? <span className="text-fg-2">{title("devices", plays.devices)}</span> : <Select label="Devices" value={d.devices} options={ids<Devices>("devices")} title={(id) => title("devices", id)} onChange={(devices) => set({ devices })} />}</Row>
            <Row title="Think in their own language" note={page ? `${words.Many} who grew up with another language think in it. Reports stay in English.` : "Visitors who grew up with another language think in it, and get your site in it if it has one. Reports stay in English."}><Switch label="Think in their own language" on={d.ownLanguage || Boolean(language)} disabled={Boolean(language)} onChange={(ownLanguage) => set({ ownLanguage })} /></Row>
            {confirms && <Row title="Confirm findings" note={confirmNote(t ? extra * (real ? 1 : 1.5) : null)}><Switch label="Confirm findings" on={confirm} onChange={(on) => set({ confirm: on })} /></Row>}
            {compared && <Row title="Confirm findings" note="Not with a comparison of versions."><Switch label="Confirm findings" on={false} disabled onChange={() => {}} /></Row>}
            {!quick && !page && <Row title="Pages to check" note={(d.pages ?? 5) > 5 ? "Speed, accessibility and links on more of the site. Respects robots.txt." : "Speed, accessibility and links on the home page and its menu."}><Select label="Pages to check" value={d.pages ?? 5} options={PAGE_COUNTS} title={(n) => (n === 5 ? "5 (usual)" : `Up to ${n}`)} onChange={(pages) => set({ pages })} /></Row>}
          </Card>
          {!two && !page && <Card note={d.signedIn && "Use a test account if you can. Visitors act inside this account, and what it shows goes to Anthropic in screenshots. climbOS stops buttons and requests that would change the account, but a website can work in ways it doesn’t recognize."}>
            {!chat && <Row title="Visit while signed in"><Switch label="Visit while signed in" on={d.signedIn} onChange={(signedIn) => set({ signedIn })} /></Row>}
            {d.signedIn && !chat && (url && !local ? <Row title={host}><span className="text-fg-2">{saved ? "Sign-in saved" : "Not signed in"}</span><Button disabled={busy} onClick={() => (here ? void act(async () => { if (await askMac("signIn", { url: url!, host })) macSignIns.again(); }) : setSigning(true))}>{saved ? "Sign in again…" : "Sign in…"}</Button></Row> : <Row title={<span className="text-fg-2">Enter the website first.</span>} />)}
          </Card>}
          {d.kind === "full" && !scheduled && !many && !page && <Card title="Trial conditions" note="Experimental. They show problems an ordinary visit hides. Such a test gets no grade and isn’t compared with others.">
            <Row title="Make it harder" note={d.condition ? conditions[d.condition].plans : "Visitors browse as usual."}><Select label="Trial conditions" value={d.condition} options={CONDITIONS} title={(id) => (id ? conditions[id].title : "None")} onChange={(condition) => set({ condition })} /></Row>
          </Card>}
          </>}
          {chat ? <Card title="Cost"><Row title="Estimate"><span className="text-fg-2">$0, on your {chat} plan</span></Row></Card> : <Card title="Cost" note={t && <>{t.pays === "key" ? "Anthropic charges your own API key." : t.pays === "climbos" ? "climbOS pays for this test. This is what Anthropic charges for it." : real ? "This is what Anthropic charges. The team’s credit pays 1.5 times as much, and the limit above counts credit." : "Tests use your team’s credit. You pay for what the test used, not the estimate."}{t.models && <> Visitors play on {model(t.use.visitors).title}; change that in <Link href="/app/settings/testing" className={textLink}>Settings</Link>.</>}</>}>
            {landing && <><Row title="The ad"><span className="tabular-nums text-fg-2">{priced(side)}</span></Row><Row title="The landing page" note="Less when fewer people click"><span className="tabular-nums text-fg-2">{side === null ? "…" : `Up to ${quick ? money(side * DOLLAR) : side < 1 ? "$1" : `$${Math.round(side)}`}`}</span></Row></>}
            <Row title={scheduled ? (many ? "Estimate for each run of all audiences" : "Estimate for each test") : two || landing ? "Estimate for both" : compared ? `Estimate for all ${versions} versions` : many ? "Estimate for all audiences" : "Estimate"} note={mostLine ?? undefined}><span className="tabular-nums text-fg-2">{priced(cost)}</span></Row>
            {pauses && <div className="px-4 py-2.5 text-meta text-amber">{pauses}</div>}
            <Row title="Pause and ask at" note={two ? "For each website" : landing ? `For the ad and its landing page together: $${eachOf(2)} each` : compared ? `For all versions together: $${eachOf(versions)} each` : many ? byAudience() : undefined}><NumberField label="Pause and ask at" prefix="$" min={1} max={500} value={limit} onChange={(n) => set({ limit: n })} /></Row>
          </Card>}
          {/* On a narrow window the summary isn't beside the form, so Start waits where the form ends too. The header keeps its own. */}
          <div className="flex flex-col gap-2 pb-12 xl:hidden">
            <Button kind="primary" size="large" className="w-full" type="submit" icon={scheduled ? "calendar-clock" : "play"} disabled={busy || held || (broke && !scheduled)}>{label}</Button>
            {why && !busy && !error && <p className="text-center text-meta text-fg-2">{why}</p>}
          </div>
        </form>
        <aside aria-label="Summary" className="sticky top-0 hidden flex-col gap-3 xl:flex">
          <div className="rounded-card border border-line-2 bg-surface">
            <div className="flex items-center gap-2.5 border-b border-line px-4 py-3"><Icon name={page ? typeLook(page.type).icon : KINDS.find((k) => k.id === d.kind)!.icon} size={14} className="text-fg-2" /><span className="font-medium">{page ? `${typeLook(page.type).title}${quick ? ", quick check" : ""}` : KINDS.find((k) => k.id === d.kind)!.title}</span></div>
            <dl className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-2 px-4 py-3 text-meta">
              {page && <><dt className="text-fg-2">{typeLook(page.type).title}</dt><dd className={page.title.trim() || page.text.trim() || page.files.length ? "truncate" : "text-fg-3"}>{page.title.trim() || [page.text.trim() && (scene ? "Text" : "Pasted text"), page.files.length && plural(page.files.length, "file")].filter(Boolean).join(", ") || "Nothing added yet"}</dd></>}
              {compared && <><dt className="text-fg-2">Versions</dt><dd>{versions}, compared</dd></>}
              <dt className="text-fg-2">Website</dt><dd className={url ? "truncate" : "text-fg-3"}>{url ? hostOf(url) : "Not chosen yet"}</dd>
              {two && <><dt className="text-fg-2">{d.kind === "competitor" ? (typed.length ? "Competitors" : "Competitor") : "Version B"}</dt><dd className={second ? "truncate" : "text-fg-3"}>{second ? [second, ...extras].map((x) => (x ? hostOf(x) : "…")).join(", ") : "Not chosen yet"}</dd></>}
              <dt className="text-fg-2">{many ? "Audiences" : words.Many}</dt><dd>{many ? `${picked.length}, ${allSame ? `${counts[0]} ${words.many} each` : `${counts.reduce((a, b) => a + b, 0)} ${words.many}`}` : `${count} from ${panel ? panel.name : people.name}`}</dd>
              {!page && <><dt className="text-fg-2">Told</dt><dd>{title("mode", d.mode)}</dd></>}
              {landing && <><dt className="text-fg-2">Then</dt><dd>The landing page, for people who click</dd></>}
              <dt className="text-fg-2">Devices</dt><dd>{title("devices", plays.devices)}</dd>
              <dt className="text-fg-2">When</dt><dd>{repeat === "once" ? (chat ? `Now, with ${chat}` : here ? "Now, on this Mac" : "Now") : REPEATS[repeat as Exclude<Repeat, "once">]}</dd>
            </dl>
            <div className="border-t border-line px-4 py-3">
              <p className="text-meta text-fg-2">{scheduled ? "Estimate for each test" : two ? (sites > 2 ? `Estimate for all ${sites}` : "Estimate for both") : landing ? "Estimate for both" : compared ? `Estimate for all ${versions} versions` : many ? "Estimate for all audiences" : "Estimate"}</p>
              <p className="text-[22px] font-semibold tabular-nums leading-tight">{chat ? "$0" : priced(cost)}</p>
              {!chat && mostLine && <p className="mt-0.5 text-meta tabular-nums text-fg-2">{mostLine}</p>}
              {!chat && pauses && <p className="mt-0.5 text-meta text-amber">{pauses}</p>}
              <p className="mt-0.5 text-meta text-fg-2">{chat ? `On your ${chat} plan` : <>Pauses and asks at ${limit}{two ? " for each website" : landing ? " for both" : compared ? " for all versions" : many ? " for all audiences" : ""}</>}</p>
            </div>
            <div className="border-t border-line p-3">
              {type === "aiAnswer" && <p className="mb-3 text-meta text-fg-2">{ANSWER_LINE}</p>}
              <Button kind="primary" size="large" className="w-full" icon={scheduled ? "calendar-clock" : "play"} disabled={busy || held || (broke && !scheduled)} onClick={() => void start()}>{label}</Button>
              {slow && <StartState busy={busy} error={error} chat={chat !== null} doing={doing} className="mt-2.5" />}
              {why && !busy && <p className="mt-2 text-center text-meta text-fg-2">{why}</p>}
            </div>
          </div>
        </aside>
        </div>
      </Scroll>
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
