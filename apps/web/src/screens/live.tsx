"use client";
// A running test, step by step: one visitor on the stage, everyone else in the roster.
import { useEffect, useMemo, useState } from "react";
import { byParts, completed, countedIn, endTitle, is, isComplete, isFriction, kindOf, onPlace, siteOf, overProblem, reportWords, stepDid, stepPage, title, viewport, type Act, type Run, type Setup, type SubjectType, type Visit } from "@climbos/engine";
import { wordsOf } from "@/lib/test-types";
import { lower, plural } from "@/lib/format";
import { cx, Icon, type IconName, Meter } from "@/ui/kit";
import { choseSaid } from "./report-battle";
import { isNegative, moodIcon, StepPicture, type Stored } from "./test";
import { Badge } from "./visitors";

/** What the visitor did, in a few words. */
export function did(a: Act, /** Leaving, in the kind’s words. */ left = "Left the website") {
  const t = a.target ? `“${a.target}”` : "";
  switch (a.action) {
    case "click": return t ? `Clicked ${t}` : "Clicked";
    case "hover": return t ? `Pointed at ${t}` : "Looked around";
    case "type": return `Typed “${a.text}”${t ? ` into ${t}` : ""}`;
    case "choose": return `Chose “${a.text}”${t ? ` in ${t}` : ""}`;
    case "scroll_down": return "Scrolled down";
    case "scroll_up": return "Scrolled up";
    case "back": return "Went back";
    case "tab": return "Pressed Tab";
    case "enter": return "Pressed Enter";
    case "escape": return "Pressed Escape";
    case "wait": return "Waited for the page";
    case "leave": return left;
    case "list": return "Went back to the list";
    case "go_on": return "Went on";
  }
}
/** What a step was. At a first look among others it is what they would have picked. */
const doneAt = (v: Visit, s: Visit["steps"][number], left: string) => (s.part === 0 ? stepDid(v, s) : did(s.act, left));
/** Which step it is. In a work met part by part, the part. */
const stepName = (s: Visit["steps"][number], n: number) => (s.part ? `Part ${s.part}` : s.part === 0 ? "First look" : `Step ${n}`);
const ACTION_ICON: Partial<Record<Act["action"], IconName>> = { click: "arrow-pointer", hover: "eye", type: "envelope", choose: "check", back: "chevron-left", leave: "arrow-right-from-bracket" };

/** What the screen calls the steps and counts of each type of test. `doing` finishes "still …". */
const EMAIL_WORDS = { steps: ["Reading the email", "Reasons to read", "In the inbox"], seen: "Screens seen", now: "In the inbox now", arriving: "Opening the inbox.", left: "Left the inbox", doing: "reading" };
const FEED_WORDS = { steps: ["Checking the post", "Reasons to scroll", "In the feed"], seen: "Screens seen", now: "In the feed now", arriving: "Opening the feed.", left: "Left the feed", doing: "scrolling" };
const WEBSITE_WORDS = { steps: ["Reading the website", "Reasons to visit", "Visiting"], seen: "Pages seen", now: "Browsing now", arriving: "Arriving at the website.", left: "Left the website", doing: "browsing" };
export const LIVE_WORDS: Partial<Record<SubjectType, typeof WEBSITE_WORDS>> = {
  website: WEBSITE_WORDS,
  page: { steps: ["Reading the page", "Reasons to read", "Reading"], seen: "Screens seen", now: "Reading now", arriving: "Opening the page.", left: "Left the page", doing: "reading" },
  newsletter: EMAIL_WORDS, coldEmail: EMAIL_WORDS, productEmail: EMAIL_WORDS,
  pressRelease: { ...EMAIL_WORDS, steps: ["Reading the press release", ...EMAIL_WORDS.steps.slice(1)] },
  sequence: { ...EMAIL_WORDS, steps: ["Reading the emails", ...EMAIL_WORDS.steps.slice(1)] },
  searchAd: { steps: ["Checking the ad", "Reasons to search", "Searching"], seen: "Pages seen", now: "Searching now", arriving: "Opening the results page.", left: "Left the results page", doing: "searching" },
  socialAd: { ...FEED_WORDS, steps: ["Checking the ad", ...FEED_WORDS.steps.slice(1)] },
  socialPost: FEED_WORDS,
  banner: { steps: ["Checking the banners", "Reasons to read", "On the article"], seen: "Pages seen", now: "Reading now", arriving: "Opening the article.", left: "Left the article", doing: "reading" },
  profile: { steps: ["Checking the profile", "Reasons to look", "On the profile"], seen: "Pages seen", now: "On the profile now", arriving: "Opening the profile.", left: "Left the profile", doing: "looking around" },
  prototype: { steps: ["Checking the prototype", "Reasons to try it", "Trying it"], seen: "Screens seen", now: "Trying it now", arriving: "Opening the prototype.", left: "Left the prototype", doing: "trying it" },
  deck: { steps: ["Reading the deck", "Reasons to read", "Going through it"], seen: "Slides seen", now: "Reading now", arriving: "Opening the deck.", left: "Left the deck", doing: "reading" },
  proposal: { steps: ["Reading the proposal", "Reasons to read", "Going through it"], seen: "Pages seen", now: "Reading now", arriving: "Opening the proposal.", left: "Left the proposal", doing: "reading" },
  onePager: { steps: ["Reading the one-pager", "Reasons to read", "Skimming it"], seen: "Pages seen", now: "Reading now", arriving: "Opening the one-pager.", left: "Left the one-pager", doing: "reading" },
  jobPost: { steps: ["Reading the job post", "Reasons to look", "On the job site"], seen: "Pages seen", now: "On the job site now", arriving: "Opening the job site.", left: "Left the job site", doing: "looking" },
  appListing: { steps: ["Checking the listing", "Reasons to look", "In the app store"], seen: "Screens seen", now: "In the app store now", arriving: "Opening the app store.", left: "Left the app store", doing: "looking around" },
  youtube: { steps: ["Checking the video", "Reasons to watch", "In the video app"], seen: "Screens seen", now: "In the video app now", arriving: "Opening the video app.", left: "Left the video app", doing: "looking around" },
  aiAnswer: { steps: ["Getting ready to ask", "Writing the questions", "Reading the answers"], seen: "Answers seen", now: "Reading now", arriving: "Opening the assistant.", left: "Left the assistant", doing: "reading" },
  brandVoice: { steps: ["Reading the pieces", "Reasons to read", "Reading them side by side"], seen: "Pages seen", now: "Reading now", arriving: "Opening the first piece.", left: "Left the page", doing: "reading" },
  look: { steps: ["Getting it ready", "Who is on their way", "Looking"], seen: "Questions asked", now: "Answering now", arriving: "On their way.", left: "Done", doing: "looking" },
  idea: { steps: ["Getting it ready", "Who is asked", "Asking"], seen: "Questions asked", now: "Answering now", arriving: "Sitting down.", left: "Done", doing: "answering" },
  shelf: { steps: ["Getting it ready", "Who is shopping", "Choosing"], seen: "Questions asked", now: "Choosing now", arriving: "Walking up to it.", left: "Done", doing: "choosing" },
  application: { ...EMAIL_WORDS, steps: ["Reading the application", ...EMAIL_WORDS.steps.slice(1)] },
  cv: { steps: ["Reading the CV", "Reasons to read", "Going through it"], seen: "Pages seen", now: "Reading now", arriving: "Opening the CV.", left: "Left the CV", doing: "reading" },
  portfolio: { steps: ["Looking at the portfolio", "Reasons to look", "Looking around"], seen: "Pages seen", now: "Looking around now", arriving: "Opening the portfolio.", left: "Left the site", doing: "looking around" },
  message: { steps: ["Reading the message", "Who gets it", "Reading it"], seen: "Screens seen", now: "Reading now", arriving: "Getting the message.", left: "Left the message", doing: "reading" },
  invitation: { steps: ["Reading the invitation", "Who is invited", "Reading it"], seen: "Screens seen", now: "Reading now", arriving: "Getting the invitation.", left: "Left the inbox", doing: "reading" },
  fundraiser: { steps: ["Reading the fundraiser", "Who comes across it", "Reading it"], seen: "Screens seen", now: "Reading now", arriving: "Opening the fundraiser.", left: "Left the fundraiser", doing: "reading" },
  support: { steps: ["Reading the replies", "What they had asked", "Reading the reply"], seen: "Replies seen", now: "Reading now", arriving: "Opening the reply.", left: "Left the support reply", doing: "reading" },
};
/** Buyers who compare several websites, starting from a list of them. */
const BATTLE_WORDS: typeof WEBSITE_WORDS = { steps: ["Opening the websites", "Getting the lists ready", "Choosing"], seen: "Websites opened", now: "Comparing now", arriving: "Reading the list.", left: "Stopped looking", doing: "comparing" };
/** What is read, watched or heard part by part, whatever it is. */
function partWords(setup: Pick<Setup, "subject">): typeof WEBSITE_WORDS {
  const { thing, doing } = reportWords({ setup: setup as Setup, visits: [] } as unknown as Run), verb = { reading: "read", watching: "watch", listening: "listen" }[doing], Doing = `${doing[0]!.toUpperCase()}${doing.slice(1)}`;
  return { steps: [/* A song is heard and a film is seen. */ `Getting the ${thing} ready`, `Reasons to ${verb}`, Doing], seen: `Parts ${{ reading: "read", watching: "seen", listening: "heard" }[doing]}`, now: `${Doing} now`, arriving: `Starting the ${thing}.`, left: "Stopped here", doing };
}
export const liveWords = (setup: Pick<Setup, "subject" | "battle" | "siteAs">) => setup.battle ? BATTLE_WORDS : LIVE_WORDS[setup.siteAs ?? setup.subject?.type ?? "website"] ?? (byParts({ setup: setup as Setup }) ? partWords(setup) : WEBSITE_WORDS);
/** What the runner says it is doing. Its fixed texts are a website's, so a test of something else puts them in its own words. */
export function stageOf(setup: Pick<Setup, "subject" | "battle">, stage: string | null): string | null {
  if (!(setup.subject || setup.battle) || !stage) return stage;
  const w = liveWords(setup), first = w.steps[0]!;
  return ({ "Checking the site": first, "Reading the site": first, "Visitors are browsing": `${wordsOf(setup).Many} are ${w.doing}` } as Record<string, string>)[stage] ?? stage;
}
/** Why a test has no report, and how many of its people finished. */
export function unfinishedText(run: Run, done: number): string {
  const who = wordsOf(run.setup), why = run.failure ?? (done ? "It was stopped before the report was written." : `It was stopped before any ${who.one} finished.`);
  return done ? `${why} ${done} of ${plural(run.visits.length, who.one, who.many)} finished.` : why;
}
/** The group that plays the test again to check the findings. It is shown on its own and never counted with the first. */
const secondOf = (run: Run): Visit[] => run.confirm?.visits ?? [];
function phaseOf(run: Run) {
  const v = run.visits, done = completed(run).length;
  if (!run.site) return 0;
  if (v.every((x) => is(x.status, "waiting"))) return 1;
  // The second group visits after the first is done.
  if (done === v.length) return secondOf(run).some((x) => is(x.status, "browsing") || is(x.status, "waiting")) ? 2 : 4;
  if (v.some((x) => is(x.status, "browsing") || is(x.status, "waiting"))) return 2;
  return 3;
}

export function LiveDetail({ run, info, picked = null, onPick: setPicked = () => {} }: { run: Run; info: Stored; /** Who to watch, chosen here or on the hill. Null follows whoever is active. */ picked?: string | null; onPick?: (id: string | null) => void }) {
  const [followed, setFollowed] = useState<string | null>(null);
  const second = secondOf(run), everyone = [...run.visits, ...second], browsing = everyone.filter((v) => is(v.status, "browsing"));
  // Follows someone who is browsing; when they finish, moves on to the next.
  useEffect(() => {
    const now = everyone.find((v) => v.id === followed);
    if (!now || !is(now.status, "browsing")) setFollowed(browsing.sort((a, b) => b.steps.length - a.steps.length)[0]?.id ?? everyone.find((v) => v.steps.length)?.id ?? run.visits[0]?.id ?? null);
  }, [run, followed, browsing, everyone]);
  const watched = everyone.find((v) => v.id === (picked ?? followed)) ?? run.visits[0];
  const pick = (id: string) => setPicked(id === followed ? null : id);
  return (
    <div className="flex flex-col gap-4">
      <Phases run={run} info={info} />
      <Counters run={run} />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div id="live-stage" className="flex min-w-0 scroll-mt-4 flex-col gap-4">
          {watched && <Stage run={info.uuid} called={(s) => onPlace(run, s) ?? stepPage(run, s)} words={liveWords(run.setup)} visit={watched} following={!picked} onFollow={() => setPicked(null)} />}
          <Impressions run={run} onPick={setPicked} />
        </div>
        <div id="live-people" className="flex min-w-0 scroll-mt-4 flex-col gap-4 lg:sticky lg:top-0 lg:max-h-[calc(100dvh-200px)]">
          {second.length > 0 && <Roster run={run} visits={second} name="Second group" watched={watched?.id} onPick={pick} />}
          <Roster run={run} visits={run.visits} name={wordsOf(run.setup).Many} watched={watched?.id} onPick={pick} />
        </div>
      </div>
    </div>
  );
}

function Phases({ run, info }: { run: Run; info: Stored }) {
  const at = phaseOf(run), phases = [...liveWords(run.setup).steps, "Answering questions", "Writing the report"], done = completed(run).length, all = run.visits.length, [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(t); }, []);
  const left = at === 2 && done > 0 && done < all ? Math.max(1, Math.round((((now - info.date) / done) * (all - done)) / 60_000)) : null;
  return (
    <ol aria-label="How far the test is" className="grid grid-cols-5 gap-1.5">
      {phases.map((p, n) => (
        <li key={p} aria-current={n === at ? "step" : undefined} className="flex min-w-0 flex-col gap-1.5">
          <div className={cx("h-1.5 overflow-hidden rounded-full", n < at ? "bg-leaf" : "bg-press")}>{n === at && <div className="slide h-full w-[35%] rounded-full bg-leaf" />}</div>
          <span className={cx("text-meta leading-tight text-balance @max-[340px]/page:text-[11px]", n === at ? "font-medium text-fg" : "text-fg-2")}>{n < at && <Icon name="check" size={10} className="mr-1 inline text-sage" />}<span>{p}</span>{n === at && left !== null ? ` · about ${plural(left, "minute")} left` : ""}</span>
        </li>
      ))}
    </ol>
  );
}

export function Counters({ run }: { run: Run }) {
  const steps = run.visits.flatMap((v) => v.steps), done = completed(run), w = liveWords(run.setup);
  const parts = byParts(run), /* Nobody leaves over a problem where people only answer, nor where a buyer who gives up gives up on several websites. */ counted = countedIn(run) !== null || run.setup.battle !== undefined, stats: [string, number, IconName][] = [
    [w.seen, parts ? Math.max(0, ...steps.map((s) => s.part ?? 0)) : run.setup.battle ? new Set(steps.flatMap((s) => siteOf(s, run.setup) ?? [])).size : new Set(steps.map((s) => s.url.split("#")[0])).size, parts ? "file-lines" : "globe"],
    ...(parts ? [] : [["Clicks and typing", steps.filter((s) => ["click", "type", "choose"].includes(s.act.action)).length, "arrow-pointer"] as [string, number, IconName]]),
    [w.now, run.visits.filter((v) => is(v.status, "browsing")).length, "users"],
    ...(counted ? [] : [[parts ? "Put off by something" : "Left over a problem", done.filter((v) => overProblem(run, v)).length, "triangle-exclamation"] as [string, number, IconName]]),
    ["Done", done.length, "circle-check"],
  ];
  return (
    <dl className={cx("grid grid-cols-2 gap-2.5", run.setup.battle || (parts && !counted) ? "@xl/page:grid-cols-4" : counted ? "sm:grid-cols-3" : "sm:grid-cols-3 lg:grid-cols-5")}>
      {stats.map(([k, n, icon]) => (
        // Each name comes before its figure, straight in the list, so a screen reader pairs them. The figure is drawn on top.
        <div key={k} className="relative flex min-w-0 flex-col-reverse justify-center rounded-card border border-line-2 bg-surface py-2.5 pr-3.5 pl-10">
          <dt className="text-meta leading-tight text-fg-2">{k}<Icon name={icon} size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-fg-3" /></dt>
          <dd key={n} className="rise text-section-title tabular-nums">{n}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Stage({ run, called, words, visit: v, following, onFollow }: { run: string; /** What the page of a step is called. */ called: (step: Visit["steps"][number]) => string; words: typeof WEBSITE_WORDS; visit: Visit; following: boolean; onFollow: () => void }) {
  const step = v.steps.at(-1), size = viewport(v.device), phone = v.device === "phone" && step?.part === undefined;
  return (
    <section aria-label={`Watching ${v.persona.name}`} className="@container/card overflow-hidden rounded-panel border border-line-2 bg-surface">
      <header className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
        <Badge person={v.persona} size={36} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2"><span className="truncate font-semibold">{v.persona.name}</span>{is(v.status, "browsing") && <span className="flex items-center gap-1.5 text-meta text-sage"><span className="breathe size-1.5 rounded-full bg-leaf" />Live</span>}</div>
          <div className="truncate text-meta text-fg-2">{v.persona.age}, {lower(v.persona.occupation)}, {v.persona.country}{step?.part === undefined && ` · ${phone ? "Phone" : "Desktop"}`}</div>
        </div>
        {is(v.status, "browsing") && !words.seen.startsWith("Questions") && <Meter value={v.patienceLeft} className="w-12 @min-[340px]/card:w-24" label="Patience left" />}
        {!following && <button type="button" onClick={onFollow} className="rounded-control border border-line-2 px-2.5 py-1 text-meta hover:bg-hover">Follow whoever is active</button>}
      </header>
      <div className={cx("grid gap-0", step && "@min-[440px]/card:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]")}>
        {step ? (
          <div className="relative grid place-items-center border-b border-line bg-surface-2 p-3 @min-[440px]/card:border-r @min-[440px]/card:border-b-0">
            <div className={cx("relative overflow-hidden rounded-control shadow-sm", phone ? "w-[220px]" : "w-full")}>
              <StepPicture run={run} visit={v} step={step} point={false} className="w-full" />
              {step.point && (
                <span aria-hidden className="pointer-events-none absolute transition-[left,top] duration-700 ease-out" style={{ left: `${(step.point[0] / size.width) * 100}%`, top: `${(step.point[1] / size.height) * 100}%` }}>
                  <span key={`r${step.index}`} className="ripple absolute -left-4 -top-4 size-8 rounded-full bg-[#ff3b30]/40" />
                  <span className="absolute -left-2 -top-2 block size-4 rounded-full border-2 border-white bg-[#ff3b30] shadow-[0_1px_4px_rgb(0_0_0/0.35)]" />
                </span>
              )}
            </div>
            {(step.part === undefined || step.screenshot) && <div className="mt-2 w-full truncate text-center text-meta text-fg-2">{called(step)}</div>}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3 p-8 text-center">
            <Badge person={v.persona} size={88} />
            <p className="max-w-[460px] text-pretty text-fg-2">{is(v.status, "waiting") ? "Waiting for a turn." : words.arriving} {v.situation}</p>
          </div>
        )}
        {step && (
          <div className="flex min-w-0 flex-col">
            <div key={step.index} className="rise flex flex-col gap-2 border-b border-line p-4">
              <div className="flex items-center gap-2 text-meta text-fg-2"><Icon name={ACTION_ICON[step.act.action] ?? "arrow-right"} size={12} />{words.seen.startsWith("Questions") ? called(step) : <>{stepName(step, v.steps.length)} · {doneAt(v, step, words.left)}</>}</div>
              <p className="relative rounded-card bg-hover/70 px-3.5 py-2.5 text-pretty">“{step.act.comment}”</p>
              <div className={cx("flex items-center gap-1.5 text-meta", isNegative(step.act.mood) ? "text-amber" : "text-fg-2")}><Icon name={moodIcon[step.act.mood]} size={12} /><span className="shrink-0">Feels {lower(title("mood", step.act.mood))}</span>{step.act.issue && <span className="truncate text-amber"> · {step.act.issue}</span>}</div>
            </div>
            <ol aria-label="Earlier steps" tabIndex={0} className="max-h-[300px] min-h-0 flex-1 overflow-y-auto px-4 py-2">
              {v.steps.slice(0, -1).reverse().map((s) => (
                <li key={s.index} className="flex gap-2.5 py-1.5 text-meta">
                  <span className="w-5 shrink-0 text-right tabular-nums text-fg-2">{s.part === 0 ? "" : s.part ?? s.index + 1}</span>
                  <div className="min-w-0 break-words"><div className="font-medium">{s.part ? called(s) : doneAt(v, s, words.left)}</div><div className="text-fg-2">{s.act.comment}</div></div>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    </section>
  );
}

function Roster({ run, visits, name, watched, onPick }: { run: Run; visits: Visit[]; name: string; watched?: string; onPick: (id: string) => void }) {
  const order = (v: Visit) => (is(v.status, "browsing") ? 0 : is(v.status, "interview") ? 1 : is(v.status, "waiting") ? 3 : 2);
  const list = useMemo(() => [...visits].sort((a, b) => order(a) - order(b)), [visits]), words = liveWords(run.setup);
  return (
    <section aria-label={name} className={cx("flex flex-col overflow-hidden rounded-panel border border-line-2 bg-surface", visits === run.visits ? "min-h-0" : "shrink-0")}>
      <h2 className="border-b border-line px-4 py-3 text-section-title">{name} <span className="font-normal text-fg-2 tabular-nums">{visits.filter(isComplete).length} of {visits.length} done</span></h2>
      <ul className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {list.map((v) => {
          const s = v.status, step = v.steps.at(-1), on = v.id === watched;
          const state = is(s, "waiting") ? "Waiting" : is(s, "browsing") ? (step ? (step.part ? stepPage(run, step) : `${onPlace(run, step) ?? stepName(step, v.steps.length)} · ${doneAt(v, step, words.left)}`) : "Arriving") : is(s, "interview") ? "Answering questions" : is(s, "finished") ? choseSaid(run, v) ?? (countedIn(run) ? "Done" : `${byParts(run) ? "Ended" : "Left"}: ${lower(endTitle(run, v))}`) : is(s, "stopped") ? "Stopped" : "Couldn’t finish";
          return (
            <li key={v.id}>
              <button type="button" aria-current={on || undefined} onClick={() => onPick(v.id)} className={cx("flex w-full items-center gap-2.5 rounded-control px-2.5 py-2 text-left", on ? "bg-lime-soft/50" : "hover:bg-hover")}>
                <span className="relative shrink-0"><Badge person={v.persona} size={30} />{is(s, "browsing") && <span className="breathe absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-surface bg-leaf" />}{is(s, "finished") && <span className={cx("absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-surface", isFriction(v.leaveReason) ? "bg-amber" : "bg-sage")} />}</span>
                <span className="min-w-0 flex-1"><span className="block truncate font-medium">{v.persona.name}</span><span className={cx("block truncate text-meta", is(s, "finished") && isFriction(v.leaveReason) ? "text-amber" : "text-fg-2")}>{state}</span></span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** What stood out so far: the latest strong reaction from each visitor. */
function Impressions({ run, onPick }: { run: Run; onPick: (id: string) => void }) {
  const said = run.visits.flatMap((v) => {
    const s = [...v.steps].reverse().find((x) => x.act.issue || isNegative(x.act.mood) || x.act.mood === "delighted");
    return s ? [{ v, s }] : [];
  }).slice(-6).reverse();
  if (!said.length) return null;
  return (
    <section aria-label="First impressions" className="flex flex-col gap-2">
      <h2 className="text-section-title">First impressions so far</h2>
      <ul className="grid gap-2.5 sm:grid-cols-2">
        {said.map(({ v, s }) => (
          <li key={`${v.id}${s.index}`} className="rise">
            <button type="button" onClick={() => onPick(v.id)} className="flex h-full w-full gap-3 rounded-card border border-line-2 bg-surface p-3 text-left hover:border-line-3">
              <Badge person={v.persona} size={28} />
              <span className="min-w-0"><span className="line-clamp-3 text-pretty">“{s.act.comment}”</span><span className={cx("mt-1 flex items-center gap-1.5 text-meta", isNegative(s.act.mood) ? "text-amber" : "text-sage")}><Icon name={moodIcon[s.act.mood]} size={11} />{v.persona.name}{s.act.issue ? ` · ${s.act.issue}` : ""}</span></span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
