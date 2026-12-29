"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { NOBODY, NOBODY_CAME, NOBODY_SIGNED } from "@climbos/cloud/journeys";
import { BUSY_PAUSE, byParts, chatApp, LISTEN_PAUSE, completed, endTitle, everyVisit, is, isFriction, noClicks, noSignups, partName, title, viewport, type Mood, type Run, type Setup, type Step, type Visit, whyMissing } from "@climbos/engine";
import { call, first, Problem, refresh, useAct, type Answer, useData } from "@/lib/call";
import { called, headed } from "@/lib/called";
import { heldPage, pageLine, togetherName } from "@/lib/journey";
import { lineSays } from "@/lib/waiting-line";
import { DOLLAR, lower, money, plural, when } from "@/lib/format";
import { isMedia } from "@/lib/media-words";
import { askMac, playHere, useMac, useMacInfo, useMacSignIns } from "@/lib/mac";
import { macLacks, macPlays, macPlaysCopies } from "@/lib/mac-says";
import { wanted } from "@/lib/copy-wanted";
import { macTooOld } from "@climbos/cloud/reads";
import { Button, ButtonLink, Confirm, cx, Empty, Icon, type IconName, Meter, Notice, PageHeader, Select, Tip, Waiting } from "@/ui/kit";
import { ChatLink, useChatStatus } from "./chat-app";
import { describeChatTest } from "@/lib/chat-link";
import { draft, type Draft, type TeamId, useApp, manages, spends } from "./app";
import { LiveDetail, liveWords, stageOf, unfinishedText } from "./live";
import { type Halt, LiveHill } from "./live-hill";
import { SlowAnswer, useSlow } from "./slow-answer";
import { calm } from "@/lib/calm";
import { hillButton, hillDark, hillLight } from "@/ui/hill";
import { wordsOf } from "@/lib/test-types";
import { Report } from "./report";
import { useMoreCredit } from "./more-credit";
import { DeleteFiles, FilesGone, useCanDeleteFiles } from "./work-files";
import { Badge } from "./badge";
import { accessHref, refusedWords } from "./site-access";
import { bare } from "@/lib/website";

export type Stored = Omit<Answer<"runs.get">, "visits" | "body">;
const LIVE = ["queued", "running", "paused"], WIDE = "max-w-[1440px]";

/** Follows a test: every two seconds while it plays, taking only the visits that changed. */
function useTest(team: TeamId, id: string) {
  const [state, setState] = useState<{ run: Run; info: Stored } | null>(null), [problem, setProblem] = useState<Problem | null>(null), again = useRef<() => void>(() => {});
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>, over = false, since = 0, going = false;
    const visits = new Map<string, Visit>();
    const look = async () => {
      if (going) return;
      going = true; clearTimeout(timer);
      let wait = 2000;
      try {
        const { body, visits: changed, ...info } = await (since ? call("runs.get", { team, uuid: id, since }) : first("runs.get", { team, uuid: id }));
        if (over) return;
        for (const v of changed) visits.set(v.visit, JSON.parse(v.body) as Visit);
        since = Math.max(1, info.updatedAt - 5000); // a little overlap, so nothing is missed
        const run = JSON.parse(body) as Run;
        run.visits = everyVisit(run.setup, visits.values());
        setState({ run, info }); setProblem(null);
        wait = LIVE.includes(info.status) ? 2000 : 0;
      } catch (e) { if (!over) setProblem(e instanceof Problem ? e : new Problem("server", "This test can’t be shown.")); if (e instanceof Problem && e.code === "not_found") wait = 0; else wait = 5000; } finally { going = false; }
      if (!over && wait) timer = setTimeout(() => void look(), wait);
    };
    again.current = () => void look();
    void look();
    return () => { over = true; clearTimeout(timer); };
  }, [team, id]);
  return { state, problem, again: () => again.current() };
}

export function Test({ id }: { id: string }) {
  const { team } = useApp(), { state, problem, again } = useTest(team, id), router = useRouter();
  if (!state) return problem ? <Empty fill icon="circle-exclamation" title={problem.code === "not_found" ? "This test isn’t here" : "The test can’t be opened"} text={problem.code === "not_found" ? "It was deleted, or it belongs to another team." : problem.message}><ButtonLink href="/app/new">New test</ButtonLink></Empty> : <div className="p-gutter"><Waiting text="Opening the test" /></div>;
  const { run, info } = state;
  /** `more` is what differs from this test. What fills New test in is most of that page's code, so it comes when it is asked for. */
  const testAgain = async (more: Partial<Draft> = {}, step = "") => {
    const types = await import("./new-test-types").catch(() => null);
    // The page is older than what the website has now, or the connection broke off. A fresh page can do it.
    if (!types) return location.reload();
    draft.now = { ...types.againDraft(run, info), ...more };
    router.push(`/app/new${step}`);
  };
  /** New test, with a copy of the website asked for: the way that is left when it lets no visitor in. */
  const saveCopy = () => { wanted.now = true; void testAgain({ copy: {}, signedIn: false, condition: "", panel: undefined }, "?step=3"); };
  if (info.status === "finished") return <Report run={run} info={info} again={again} testAgain={() => void testAgain()} testFully={() => void testAgain({ kind: "full", count: null, limit: null, /* A full test isn’t held against a quick check. */ again: undefined })} />;
  return LIVE.includes(info.status) ? <Live run={run} info={info} again={again} /> : <Unfinished run={run} info={info} again={again} testAgain={() => void testAgain()} saveCopy={saveCopy} />;
}

export function StepPicture({ run, visit, step, className, point = true }: { run: string; visit: Visit; step: Step; className?: string; point?: boolean }) {
  const { team } = useApp(), size = viewport(visit.device), [missing, setMissing] = useState("");
  // Part of a book or a film: its still when it has one, and otherwise its title, since nobody saw a screen.
  if (step.part !== undefined) {
    const name = step.part ? partName(step) : "The first look, among others", still = step.screenshot && missing !== step.screenshot;
    return (
      <div className={cx("relative grid place-items-center overflow-hidden bg-surface-2", className)} style={{ aspectRatio: "16/10" }}>
        {still
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={`/api/images/${run}/${step.screenshot}?team=${team}`} alt={name} /* Apart from the grid, whose row would grow with an upright picture and cut it off. */ className="absolute inset-0 size-full object-contain" onError={() => setMissing(step.screenshot)} />
          : <p className="line-clamp-3 max-w-full px-4 text-center font-display text-[20px] leading-[1.2] text-balance break-words">{name}</p>}
      </div>
    );
  }
  return (
    <div className={cx("relative overflow-hidden bg-surface-2", className)} style={{ aspectRatio: `${size.width}/${size.height}` }}>
      {missing === step.screenshot || !step.screenshot ? <div className="grid size-full place-items-center text-fg-3"><Icon name="image" size={18} label="No screenshot" /></div>
        // eslint-disable-next-line @next/next/no-img-element
        : <img src={`/api/images/${run}/${step.screenshot}?team=${team}`} alt={`Screenshot of ${step.pageTitle || step.url}`} className="size-full" onError={() => setMissing(step.screenshot)} />}
      {point && step.point && <span aria-hidden className="absolute size-5.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-3 border-[#ff3b30] shadow-[0_0_0_2px_white,inset_0_0_0_2px_white]" style={{ left: `${(step.point[0] / size.width) * 100}%`, top: `${(step.point[1] / size.height) * 100}%` }} />}
    </div>
  );
}
export const moodIcon: Record<Mood, IconName> = { delighted: "star", interested: "eye", neutral: "circle", confused: "circle-question", frustrated: "triangle-exclamation", suspicious: "shield-exclamation", bored: "moon" };
export const isNegative = (m: Mood) => ["confused", "frustrated", "suspicious", "bored"].includes(m);

/** What the Stop dialog says. A chat app plays on the person's own plan, so it cost the team nothing. */
export const stopText = (setup: Setup, chat: boolean, listening = false) => { const { Many } = wordsOf(setup), still = `${Many} who are still ${liveWords(setup).doing}`, parts = byParts({ setup });
  // Everybody is at the same part, so leaving out whoever is still there would leave only those it lost.
  return `${parts ? `If you write the report, ${still.charAt(0).toLowerCase()}${still.slice(1)} stop there, answer the last questions and count too.` : `${still} are left out. Finished visits are kept.`}${chat ? "" : ` What it has cost so far isn’t given back${parts ? ", and the questions and the report take a few more credits" : ""}.`}${listening ? " The listening that is under way is charged too." : ""}`; };
/** The button that ends a test early with a report. */
export const earlyTitle = (setup: Setup, done: number) => (byParts({ setup }) ? "Write the report now" : `Write report from ${done} finished`);
export function Live({ run, info, again }: { run: Run; info: Stored; again: () => void }) {
  const { team, me, role } = useApp(), runs = spends(role), [asks, setAsks] = useState(false), [ending, setEnding] = useState(false), [extra, setExtra] = useState(10), { busy, error, act } = useAct();
  // A command reaches the runner within a few seconds. Until then the screen says what was asked.
  const [waiting, setWaiting] = useState<{ word: string; from: string } | null>(null), on = waiting?.from === info.status ? waiting.word : null;
  useEffect(() => { if (!waiting) return; const t = setTimeout(() => setWaiting(null), 20_000); return () => clearTimeout(t); }, [waiting]);
  const done = completed(run).length, all = run.visits.length, chat = chatApp(run.setup.visitorModel), paused = info.status === "paused", mac = useMac();
  // Nothing is playing it: its Mac is off, asleep or hasn’t started yet.
  const idle = info.place === "mac" && !info.held && !paused && Date.now() - info.updatedAt > 10_000;
  const credit = useMoreCredit(paused && info.pause === "credit" && !me.staff);
  // An older app would play it as another kind of test, so nothing is asked of it. Null while the app is asked, which is a moment.
  const macInfo = useMacInfo(), old = info.place === "mac" && mac && macInfo !== undefined ? macTooOld(info, macPlays(macInfo)) : null;
  const control = (command: "pause" | "resume" | "finish" | "cancel", limit?: number) => act(async () => { if (old && info.mine && !info.held && (command === "resume" || command === "finish")) throw new Problem("mac", old); await call("runs.control", { team, uuid: info.uuid, command, limit }); if (info.place === "mac" && !info.held && command !== "cancel" && command !== "pause" && mac && info.mine) await playHere(team, info.uuid); if (command === "finish" || command === "cancel") setEnding(true); else if (info.status !== "queued") setWaiting({ word: command === "pause" ? "Pausing…" : "Resuming…", from: info.status }); again(); refresh("runs.list"); });
  // A chat test on this person's Mac: what the chat app is doing, read from the Mac app. While climbOS waits for the chat app, the header says so.
  const watch = Boolean(chat && mac && info.mine && !ending), { status: chatNow, now } = useChatStatus(watch);
  const link = watch && chatNow !== undefined ? describeChatTest({ app: chat!, uuid: info.uuid, status: chatNow, now, waitingSince: info.updatedAt, held: info.held }) : null, forChat = Boolean(link?.waiting) && !paused;
  const deaf = paused && info.stage === LISTEN_PAUSE, aiBusy = paused && (info.stage === BUSY_PAUSE || deaf), who = wordsOf(run.setup), held = heldPage(info, run.visits), rest = held ? (info.side === 2 ? "Nobody has the emails yet." : "Nobody is on the page yet.") : `${who.Many} wait where they are.`;
  const { data: line } = useData("runs.line", info.status === "queued" && info.place === "cloud" ? { team, uuid: info.uuid } : null, 15_000);
  const visiting = run.site !== undefined && run.visits.some((v) => !is(v.status, "waiting")), stage = ending ? "Finishing" : (idle || forChat) && chat ? `Waiting for ${chat}` : idle ? "Waiting for the Mac that started it" : info.status === "queued" && pageLine(info, done) ? pageLine(info, done) : info.status === "queued" && info.place === "cloud" ? lineSays(line) : visiting && done < all ? `${done} of ${plural(all, who.one)} done` : stageOf(run.setup, info.stage) || "Getting ready";
  const slow = useSlow(run, info.stage, info.status === "running" && !ending && !idle && !chat && !held);
  const [picked, setPicked] = useState<string | null>(null), below = (id: string) => requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: "start", behavior: calm() ? "auto" : "smooth" }));
  const follow = (id: string) => { setPicked(id); below(info.detail ? "live-stage" : `live-${id}`); };
  const signIns = useMacSignIns(), lacks = idle && mac && info.mine && !old ? macLacks(macInfo, info, signIns.hosts) : null;
  // In a browser, a test that a Mac plays can't be started again. It says where, and since when it has waited.
  const whose = info.mine ? "your" : "a teammate’s", how = idle && !mac ? `It has been waiting since ${when(info.updatedAt)}. ${chat ? `To go on, open this test in climbOS on ${whose} Mac and follow the steps for ${chat} there.` : `To go on, open climbOS on ${whose} Mac. It waits up to 7 days.`}${runs ? " If you don’t need it, stop it." : ""}` : idle && info.mine && old ? old : lacks;
  const halt: Halt = { ending, held, how, away: (idle || forChat) && !paused ? (chat ? `Waiting for ${chat}` : "Waiting for the Mac that started it") : null, paused: paused ? (info.pause === "owner" && !aiBusy ? "The test is paused" : "The test paused itself") : null };
  const controls = <>
    {lacks && info.only === "signIn" && <button type="button" className={cx(hillButton, hillDark, "disabled:opacity-45")} disabled={busy} onClick={() => void act(async () => { if (await askMac("signIn", { url: run.setup.url, host: info.host })) signIns.again(); })}><Icon name="user" size={13} />Sign in…</button>}
    {idle && mac && info.mine && !old && <button type="button" className={cx(hillButton, hillDark, "disabled:opacity-45")} disabled={busy} onClick={() => void act(async () => { await playHere(team, info.uuid); again(); })}><Icon name="play" size={13} />Play on this Mac</button>}
    {runs && !idle && !paused && <button type="button" className={cx(hillButton, hillLight, "disabled:opacity-60")} disabled={busy || ending || on !== null} onClick={() => void control("pause")}><Icon name="pause" size={13} />{on ?? "Pause"}</button>}
    {runs && <button type="button" className={cx(hillButton, "border border-current/40 hover:bg-white/10 disabled:opacity-60")} disabled={busy || ending} onClick={() => setAsks(true)}><Icon name="stop" size={13} />Stop</button>}
  </>;
  const pausedCard = (
    <div className="flex flex-wrap items-center gap-3 rounded-card bg-amber-soft px-4 py-3">
      <Icon name={info.pause === "owner" ? "circle-pause" : "circle-dollar"} size={18} className="text-amber" />
      <div className="min-w-0 flex-1 basis-50"><p className="font-semibold">{{ owner: deaf ? "Waiting to listen" : aiBusy ? "The AI service is busy" : "Paused", limit: "The limit is reached", credit: "Not enough credits to go on", month: "climbOS has reached its limit for this month" }[info.pause ?? "owner"]}</p><p className="text-fg-2">{{ owner: deaf ? LISTEN_PAUSE : aiBusy ? `The test paused itself. ${rest} Resume it in a few minutes.` : held ? `${rest} The test won’t start until someone resumes it.` : rest, limit: held ? rest : `${done} of ${plural(all, who.one)} are done. The report itself takes a few more credits.`, credit: `${credit.ask}, then continue. ${rest}`, month: me.staff ? `Raise the limit in Admin, then continue. ${rest}` : `${rest} Continue when climbOS has raised its limit.` }[info.pause ?? "owner"]}</p></div>
      {runs && info.pause === "limit" && done > 0 && <Button disabled={busy} onClick={() => void control("finish")}>{byParts(run) ? "Finish now" : `Finish with ${done}`}</Button>}
      {info.pause === "limit" && !manages(role) ? <p className="text-meta text-fg-2">An owner or admin can let it use more.</p> : runs && <>
      {info.pause === "limit" && <Select label="Add" value={extra} options={[5, 10, 20, 50]} title={(n) => `${(n * 100).toLocaleString("en-US")} more`} onChange={setExtra} className="w-34" />}
      {info.pause === "credit" && credit.buys && <ButtonLink href="/app/settings/credits">Buy credits</ButtonLink>}
      {(info.pause === "credit" || info.pause === "month") && me.staff && <ButtonLink href="/app/admin">Open Admin</ButtonLink>}
      <Button kind="primary" disabled={busy || ending || on !== null} onClick={() => void control("resume", info.pause === "limit" ? Math.max(info.limit, info.charged) + extra * DOLLAR : undefined)}>{on ?? (info.pause === "owner" ? "Resume" : "Continue")}</Button>
      </>}
    </div>
  );
  return (
    <>
      <PageHeader width={WIDE} project={info.host} title={run.setup.subject ? headed(run.setup.subject, info.name) : called(info)} subtitle={stage}>
        {info.cost !== null && !chat && <Tip text="What Anthropic charged so far. Only you see this"><span className="tabular-nums text-fg-2" tabIndex={0}>{money(info.cost)} at Anthropic</span></Tip>}
        {info.pair && togetherName(info.relation) && <ButtonLink icon="arrow-right" href={`/app/compare/${info.pair}`}>{togetherName(info.relation)}</ButtonLink>}
      </PageHeader>
      <div className="relative min-h-0 flex-1 scroll-pb-20 overflow-y-auto">
        {/* Whatever waits for the person comes before the hill. */}
        {(paused || error || forChat) && <div className="px-gutter py-4"><div className={cx("mx-auto flex flex-col gap-3", WIDE)}>{error && <Notice text={error} />}{paused && pausedCard}{forChat && link && <ChatLink app={chat!} link={link} />}</div></div>}
        <LiveHill run={run} info={info} halt={halt} stage={stage ?? ""} picked={picked} onPick={follow} onMore={() => below("live-people")} controls={controls} />
        <div className="p-gutter">
        <div className={cx("mx-auto flex w-full flex-col gap-4 pb-4", WIDE)}>
          {info.detail && visiting ? null : visiting && done < all ? <Meter value={done} total={all} label="Test progress" /> : paused || idle || forChat ? null : <div className="h-1.5 overflow-hidden rounded-full bg-press" role="progressbar" aria-label="Test progress"><div className="slide h-full w-[35%] rounded-full bg-leaf" /></div>}
          <SlowAnswer text={slow} />
          {watch && !forChat && (link ? <ChatLink app={chat!} link={link} /> : <Waiting text={`Checking whether ${chat} is connected…`} />)}
        </div>
        <div className={cx("mx-auto w-full", WIDE)}>{held ? <p className="text-fg-2">{info.side === 2 ? "The people who sign up on the page appear here." : "The people who click the ad appear here."}</p> : info.detail ? <LiveDetail run={run} info={info} picked={picked} onPick={setPicked} /> : <ul id="live-people" className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-3.5">{run.visits.map((v) => <VisitorCard key={v.id} run={info.uuid} test={run} visit={v} />)}</ul>}</div>
        </div>
      </div>
      <Confirm open={asks} title="Stop the test?" text={stopText(run.setup, chat !== null, isMedia(run.setup.subject?.type) && run.visits.every((v) => !v.steps.length))} cancel="Keep testing" onClose={() => setAsks(false)} actions={[{ title: "Stop without a report", danger: true, onClick: () => void control("cancel") }, ...(done ? [{ title: earlyTitle(run.setup, done), onClick: () => void control("finish") }] : [])]} />
    </>
  );
}

const pageLineOf = (s: Step) => (s.part ? `At “${partName(s)}”` : "At the first look");
function VisitorCard({ run, test, visit: v }: { run: string; test: Run; visit: Visit }) {
  const step = v.steps.at(-1), s = v.status, quiet = is(s, "waiting") || is(s, "stopped");
  const state = is(s, "waiting") ? "Waiting" : is(s, "browsing") ? (step ? (step.part !== undefined ? pageLineOf(step) : `Step ${v.steps.length}`) : "Arriving") : is(s, "interview") ? "Answering questions" : is(s, "finished") ? `${step?.part ? "Ended" : "Left"}: ${lower(endTitle(test, v))}` : is(s, "stopped") ? "Stopped" : "Couldn’t finish";
  return (
    <li id={`live-${v.id}`} className={cx("flex scroll-mt-4 flex-col overflow-hidden rounded-card border border-line-2 bg-surface", quiet && "opacity-60")}>
      <div className="grid h-36 place-items-center overflow-hidden border-b border-line bg-surface-2">{step ? <StepPicture run={run} visit={v} step={step} className={v.device === "phone" ? "h-32" : "w-full self-start"} /> : <Badge person={v.persona} size={80} />}</div>
      <div className="flex flex-col gap-1.5 p-3">
        <div className="flex items-center justify-between gap-2"><span className="flex min-w-0 items-center gap-2"><Badge person={v.persona} size={26} /><span className="truncate font-semibold">{v.persona.name}</span></span>{step && <Icon name={moodIcon[step.act.mood]} size={14} label={title("mood", step.act.mood)} className={isNegative(step.act.mood) ? "text-amber" : "text-fg-3"} />}</div>
        <p className="line-clamp-3 min-h-[57px] text-fg-2">{"failed" in s ? (/^Claude/.test(s.failed._0) ? `${whyMissing(v)}.` : s.failed._0) : step ? `“${step.act.comment}”` : v.persona.temperament}</p>
        <div className="flex h-4.5 items-center justify-between gap-2 text-meta tabular-nums text-fg-2"><span className={cx("truncate", is(s, "finished") && isFriction(v.leaveReason) && "text-amber")}>{state}</span>{is(s, "browsing") && <Meter value={v.patienceLeft} className="w-15" label="Patience left" />}</div>
      </div>
    </li>
  );
}

/** A website of the team’s own that kept climbOS out, by a check for robots or by refusing it. One that isn’t theirs is left alone, and a copy never needs to get in. */
export const keptOut = (run: Pick<Run, "setup" | "failure">): boolean => !run.setup.subject && !run.setup.battle && !run.setup.siteAs && !run.setup.polite && !run.setup.copy && !run.setup.signedIn && /check for robots|refused the visit \(error (?:403|429)\)/.test(run.failure ?? "");
export function Unfinished({ run, info, again, testAgain, saveCopy }: { run: Run; info: Stored; again: () => void; testAgain: () => void; saveCopy?: () => void }) {
  const { team, role } = useApp(), done = completed(run).length, { busy, error, act } = useAct(), mac = useMac(), macInfo = useMacInfo(), can = spends(role) && done > 0 && run.site && run.audit && (info.place === "cloud" || mac) && (!chatApp(run.setup.visitorModel) || (mac && info.mine)) && info.status === "interrupted", unread = run.failure === NOBODY_CAME, unclicked = unread || run.failure === NOBODY, unsigned = run.failure === NOBODY_SIGNED, none = unclicked || unsigned;
  const [files, setFiles] = useState(false), canDeleteFiles = useCanDeleteFiles(info), router = useRouter();
  // Its own website kept climbOS out. A visit from this Mac comes from the person's own network, which most stores let in, so that goes first. A key is for whoever runs the site, and only for the address this project is of.
  const { refused } = run, led = refused && bare(refused.host) !== bare(info.host), here = Boolean(refused) && mac && info.place === "cloud" && spends(role), may = Boolean(refused) && !led && manages(role);
  const onMac = () => { testAgain(); draft.now = { ...draft.now, place: "mac" }; }, there = () => { testAgain(); draft.now = { ...draft.now, address: `https://${refused!.host}`, project: undefined }; };
  const helps = refused && `${refusedWords(refused)}${led ? ` This address leads there, so test ${refused.host} itself.` : here ? " A test on this Mac visits from your own network." : ""}${!led && !manages(role) ? " An owner or admin of your team can give climbOS access to it." : ""}`;
  return (
    <>
      <PageHeader project={info.host} title={run.setup.subject ? headed(run.setup.subject, info.name) : called(info)} subtitle={when(info.date)} />
      <FilesGone info={info} />
      <Empty icon={none ? "arrow-pointer" : "circle-exclamation"} title={unclicked ? "Nobody clicked the ad" : unsigned ? "Nobody signed up on the page" : refused ? "The website didn’t let climbOS in" : "This test didn’t finish"} text={unclicked ? `So nobody ${unread ? "got these emails" : "reached this page"}. ${noClicks(null)}` : unsigned ? `So nobody got these emails. ${noSignups(null, null)}` : helps ?? unfinishedText(run, done)}>
        {here && <Button kind="primary" icon="laptop" onClick={onMac}>Test on this Mac</Button>}
        {led && spends(role) && <Button kind="primary" onClick={there}>Test {refused.host}</Button>}
        {may && <Button kind={here ? "secondary" : "primary"} icon="key" onClick={() => router.push(accessHref(info.host, refused!))}>Give climbOS access to this site</Button>}
        {info.pair && togetherName(info.relation) && <ButtonLink icon="arrow-right" href={`/app/compare/${info.pair}`}>{togetherName(info.relation)}</ButtonLink>}
        {spends(role) && !none && <Button onClick={testAgain}>Test again</Button>}
        {saveCopy && mac && macPlaysCopies(macInfo) && spends(role) && !info.pair && !info.watch && keptOut(run) && <Button onClick={saveCopy}>Save a copy and test that…</Button>}
        {canDeleteFiles && <Button onClick={() => setFiles(true)}>Delete files…</Button>}
        {can && <Button kind="primary" disabled={busy} onClick={() => void act(async () => { const old = info.place === "mac" ? macTooOld(info, macPlays(macInfo)) : null; if (old) throw new Problem("mac", old); await call("runs.control", { team, uuid: info.uuid, command: "finish" }); if (info.place === "mac") await playHere(team, info.uuid); again(); refresh("runs.list"); })}>{earlyTitle(run.setup, done)}</Button>}
      </Empty>
      {error && <div className="px-gutter"><Notice text={error} /></div>}
      {files && <DeleteFiles info={info} onClose={() => setFiles(false)} onDone={again} />}
    </>
  );
}
