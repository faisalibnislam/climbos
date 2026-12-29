// A test as both apps store it. The shapes match what Swift's JSONEncoder writes in ClimbOSKit, so a run moves between them unchanged.
import shared from "../shared/engine.json" with { type: "json" };
import { Itself, NAMED_BY_WHAT } from "./itself.ts";

export type Device = "desktop" | "phone";
export type English = "native" | "fluent" | "intermediate" | "basic";
export type Income = "low" | "middle" | "high";
export type Need = "none" | "lowVision" | "colorBlind" | "dyslexia" | "limitedMobility" | "keyboardOnly" | "screenReader";
export type Mode = "blind" | "motivation" | "task";
export type Devices = "mixed" | "desktop" | "phone";
export type Mood = "delighted" | "interested" | "neutral" | "confused" | "frustrated" | "suspicious" | "bored";
export type Action = "click" | "hover" | "type" | "choose" | "scroll_down" | "scroll_up" | "back" | "tab" | "enter" | "escape" | "wait" | "leave" | /** Back to the list of websites, in a battle. */ "list" | /** On to the next part, in a kind that is read, watched or heard part by part. */ "go_on";
export type Leave = "not_leaving" | "satisfied" | "task_done" | "not_for_me" | "confused" | "lost_trust" | "too_expensive" | "bored" | "frustrated" | "too_slow" | "broken" | "bot_check" | "ran_out_of_patience" | /** Said by climbOS when a kind's own clock ended the visit. Nobody can choose it. */ "time_up" | /** Said by climbOS when a visit had lasted as long as this person's visits do and no problem wore them out. Nobody can choose it. */ "seen_enough" | /** Said by climbOS when the owner finished the test while they were still reading. Nobody can choose it. */ "cut_short";
export type Intent = "act_now" | "maybe_later" | "unlikely" | "no";
export type TaskOutcome = "not_applicable" | "completed" | "partly" | "gave_up";
/** Sending, content and rules are an email's own checks; copy, policy and landing are a search ad's; creative and words are a social ad's, a post's, a banner's or a profile's; layout and substance are a document's, a press release's or a job post's; voice is a set of pieces' or a support reply's; language is a translated page's. */
export type CheckArea = "speed" | "design" | "text" | "accessibility" | "forms" | "links" | "mobile" | "search" | "privacy" | "security" | "sending" | "content" | "rules" | "copy" | "policy" | "landing" | "creative" | "words" | "layout" | "substance" | "voice" | "language";
export type CheckResult = "pass" | "warning" | "fail" | "notChecked";
export type Severity = "critical" | "high" | "medium" | "low";
/** Where in what was tested a finding is. */
export type Part = "subject" | "preview" | "sender" | "body" | "headline" | "description" | "address" | "sitelink" | "creative" | "text" | "button" | "bio" | "posts" | "opening" | "slides" | "proof" | "ask" | "summary" | "scope" | "price" | "terms" | "title" | "pay" | "duties" | "requirements" | "company" | "sequence" | "icon" | "screenshots" | "thumbnail" | "answer" | "tone" | "solution" | "experience" | "skills" | "contact";
export type FindingArea = "clarity" | "navigation" | "trust" | "content" | "forms" | "pricing" | "accessibility" | "performance" | "visual";
/** How a team voted on one kind of finding: counts only, never names or text. */
export type Leaning = { area: FindingArea; useful: number; notUseful: number };
export type Effort = "small" | "medium" | "large";
export type RunStatus = "running" | "finished" | "interrupted" | "failed";

/** Traits from 0 to 100. */
export const TRAITS = ["techSkill", "patience", "priceSensitivity", "trustThreshold", "curiosity", "attention", "riskTolerance", "impulsiveness", "reading", "frustrationTolerance"] as const;
export type Trait = (typeof TRAITS)[number];
export const WORK_LEVELS = ["individual", "manager", "director", "executive", "owner"] as const;
export const COMPANY_SIZES = ["1-10", "11-50", "51-200", "201-1000", "1000+"] as const;
/** Their say in what their company buys. */
export const BUYS = ["decides", "influences", "uses", "none"] as const;
export const NETWORKS = ["linkedin", "x", "instagram", "facebook", "tiktok", "youtube", "threads"] as const;
export const INBOXES = ["light", "busy", "overflowing"] as const;
export type Work = { level: (typeof WORK_LEVELS)[number]; industry: string; companySize: (typeof COMPANY_SIZES)[number]; buys: (typeof BUYS)[number] };
export type Media = { networks: (typeof NETWORKS)[number][]; inbox: (typeof INBOXES)[number]; adBlocker: boolean };
/** The kind of place someone lives in, from the largest. */
export const PLACES = ["metropolis", "city", "town", "village"] as const;
export const NETS = ["fast", "patchy", "slow"] as const;
export const SCHOOLING = ["primary", "secondary", "vocational", "degree"] as const;
/** What a test can be about that people's own habits have a say in. */
export const TOPICS = ["food", "faith", "money", "family", "public"] as const;
export type Topic = (typeof TOPICS)[number];
/** `home` goes after "You live in …," such as "with a partner and two children". `faith` and `schooling` only shape who is written: no visitor is ever told them. A habit is told when a test is about its topic, and says what they do, never what group they belong to. */
export type Life = { place: (typeof PLACES)[number]; region: string; home: string; net: (typeof NETS)[number]; schooling: (typeof SCHOOLING)[number]; pays: string[]; speaks?: string[]; faith?: string; habits?: Partial<Record<Topic, string>> };
export type Persona = {
  id: string; name: string; age: number; gender: string; country: string; language: string; english: English; occupation: string; income: Income; temperament: string; device: Device; need: Need;
  /** Their picture, see faces.ts. */
  face?: string;
  /** Their place at work. Told to a reader only when the test's kind asks for it. */
  work?: Work;
  /** Their social networks and inbox. Told to a reader only when the test's kind asks for it. */
  media?: Media;
  /** Where and how they live. People made before 2026-12-24 have none. */
  life?: Life;
} & Record<Trait, number>;

/** How ready people are to buy, order or sign up when they arrive. Missing means a mix. */
export type Ready = "curious" | "mix" | "ready";
export const READY: Ready[] = ["curious", "mix", "ready"];
/** In what order frames of mind repeat down a group, so the same person has the same one in every test. */
const MINDS: Record<Ready, ("ready" | "deciding" | "curious")[]> = { mix: ["deciding", "ready", "curious", "deciding", "deciding"], ready: ["ready", "deciding", "ready", "deciding", "ready"], curious: ["curious", "deciding", "curious", "deciding", "curious"] };
export const mindOf = (n: number, ready: Ready = "mix") => MINDS[ready][n % 5]!;
/** Someone who missed the sound a website played, so nobody wonders why they said nothing of it. */
export const missedSound = (v: Pick<Visit, "soundOff" | "steps">): boolean => !!v.soundOff && v.steps.some((s) => s.sound === "on");

export type Setup = {
  url: string; mode: Mode; task: string; devices: Devices; personas: Persona[]; signedIn: boolean;
  /** Dollars. */
  spendLimit: number; visitorModel: string; reportModel: string; /** Reads the site before the visits. Without one, the report’s model does. */ prepareModel?: string; /** Writes the reasons to visit. Without one, whoever prepares does. */ situationModel?: string; /** Checks the findings. Without one, the report’s model does. */ checkModel?: string; parallelVisitors: number;
  /** Three visitors and a one-page answer. */
  quick?: boolean;
  /** Visitors whose first language isn't English think in it, and get the site in it when the site has one. */
  ownLanguage?: boolean;
  /** Reasons to visit that are written already, by visitor: the other side of a comparison has the same ones. */
  situations?: Record<string, string>;
  /** How ready they are to buy when they arrive. Only for people with a reason to visit. */
  ready?: Ready;
  /** Whose sound is off, by persona id, when that is settled already: a retest sends the same people with the sound they had. Missing: `soundOffIn` decides. */
  soundOff?: string[];
  /** What counts as success in a task: a page or words on one. climbOS then sees for itself who got there. */
  goal?: { page?: string; text?: string };
  /** One thing made harder on purpose, for every visitor. Experimental: such a test gets no grade. */
  condition?: Condition;
  /** The visitor group this test used. Tests of several audiences share a study and differ only here. */
  audience?: { set: string; name: string };
  /** How many pages the site's own checks look at, home page included. Five when missing; at most MOST_PAGES. Past five, robots.txt is respected. */
  pages?: number;
  /** What the test is about when it isn't a website. Missing means a website test. */
  subject?: Subject;
  /** What fills the blanks of a mass email, such as {{first_name}}. */
  fills?: import("./blanks.ts").Fills;
  /** What each person of a panel remembers from its earlier tests, by persona id. */
  remembers?: Record<string, string[]>;
  /** A second group that plays the same test after the first, to see which findings come up again. Kept out of every count. */
  confirm?: { personas: Persona[] };
  /** The site under test is a translation: the language it is in, by its id in `languages`, and the address of the original. */
  translated?: { language: string; from?: string };
  /** The site isn't the team's own: robots.txt is respected from the first page, and a refusal ends the test. */
  polite?: boolean;
  /** Buyers choose between the team's own website and its competitors, or none of them. `url` is then the team's own. */
  battle?: Battle;
  /** Visitors go through a saved copy of the website and not the website itself, see saved.ts. `url` is still the website's own. */
  copy?: CopiedSite;
  /** What the website is to whoever opens it, when that isn't just a website: somebody's portfolio, or a page that raises money. */
  siteAs?: SiteAs;
  /** The report is wanted in another language as well, for somebody who asked for the test on another website: the language's id, who translates it, and whose name the report carries. */
  reportIn?: { language: string; model: string; brand?: { company: string; color: string; website: string; footer: string } | null };
};
/** The saved copy a test is played on: its id in the cloud, when it was made and how many pages it has. `ends`: a task that needs a cart, a checkout, a search or a sign-in counts as done where the copy ends. */
export type CopiedSite = { id: string; at: string; pages: number; ends?: true };
/** One website of a battle. `own` is the team's. Buyers are never told an id or whose it is. */
export type BattleSite = { id: string; name: string; url: string; own: boolean };
export type Battle = { sites: BattleSite[]; goal: string; budget?: string; deadline?: string };
/** A website that no buyer got, and why, in a sentence. It never counts as losing. */
export type NotVisited = { site: string; why: string; /** It could be visited at first, and how many buyers had chosen when it closed. */ after?: number };
/** One reason and the buyers who had it. `site` is null for choosing nothing. */
export type Reason = { site: string | null; text: string; visitors: string[] };
/** What a test can be about. Only some have a kind module so far, see kinds/. */
export type SubjectType = "website" | "page" | "newsletter" | "coldEmail" | "sequence" | "productEmail" | "searchAd" | "socialAd" | "banner" | "adToPage" | "socialPost" | "profile" | "deck" | "proposal" | "onePager" | "pressRelease" | "jobPost" | "appListing" | "youtube" | "aiAnswer" | "brandVoice" | "support" | "campaign" | "prototype" | "story" | "script" | "videoScript" | "article" | "video" | "song" | "spoken" | "audioAd" | "look" | "idea" | "shelf" | "application" | "cv" | "portfolio" | "message" | "speech" | "fundraiser" | "invitation";
/** A website that people come to for one thing, with questions and words of its own. It is played and checked as any website is. */
export type SiteAs = "portfolio" | "fundraiser";
/** An uploaded file. `asset` is its id in the cloud. */
export type SubjectFile = { name: string; mime: string; size: number; asset: string; /** The remote address a fetched picture came from. */ source?: string };
export type Subject = { type: Exclude<SubjectType, "website">; title: string; text?: string; files: SubjectFile[]; link?: string; fields: Record<string, string> };
export type Condition = "slow" | "largeText" | "returning" | "interrupted";
export type Act = { comment: string; mood: Mood; issue: string; action: Action; target: string; x: number; y: number; text: string; count: number; /** The comment in the visitor’s own language. */ own_words?: string; /** What they expect to find or be able to do on a website, said with their first action. Since engine 9. */ expects?: string; leave_reason: Leave; /** Part by part: how much they want to go on, from 1 to 5. */ want?: number; /** Part by part: what they liked in it. */ works?: string; /** Part by part: what they answered to the questions only their kind asks, by name. */ answers?: OwnAnswers };
/** Answers to a kind's own questions, such as what somebody remembers, a price, or what they picked up. */
export type OwnAnswers = Record<string, string | number | string[] | Record<string, string | number | boolean>[]>;
export type Step = {
  index: number; url: string; pageTitle: string; act: Act; screenshot: string; point?: [number, number]; nothingHappened: boolean; stoppedAt?: string; /** The page started or stopped playing sound after this step. Visitors can't hear it, so those with their sound on are told. */ sound?: "on" | "off"; loadSeconds?: number;
  /** Where the page was when they acted: how far down, how tall it is and how much of it their window shows, in the page's own pixels. */
  scrolled?: number; pageHeight?: number; windowHeight?: number;
  /** What a screen reader read out before this step, 1,200 characters at most. */
  heard?: string;
  /** What they pressed can't be reached with the keyboard. A screen reader's click gets there; a keyboard alone doesn't. */
  outOfReach?: boolean;
  /** Like `outOfReach`, but the keyboard does reach something in the same card. Nobody could tell whether that does the same. */
  maybeOutOfReach?: boolean;
  /** What that was, as the screen reader said it: button “Send”. Only with one of the two above. */
  pressed?: string;
  /** In a battle, the id of the website this was on. A page of nobody's, such as a checkout elsewhere, belongs to the one that opened it. Missing on the list. */
  site?: string;
  /** In a battle, the website they pressed on the list when another buyer was still on it. The study keeps to one at a time, so it says nothing about the website. */
  busy?: string;
  /** In a saved copy: what they pressed doesn't answer in it ("control") or leads to a page that isn't in it ("page"), or they stood on the note that says so ("nowhere"). It says nothing about the website. */
  copy?: "control" | "page" | "nowhere";
  /** Which part of the work this was, counted from 1, in a kind that is read, watched or heard part by part. 0 is the first look at it among others. */
  part?: number;
};
export type Interview = {
  purpose: string; could_do: string[]; clarity: number; ease: number; trust: number; would_return: number; intent: Intent; task_outcome: TaskOutcome;
  best: string; worst: string; trust_reason: string; confusing_words: string[]; one_change: string;
  /** Whether they noticed the ad under test. Only kinds that keep what they test to themselves ask (a search ad, a social ad or post, a banner, a job post, an app listing, a video, an AI answer), and older tests didn't. */
  noticed?: boolean;
  /** Whose ad it was, as they still had it in their head. Only an audio ad asks, before anything else. Empty when no name stuck. */
  brand?: string;
  /** Only a website asks these three, since engine 9. Whether they are the kind of person it is for, what would keep them from buying, signing up or getting in touch, and whether it was what they expected at first. */
  for_them?: boolean; objections?: { what: string; page: string }[]; kept_promise?: KeptPromise;
};
export type KeptPromise = { answer: "kept" | "partly" | "broken" | "never_checked"; different: string; page: string };
type None = Record<string, never>;
export type VisitStatus = { waiting: None } | { browsing: None } | { interview: None } | { finished: None } | { stopped: None } | { failed: { _0: string } };
export type Visit = { id: string; persona: Persona; device: Device; situation: string; status: VisitStatus; /** They browsed with their sound off, so a website that played any didn't bother them. Since engine 8. */ soundOff?: boolean; steps: Step[]; leaveReason: Leave; interview?: Interview; patienceLeft: number; /** How many steps it took to reach what counts as success. 0 is the first screen. */ reachedAt?: number; /** In a feed and on a job site, whether the tested post was ever on their screen. Missing when that wasn't looked at. */ onScreen?: boolean; /** At the first look, whether they would have picked the tested one among the others. Missing when there was none. */ picked?: boolean;
  /** In a battle, the id of the website they chose, or null for none of them. `almost` is the one that came closest, `better` what others did better, and `unseen` says that they never opened the one they chose. */
  chose?: { site: string | null; why: string; almost?: string; better?: { site: string; what: string }[]; unseen?: true };
  /** In a combined report of several audiences: whose visit this was. Never stored. */ audience?: string };

export type Site = { name: string; purpose: string; audience: string; features: { name: string; primary: boolean }[]; /** Of a work read, watched or heard part by part: what it is about as a whole, as far as anybody got, and its points with the part each comes in. The report compares people with this. `purpose` and `features` rest on the opening, because `purpose` is told to people before they start. */ whole?: WorkKey; /** What it is about, asked only when someone in the test has habits for it. */ topics?: Topic[] };
export type WorkKey = { purpose: string; features: { name: string; primary: boolean; part: number }[] };
export type Check = { id: string; area: CheckArea; title: string; result: CheckResult; detail: string; examples: string[]; /** 0 for checks that are shown but never graded. */ weight: number;
  /** Where a failed check was seen: the page, a CSS selector for the element and its HTML. Older reports have none. */ places?: Place[] };
export type Place = { page: string; selector: string; snippet: string };
/** One page's speed in the test's browser. Null means the browser didn't report it (Safari's engine has no layout-shift figures). */
export type PageSpeed = { url: string; device: Device; load: number | null; fcp: number | null; lcp: number | null; cls: number | null };
/** What gives people a reason to trust a site, and where it was seen. An empty page means it wasn't found. */
export type TrustSign = { id: "contact" | "company" | "prices" | "returns" | "reviews"; page: string; example: string };
export type AuditPage = { url: string; title: string; text: string; loadSeconds: number; /** In a battle, the website whose first page this is. */ site?: string };
/** One accessibility rule a website breaks: the WCAG criteria it belongs to, how often it is broken, and where. */
export type AccessRule = { id: string; help: string; impact: string; criteria: string[]; places: number; pages: number; examples: Place[] };
/** A link that leads nowhere: where to, what its button says, and in how many places it is. */
export type DeadLink = { url: string; status: number; text: string; count: number };
export type Audit = { pages: AuditPage[]; checks: Check[]; trust?: TrustSign[]; /** Speed per page on desktop and phone. Older reports have none. */ speed?: PageSpeed[]; /** The accessibility rules it breaks. Older reports have none. */ access?: AccessRule[]; /** The rules couldn't be tried on this website, which isn't the same as a report from before they were kept. */ accessMissed?: boolean; /** Links that lead nowhere, the most met first. Reports from before December 28, 2026 only count them. */ dead?: DeadLink[]; /** Of a saved copy: how many checks were left out because they need the live website. */ leftOut?: number; /** In a battle, the websites that couldn't be visited. */ notVisited?: NotVisited[] };
export type Finding = {
  id: string; title: string; area: FindingArea; /** Every area it was found in, when several audiences' findings were joined. */ areas?: FindingArea[]; severity: Severity; detail: string; recommendation: string; effort: Effort; visitors: string[]; evidence: { visitor: string; step: number; /** The sentence of theirs that shows it, word for word, from that part or from what they said after. Only for what is read, watched or heard part by part. */ words?: string; /** One sentence of the work at that part, word for word. Only for what is read, watched or heard part by part. */ quote?: string; /** What was seen or heard there, as climbOS's own description has it. Never the work's words. */ on?: string }[];
  /** A second look at the screens this finding names: do they show it? */
  shown?: "yes" | "partly" | "no"; shownWhy?: string;
  /** The problem this is, across tests of the same site, and the dates of the tests that saw it before. */
  problem?: string; before?: string[];
  /** The measured check that failed for the same reason. When it passes, the problem is gone. */
  check?: string;
  /** How many finished visits hit it and how many of those couldn't go on, which set its severity, and what the report's writer rated it. Older reports have none. */
  measured?: { hit: number; stopped: number; writer: Severity };
  /** The part of an email, an ad, a post or a profile it is in. */
  part?: Part;
  /** 2 when other people in the same test saw it again. */
  seen?: 1 | 2;
};
export type Analysis = {
  headline: string; summary: string; understood: string[]; features: { name: string; primary: boolean; visitors: string[]; /** The part of a work it first comes in, so nobody who stopped before counts as having missed it. */ part?: number }[]; findings: Finding[];
  strengths: { title: string; detail: string; visitors: string[] }[]; groupNotes: string[]; earlier: { title: string; stillPresent: boolean }[]; checkWithPeople: string[];
  /** Findings whose own screens didn’t show the problem. Kept, so nobody has to wonder what was left out. */
  unsure?: Finding[];
  /** Of a saved copy: how many findings were left out because only the copy caused them. */
  leftOut?: number;
  /** In a battle, why people chose each website or none, and what each did better, as the writer grouped it. */
  battle?: { reasons: Reason[]; better: Reason[] };
  /** Of a website, what stops people as the writer grouped it. Who said what is counted from the visits, see objections.ts. Older reports have none. */
  stops?: Stops;
};
/** `said` names each thing by who said it and its place among theirs, from 0. `was` is what the same reason was called in the test before, `study` what only the study caused, and `foundAt` the step at which someone found that it wasn't as expected. */
export type Stops = { wants: "buying" | "signing up" | "getting in touch" | "going further"; groups: { what: string; said: { visitor: string; n: number }[]; was?: string }[]; study?: { visitor: string; n: number }[]; foundAt?: { visitor: string; step: number }[] };
/** What an AI assistant was asked by one person and answered, with the pages it named, how often it searched, when, and which model it was. */
export type Asked = { question: string; answer: string; sources: { host: string; title: string }[]; searches: number; at: string; model: string };
/** Why a website of the team's own didn't let climbOS in, for whoever can change that: its address, whether it is a Shopify store, and the address of the owner's key that climbOS had for it. Never the key itself. */
export type Refusal = { host: string; shop?: true; key?: string };
export type Run = {
  id: string; date: string; setup: Setup; status: RunStatus; failure?: string; /** Beside `failure`, when the website kept climbOS out. */ refused?: Refusal; site?: Site; audit?: Audit; visits: Visit[]; analysis?: Analysis; previousRun?: string;
  /** Dollars this test cost whoever pays for it: Anthropic's price on an own key, credit otherwise. */
  spent: number;
  /** The person asked for the report now. Kept with the test, so a restart doesn't send the visitors out again. Gone when the test is over. */
  ending?: true;
  /** The last answer from Claude that is stored while others are still to come: the report, drafted, checked against the screens, or with the second group's own findings. Another host goes on from there and doesn't pay for it again. Gone when the test is over. */
  reached?: "drafted" | "checked" | "second";
  /** What played this test, so two tests can be told apart by more than their results. */
  engine?: { version: number; prompts: string; models: Record<string, string> };
  /** The second group's visits (C01…) and its own findings. Kept here rather than in `visits`, so every count, grade and group is the first group's. `failed` says why the two couldn't be compared. */
  confirm?: { visits: Visit[]; findings: Finding[]; failed?: string };
  /** What was read, watched or heard part by part: how long it is, what its parts are called, one still of each and how loud it was measured to be, from 0 to 1. Never its text, which is deleted long before the report. */
  work?: { unit: "seconds" | "words"; length: number; parts: { title: string; from: number; to: number; still?: string; loud?: number }[]; /** Its words were refused, so visitors only read what it is about. The report says so. */ wordless?: true; /** It has no sound at all, which the report says in place of how it was heard. */ soundless?: true };
  /** In a test of AI answers, what each person was answered, by visit id. */
  answers?: Record<string, Asked>;
};

export const text = shared;

type Title = { id: string; title: string };
export const title = (kind: keyof typeof shared.titles, id: string) => (shared.titles[kind] as Title[]).find((t) => t.id === id)?.title ?? id;
export const ids = <T extends string>(kind: keyof typeof shared.titles) => (shared.titles[kind] as Title[]).map((t) => t.id as T);

export const viewport = (d: Device) => (d === "desktop" ? { width: 1280, height: 800 } : { width: 390, height: 844 });
/** Pixels per point in the pictures Claude sees. Phone pages need more to stay readable. */
export const imageScale = (d: Device) => (d === "desktop" ? 1 : 1.5);

export const ageBand = (p: Persona) => (p.age < 30 ? "18–29" : p.age < 45 ? "30–44" : p.age < 60 ? "45–59" : "60+");
const band = (v: number) => (v < 40 ? "Low" : v < 70 ? "Medium" : "High");
export const skillBand = (p: Persona) => band(p.techSkill);
export const patienceBand = (p: Persona) => band(p.patience);
export const about = (p: Persona) => `${p.age}, ${p.occupation}, ${p.country}`;

const FRICTION: Leave[] = ["confused", "frustrated", "too_slow", "broken", "ran_out_of_patience"];
/** Left because the site was hard to use, as opposed to simply not wanting it. */
export const isFriction = (l: Leave) => FRICTION.includes(l);
/** Someone who left right after the copy let them down, for a reason that is no more than that. */
export const leftOverCopy = (v: Pick<Visit, "leaveReason"> & Partial<Pick<Visit, "steps">>): boolean => {
  const at = v.steps?.findLastIndex((s) => s.copy) ?? -1;
  return at >= 0 && (["broken", "too_slow"].includes(v.leaveReason) || at >= v.steps!.length - 3);
};
/** Left over a problem, for every count and grade. Since engine 6 a site that loses someone's trust has a problem too. Older reports keep their numbers. Who gets bored by a story, a film or a song was put off by it as surely as by a broken page. Whom only a saved copy let down has no problem with the website. */
export const overProblem = (run: Pick<Run, "engine">, v: Pick<Visit, "leaveReason"> & Partial<Pick<Visit, "steps">>) => !leftOverCopy(v) && (isFriction(v.leaveReason) || (v.leaveReason === "lost_trust" && madeSince(run, 6)) || (v.leaveReason === "bored" && Boolean(v.steps?.some((s) => s.part))));

export const is = (s: VisitStatus, kind: "waiting" | "browsing" | "interview" | "finished" | "stopped" | "failed") => kind in s;
export const isComplete = (v: Visit) => "finished" in v.status && v.interview != null;
export const completed = (r: Run) => r.visits.filter(isComplete);
/**
 * A second-group visit as a finished report keeps it: who, how it went and the interview, with only each step's short fields.
 * The report counts these visits and never quotes them, and the run's body has to stay under the cloud's size limit.
 */
export function slimVisit(v: Visit): Visit {
  return { ...v, steps: v.steps.map(({ heard: _heard, pressed: _pressed, ...s }) => { const { own_words: _, works: _works, answers: _answers, ...act } = s.act; return { ...s, act: { ...act, comment: "", issue: "", target: "", text: "" } }; }) };
}
/** True for a report made by this version of the engine or a later one. Older reports have no version. */
export const madeSince = (r: Pick<Run, "engine">, version: number) => (r.engine?.version ?? 0) >= version;
export const hostOf = (url: string) => new URL(url).hostname.replace(/^www\./, "");
/** What a report calls what was tested: a website's host, or a page's title, or what a work without one is, such as “Short story”. A page is played on the scene's address, which nobody should see. */
export const nameOf = (run: Pick<Run, "setup">) => (run.setup.subject ? run.setup.subject.title.trim() || (NAMED_BY_WHAT.includes(run.setup.subject.type) ? Itself(run.setup.subject.type, run.setup.subject.fields.form) : "Untitled page") : hostOf(run.setup.url));
/** What a report is headed with: the name somebody typed, or else what the AI took it to be called. */
export const headName = (run: Pick<Run, "setup" | "site">) => run.setup.subject?.title.trim() || run.site?.name || nameOf(run);
/** The address a report shows beside that name: the website's, the link a page came from, or none. */
export const addressOf = (run: Pick<Run, "setup">) => (run.setup.subject ? (run.setup.subject.link ?? "") : run.setup.url);
export const pagesSeen = (v: Visit) => new Set(v.steps.filter((s) => s.copy !== "nowhere").map((s) => s.url.split("#")[0])).size;

/** True when this visitor thinks in a language other than English in this test. */
export const speaksOwn = (s: Setup, p: Persona) => s.ownLanguage === true && p.english !== "native" && !/^english$/i.test(p.language.trim());
/** Three people who differ in how well they know technology, for a quick check. */
export function quickPeople(all: Persona[]): Persona[] {
  if (all.length <= 3) return all;
  const by = [...all].sort((a, b) => a.techSkill - b.techSkill || (a.id < b.id ? -1 : 1));
  return [0.15, 0.5, 0.85].map((at) => by[Math.floor(at * (by.length - 1))]!);
}

export const deviceFor = (s: Setup, p: Persona): Device => (s.devices === "mixed" ? p.device : s.devices);
/** climbOS's own machine let a visit down, such as by being too busy. The visit is played again; the thing under test had no part in it. */
export class OwnFault extends Error {}
export const newVisit = (id: string, persona: Persona, device: Device): Visit => ({ id, persona, device, situation: "", status: { waiting: {} }, steps: [], leaveReason: "not_leaving", patienceLeft: 100 });
export function newRun(id: string, setup: Setup, date = new Date()): Run {
  return {
    id, date: date.toISOString().replace(/\.\d+Z$/, "Z"), setup, status: "running", spent: 0,
    visits: everyVisit(setup),
  };
}
/** One visit per visitor of the test, in order: the stored ones, and a fresh one for whoever hasn't been stored yet. */
export function everyVisit(setup: Setup, stored: Iterable<Visit> = []): Visit[] {
  const known = new Map([...stored].map((v) => [v.id, v]));
  return setup.personas.map((p, n) => { const id = `V${String(n + 1).padStart(2, "0")}`; return known.get(id) ?? newVisit(id, p, deviceFor(setup, p)); });
}

/** Turns what someone typed into a web address. Plain host names get https, or http on this computer. */
export function webAddress(typed: string): string | null {
  const t = typed.trim();
  if (!t || t.includes(" ")) return null;
  const lower = t.toLowerCase(), local = ["localhost", "127.0.0.1", "[::1]"].some((h) => lower.startsWith(h));
  const full = /^https?:\/\//.test(lower) ? t : (local ? "http://" : "https://") + t;
  try {
    const u = new URL(full), host = u.hostname;
    return (u.protocol === "http:" || u.protocol === "https:") && !u.username && (host.includes(".") || host === "localhost" || host.includes(":")) ? full : null;
  } catch { return null; }
}
/** Addresses only the person's own computer can reach. The runner's proxy makes the real check, on the resolved address. */
export function isPrivate(url: string) {
  const h = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  return h === "localhost" || /\.(localhost|local|internal|home|lan|test)$/.test(h) || h.startsWith("[") || /^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(h);
}
