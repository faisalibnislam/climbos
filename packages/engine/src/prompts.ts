// What each visitor is told. Behaviour traits lead, and gender and income are never mentioned. The wording is tested against ClimbOSKit's.
import { text, type Condition, type Device, type Media, type Life, type Persona, type Setup, type Step, type Topic, type Work } from "./types.ts";
import { busyNow, chooseNow, decided, hadEnough, neverOpened, nothingRead, notListed, onYourList, searchOver } from "./battle.ts";
import { kindOf, type Kind } from "./kinds/index.ts";
import { aCopy, copyRules, missedInCopy, NO_ANSWER_HERE, NOT_IN_COPY } from "./saved.ts";
import { asksSaid } from "./objections.ts";

const level = (value: number, words: string[]) => words[Math.min(words.length - 1, Math.floor((Math.max(0, value) * words.length) / 101))]!;

/** The habits that depend on what is tested. A kind without its own words gets a website's. */
export type Says = { technology: string[]; trust: string[]; /** How they weigh a price, where the money isn't their own. */ price?: string[]; /** What they are looking at, such as "this site". */ it: string; /** Their media habits, where naming networks would say too much. Without it, their networks, inbox and ad blocker. */ media?: (m: Media) => string; /** How they read, pay attention, look around and take risks, where there are no buttons to press. */ reading?: string[]; attention?: string[]; curiosity?: string[]; risk?: string[] };
const site: Says = {
  technology: ["You find websites hard and don't know many common symbols, such as a three-line menu icon.", "You manage familiar sites, but unusual layouts and jargon slow you down.", "You use websites every day without trouble.", "You know how sites are built and try shortcuts and hidden menus."],
  trust: ["You trust sites easily.", "You trust a site that looks decent.", "You want signs that a company is real before you trust it.", "You are suspicious until a site proves itself."],
  it: "this site",
};
/** What a kind of test is told about a person, beyond who they are. */
export type Want = "work" | "media";

/** For a visitor who thinks in their own language: how they read, and what goes in `own_words`. Nothing else they are told changes. */
export const thinking = (p: Persona, kind?: Pick<Kind, "says">) => `\n- Thinking: you think in ${p.language} and read it as easily as anyone who grew up with it. When ${(kind?.says ?? site).it} can be read in ${p.language}, you would rather have that. In own_words, write what you mutter in ${p.language}, the way you'd really say it. In comment, put the same thing in plain English.`;

const sizes: Record<Work["companySize"], string> = { "1-10": "1 to 10", "11-50": "11 to 50", "51-200": "51 to 200", "201-1000": "201 to 1,000", "1000+": "more than 1,000" };
const buying: Record<Work["buys"], string> = { decides: "You decide what your company buys.", influences: "You have a say in what your company buys.", uses: "You use what your company buys, but others choose it.", none: "You have no part in what your company buys." };
const roles: Record<Work["level"], string> = { individual: "an employee", manager: "a manager", director: "a director", executive: "an executive", owner: "" };
const networks: Record<Media["networks"][number], string> = { linkedin: "LinkedIn", x: "X", instagram: "Instagram", facebook: "Facebook", tiktok: "TikTok", youtube: "YouTube", threads: "Threads" };
const inboxes: Record<Media["inbox"], string> = { light: "You get few emails and read most of them.", busy: "Your inbox is busy, so you skim it.", overflowing: "Your inbox is overflowing, and most emails go unread." };
const list = (words: string[]) => (words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words[0] ?? "");
const workLine = (w: Work) => `- Work: ${w.level === "owner" ? `You own a business in ${w.industry} with ${sizes[w.companySize]} people.` : `You work as ${roles[w.level]} in ${w.industry}, at a company of ${sizes[w.companySize]} people.`} ${buying[w.buys]}`;
const mediaLine = (m: Media) => `- Media: ${m.networks.length ? `You use ${list(m.networks.map((n) => networks[n]))}.` : "You don't use social networks."} ${inboxes[m.inbox]} ${m.adBlocker ? "You use an ad blocker, so you see few ads." : "You don't block ads."}`;

/** Kinds of test where it matters where people live and how they pay. How they get online isn't told: every page loads at the study's own speed, so someone told of a slow connection would only blame the website for it. */
const HOME = new Set(["website", "page", "prototype", "appListing", "productEmail", "searchAd", "look", "idea", "shelf"]);
const places: Record<Life["place"], string> = { metropolis: "a very large city", city: "a city", town: "a small town", village: "a village" };
const either = (words: string[]) => (words.length > 1 ? `${words.slice(0, -1).join(", ")} or ${words.at(-1)}` : words[0] ?? "");
const homeLine = (l: Life) => `- Home: You live in ${l.region}${/^an? /.test(l.region) ? "" : `, in ${places[l.place]}`}, ${l.home}.${l.pays.length ? ` Online, you pay with ${either(l.pays)}.` : ""}${l.speaks?.length ? ` You also speak ${list(l.speaks)}.` : ""}`;
const topicTitles: Record<Topic, string> = { food: "Food", faith: "Observance", money: "Money", family: "Family", public: "Public life" };

/** Who a visitor is and how they behave. Where they live comes only in a kind of test where it matters, and a habit only when the test is about its topic. Work and media lines come only when the kind of test `wants` them and the person has them. */
export function person(p: Persona, device: Device, wants: readonly Want[] = [], kind?: Pick<Kind, "says"> & { type?: string }, topics: readonly Topic[] = []): string {
  const says = kind?.says ?? site;
  const lines = [
    `You are ${p.name}, ${p.age}, from ${p.country}. You work as: ${p.occupation}. ${p.temperament}`, "", "How you behave",
    "- Technology: " + level(p.techSkill, says.technology),
    "- Reading: " + level(p.reading, says.reading ?? ["You read headlines and buttons only.", "You skim, and read a paragraph only when it matters.", "You read a fair amount before deciding.", "You read carefully, small print included."]),
    "- Attention: " + level(p.attention, says.attention ?? ["You are easily distracted and forget what you saw a screen ago.", "Your attention drifts after a few screens.", "You stay focused for a while.", "You stay focused and remember details."]),
    "- Curiosity: " + level(p.curiosity, says.curiosity ?? ["You look only at what you need.", "You look around a little.", "You click things that look interesting.", "You like to poke into everything."]),
    "- Trust: " + level(p.trustThreshold, says.trust),
    "- Risk: " + level(p.riskTolerance, says.risk ?? ["You avoid anything you're unsure about.", "You are careful.", "You'll try things.", "You click first and think later."]),
    "- Impulse: " + level(p.impulsiveness, ["You never decide on the spot.", "You usually think it over.", "You sometimes act on a whim.", "You act at once when something appeals."]),
    "- Price: " + level(p.priceSensitivity, says.price ?? ["Price hardly matters to you.", "You notice price.", "You look for the price early and compare.", "Anything that isn't free or cheap needs a very good reason."]),
    "- Frustration: " + level(p.frustrationTolerance, ["Small annoyances make you leave.", "You put up with one or two problems.", "You try again when something fails.", "You stay calm and keep trying."]),
  ];
  if (p.work && wants.includes("work")) lines.push(workLine(p.work));
  if (p.media && wants.includes("media")) lines.push(says.media ? `- Media: ${says.media(p.media)}` : mediaLine(p.media));
  if (p.life && kind?.type && HOME.has(kind.type)) lines.push(homeLine(p.life));
  for (const t of topics) { const habit = p.life?.habits?.[t]; if (habit) lines.push(`- ${topicTitles[t]}: ${habit}`); }
  if (p.english === "fluent") lines.push(`- Language: ${p.language} is your first language. Your English is fluent, though wordplay and local references can pass you by.`);
  if (p.english === "intermediate") lines.push(`- Language: ${p.language} is your first language. You follow plain English, but idioms, jargon and long sentences lose you.`);
  if (p.english === "basic") lines.push(`- Language: ${p.language} is your first language. You know common English words only. You skip what you don't understand${p.need === "screenReader" ? "." : " and lean on pictures, numbers and familiar icons."}`);
  const need = {
    none: "", lowVision: "- Sight: your vision is poor, so the page is zoomed to 150%. Small or pale text is unreadable to you.",
    colorBlind: "- Sight: you are red-green colour blind. The picture already shows colours the way you see them.",
    dyslexia: "- Reading: you have dyslexia. Dense paragraphs, italics and tight lines are tiring, and you skip them.",
    limitedMobility: "- Hands: your hands are unsteady. Clicks sometimes land beside the target, and small targets are hard.",
    keyboardOnly: "- Keyboard: you don't use a mouse. Move with the tab action (count says how many times), press with enter, close with escape, and scroll. The click and hover actions don't work for you. You can tell where you are only if the page shows it.",
    screenReader: "- Sight: you are blind and use a screen reader. You never see the page. You are told what the screen reader reads out, as a numbered list, and you act on those numbers. You can't know what a picture shows unless it has a description.",
  }[p.need];
  if (need) lines.push(need);
  lines.push("", device === "phone" ? (p.need === "screenReader" ? "You are on your phone, with its screen reader on." : "You are on your phone, tapping with a thumb.") : "You are on a laptop.");
  return lines.join("\n");
}

export function opening(s: Setup, situation: string): string {
  if (s.mode === "blind") return "You've just landed on a website. Nobody told you what it is or what it does. Look at it the way you normally would, for as long as you'd care to.";
  if (s.mode === "motivation") return `Your situation: ${situation}\n\nYou've just opened this website. Decide for yourself whether it's worth your time.`;
  return `You've just opened this website because you want to do this: ${s.task}\n\nGo about it your own way. Give up if you normally would. When you've done it, leave with the reason task_done.`;
}

/** Trial conditions: one thing made harder for everyone. `told` is for the visitor. */
export const conditions: Record<Condition, { title: string; /** Before and after the test, for the owner. */ plans: string; says: string; told: string }> = {
  slow: { title: "Slow connection", plans: "Every visitor is told that each page takes four seconds longer to load than it does.", says: "Every visitor was told that each page took four seconds longer to load than it did.", told: "Your connection is slow today." },
  largeText: { title: "Large text", plans: "Text is shown at 150% of its size, and nothing else is.", says: "Text was shown at 150% of its size, and nothing else was.", told: "Your device is set to show larger text." },
  returning: { title: "Coming back", plans: "Visitors were here about a week ago and remember what the site is for, but not where things are.", says: "Visitors had been here about a week before and remembered what the site is for, but not where things are.", told: "You looked around this site about a week ago and have come back." },
  interrupted: { title: "Interrupted", plans: "Every visitor is called away for a few minutes after their third action.", says: "Every visitor was called away for a few minutes after their third action.", told: "" },
};
export const SLOWER = 4, CALLED_AWAY_AFTER = 3;
export const calledAway = "Your phone rang and you were away for a few minutes. You're back, and this is the screen you left.";
/** What a trial condition adds to the opening. Nothing without one, so an ordinary test reads as it always did. */
export const circumstance = (s: Setup, purpose?: string) => (s.condition && conditions[s.condition].told ? `\n\n${conditions[s.condition].told}${s.condition === "returning" && purpose ? ` You remember what it is for: ${purpose}` : ""}` : "");

export const over = (reason: string) =>
  `${reason} The visit is over. Now use the interview tool once and answer as the same person, from what they actually saw. Rate what they found, not what they hope comes later. The middle of each scale is a normal answer, and more than that has to be earned.`;

/** Said again before the questions: by then people forget that the study stopped a button, and call it a fault that nothing came after it. */
export const stoppedByStudy = (buttons: string[]) => {
  const names = [...new Set(buttons)].map((b) => `“${b}”`), all = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  return all ? `\n\nThe study itself stopped ${all}, so nothing was sent and you never saw what comes after. Leave that out of your answers and ratings: it says nothing about what you were looking at. What you still hadn't found out by then does count.` : "";
};

/** Said to someone who left because a check for robots stopped them: it stopped the study's browser, and a person would mostly have gone through. */
export const stoppedByRobots = "\n\nA check for robots stopped the study's browser, and a person would rarely meet it. Leave that out of your answers and ratings, and judge only what you saw before it.";

export const study = text.study;

/** Goes up when the engine changes in a way that can change results. 1 is WebGrade's own. */
export const ENGINE_VERSION = 10;
/** Who the mark is made with. Fixed, so new people in the groups never change the mark of words that stayed the same. */
const SAMPLE: Persona = { id: "builtin-01", name: "Maya Thompson", age: 22, gender: "Woman", country: "United States", language: "English", english: "native", occupation: "university student", income: "low", temperament: "Impatient and always comparing prices. Skims, and closes tabs without a second thought.", attention: 30, curiosity: 62, device: "phone", face: "08250", frustrationTolerance: 35, impulsiveness: 68, media: {"adBlocker": true, "inbox": "busy", "networks": ["instagram", "tiktok", "youtube"]}, need: "none", patience: 30, priceSensitivity: 88, reading: 25, riskTolerance: 55, techSkill: 78, trustThreshold: 45 };
/** A short name for the exact words visitors and the report are given. It changes when any of them do. Each kind marks its own words. */
export function promptsMark(setup?: Setup): string {
  const everyone = SAMPLE, kind = kindOf(setup ?? {}), blind = { mode: "blind" } as Setup;
  const busy: Persona = { ...everyone, work: { level: "director", industry: "retail", companySize: "51-200", buys: "decides" }, media: { networks: ["linkedin", "x"], inbox: "busy", adBlocker: true } };
  const words = kind.type === "website" && !kind.choose
    ? JSON.stringify([kind.study, kind.act, kind.interview, person(everyone, "desktop"), thinking(everyone), kind.opening(blind, ""), over(""), ...asksSaid(),
      // What only a visitor of a saved copy is told, and whoever writes its report. Its day and its pages change no word.
      ...(setup?.copy ? [aCopy(setup.copy), NO_ANSWER_HERE, NOT_IN_COPY, missedInCopy({ steps: [{ copy: "page" } as Step] }), copyRules(setup)] : [])])
    : JSON.stringify([kind.study, kind.act, kind.interview, person(busy, "desktop", kind.wants, kind), thinking(everyone, kind), kind.opening(kind.choose ? { ...blind, battle: { sites: [], goal: "Example", budget: "Example", deadline: "Example" } } : blind, ""), over(""),
      // What a buyer is told on the way to their choice.
      ...(kind.choose ? [kind.choose, onYourList, busyNow, nothingRead, hadEnough(true), hadEnough(false), searchOver, chooseNow, neverOpened("Example"), notListed("Example"), decided] : []),
      // Only a kind with closing words of its own marks them, so the others keep their mark. What was tested is a fixed one, with the names each kind reads: the mark names the words, not the test.
      // What people answer a part with, and what they are asked at the first look. Only what is met part by part has them, so the others keep their mark.
      ...(kind.reads ? [kind.reads.turn, kind.reads.first ?? "", ...(kind.reads.turns ? [kind.reads.turns] : []), ...(kind.reads.notes ? [kind.reads.notes] : []), ...(kind.reads.off ? [kind.reads.off] : [])] : []),
      ...(kind.closing ? [kind.place ?? kind.noun, kind.closing({ type: "searchAd", title: "Example", files: [], fields: { business: "Example", name: "Example", company: "Example", brand: "example.com", fromName: "Example" } })] : [])]);
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let n = 0; n < words.length; n++) { const c = words.charCodeAt(n); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}
