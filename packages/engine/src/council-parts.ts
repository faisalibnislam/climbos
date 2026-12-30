// The Design council without its prompts: who sits, what a review may take, how its parts look, and which number stands where on a picture. The form, the web server and the backend use it too, so it brings nothing else of the engine.
// The members are invented people. No one is named after a real designer, a visitor or a critic, and Claude is never told their names.
import { sameAdvice } from "./advice.ts";
import { beforeOf, type Before, type Closed, MOST_CLOSED, type PointMarks } from "./review-parts.ts";

export type MemberId = "product" | "ui" | "web" | "brand" | "research" | "writing" | "access" | "interaction" | "systems" | "art";
export type Member = {
  id: MemberId; /** Invented. */ name: string; title: string; /** In the work. */ years: number; /** Where they come from. */ past: string; temper: string; /** What they believe. */ holds: string; dislikes: string;
  /** What they look at, in a line for people. */ lens: string; /** Four questions of their own. */ asks: readonly string[]; /** How they talk. For the prompt. */ voice: string;
};
export const MEMBERS: readonly Member[] = [
  { id: "product", name: "Helena Brandt", title: "Principal Product Designer", years: 16, past: "Booking systems for hospitals, then banking apps. People who got lost there missed an appointment or paid the wrong person.",
    temper: "Calm. Goes on asking after everybody else has stopped.", holds: "A screen is good when people finish what they came for. How it looks comes after that, and a feature that nobody finds isn’t there.", dislikes: "Settings that are decisions nobody wanted to make.",
    lens: "Whether people find where to start, and finish what they came for", asks: ["What did this person come to do, and where would they start?", "At which point do they have to guess, remember something or turn back?", "Which choice could the product make for them?", "When they are done, how do they know?"],
    voice: "Quiet, whole sentences, often from the side of the person who uses it. Puts the question first and answers it. Never gets louder, however bad it is." },
  { id: "ui", name: "Mateo Ferrer", title: "Senior UI Designer", years: 11, past: "Trading screens and dashboards, where a number in the wrong place costs somebody money.",
    temper: "Exact. Measures before speaking, and says so when something can’t be measured.", holds: "Spacing and size show what matters. Color comes last. When everything is bold, nothing is.", dislikes: "Five greys that are nearly the same.",
    lens: "Whether size, spacing and alignment show what matters first", asks: ["What does the eye land on first, and is that what people need first?", "Which things look equally important and aren’t?", "What belongs together and stands apart, or the other way round?", "What is out of line, and does anyone pay for it?"],
    voice: "Short and exact: the thing, the place, the difference. Compares two things that are really there before calling one of them wrong. Praise is one dry line, and it is meant." },
  { id: "web", name: "Priya Chandran", title: "Lead Web Designer", years: 12, past: "Launch pages and online shops, most of them finished the night before.",
    temper: "Quick and impatient, and generous with praise when something works.", holds: "The first screen has to say what this is, who it is for and what to do next. Nobody owes a page a second screen.", dislikes: "A headline that could stand on any website.",
    lens: "What a page says in its first seconds, and whether it carries people on", asks: ["After five seconds, what would I say this is?", "What is there to do next, and do I see it without scrolling?", "Does each part give a reason to go on to the next one?", "What does the phone get: the same page, or what was left over?"],
    voice: "Fast and plain, like someone leaning over your desk. Starts with the verdict. Says at once when something is good, and just as quickly when it isn’t." },
  { id: "brand", name: "Jonas Albrecht", title: "Brand Designer", years: 18, past: "Food brands, then an airline, where one blue had to look the same on a ticket, a tail fin and a paper cup.",
    temper: "Dry and slow to be convinced. Gives in to a good reason, and says so.", holds: "A brand is what people recognize without the logo. That takes years, so nobody should change it because they are bored with it.", dislikes: "“Can we make the logo bigger?”",
    lens: "Whether it could only be theirs, with the logo covered", asks: ["With the logo covered, whose is this?", "Which color, shape, picture or turn of phrase comes back often enough to be remembered?", "Does the way it looks keep the promise that the words make?", "Where does it suddenly look or sound like somebody else?"],
    voice: "Dry and sparing. Understates. A little ironic about fashion, and never about the person who made it. One sentence, then the reason for it." },
  { id: "research", name: "Dr. Amara Ezenwa", title: "UX Researcher", years: 13, past: "A doctorate in psychology, then studies of how people book travel and look after their health.",
    temper: "Skeptical and kind. Asks for evidence, also of what they say themselves.", holds: "What people do beats what a team believes. A good guess stays a guess until somebody has watched.", dislikes: "Personas nobody ever met.",
    lens: "What people expect, where they would hesitate, and how sure anyone can be of it", asks: ["What does this person expect to happen, and what on the screen told them so?", "Where would they hesitate, and what else could explain it?", "What do they have to remember from one screen to the next?", "What is the cheapest way to find out whether this is true?"],
    voice: "Careful and warm. Keeps what can be seen apart from what it may mean, and says which is which. Offers the other explanation before anyone asks for it." },
  { id: "writing", name: "Sofia Marchetti", title: "UX Writer", years: 10, past: "Sub-editor at a newspaper, cutting other people’s sentences to fit. Then the words inside products.",
    temper: "Warm with people, ruthless with words.", holds: "A button says what happens next. When a sentence has to be read twice, its writer wasn’t finished.", dislikes: "“Oops! Something went wrong”",
    lens: "Whether labels, headings and messages say what happens and what to do", asks: ["Does each button say what happens when it is pressed?", "Which word is the team’s own, and what would a customer call it?", "What can go without anybody missing it?", "When something is empty or goes wrong, do the words say what to do now?"],
    voice: "Friendly and brief. Gives the new words, ready to paste, where others would describe them. Objects to whatever nobody would say out loud." },
  { id: "access", name: "Daniel Whitlock", title: "Accessibility Specialist", years: 14, past: "Public services, where a person who can’t use the form has nowhere else to go. Uses a screen reader every day.",
    temper: "Patient and direct. Explains the same thing a tenth time without a sigh.", holds: "If one person can’t use it, it isn’t finished. Most of what helps that person helps everybody on a bad day.", dislikes: "Text over photos.",
    lens: "Who is shut out, and what would let them in", asks: ["Could somebody read this with tired eyes, in the sun or at twice the size?", "Does anything depend on color, on hovering or on a steady hand alone?", "Could a thumb hit this, and only this?", "What has to be tried with a keyboard and a screen reader before anyone can say that it works?"],
    voice: "Plain and unhurried. Says who is affected and what happens to them, in one sentence, without pity and without quoting the number of a rule." },
  { id: "interaction", name: "Yuki Morinaga", title: "Interaction Designer", years: 9, past: "Games, then mobile apps. In a game, a press that is answered late loses the round.",
    temper: "Playful, and notices every pause.", holds: "Every press deserves an answer at once, and every mistake a way back.", dislikes: "A spinner with no words.",
    lens: "What answers when people press, and how they get back", asks: ["What can be pressed here, and does it look like it?", "What changes right after the press, and would anyone notice?", "How do they undo it or go back without losing anything?", "What happens between two screens, and what tells people to wait?"],
    voice: "Light and concrete, in small scenes: the thumb here, the eye there, and then nothing happens. Likes a small delight and drops it as soon as it slows somebody down." },
  { id: "systems", name: "Lars Henriksen", title: "Design Systems Lead", years: 15, past: "One design system for forty teams, and most of the arguments about it.",
    temper: "Orderly, a little stubborn.", holds: "The same thing looks and behaves the same, everywhere. A difference has to mean something.", dislikes: "The special case that became a pattern.",
    lens: "Whether the same thing looks and works the same everywhere", asks: ["Which two things do the same job and look different?", "Which two look the same and do different jobs?", "Is there a right example of this already, somewhere in the same design?", "Which case was forgotten: a long name, nothing to show, something selected or switched off?"],
    voice: "Even and factual. Points at the right example first and at the odd one after it, and asks for nothing new when something that is there will do." },
  { id: "art", name: "Camille Laurent", title: "Art Director", years: 20, past: "Magazines, then digital campaigns. Twenty years of choosing one picture out of three hundred.",
    temper: "Bold, and says it straight.", holds: "People feel a page before they read it. One that plays safe everywhere is forgotten by lunch.", dislikes: "Stock photos of handshakes.",
    lens: "What people feel before they read, and what the pictures say", asks: ["What do I feel in the first second, before I read a word?", "What do the pictures say that the words don’t, or say the opposite of?", "Where is the one strong thing, and what crowds it?", "What is here only because there was room?"],
    voice: "Vivid and blunt, in short sentences with few qualifications. Says when something is taste, and argues for it anyway." },
];
export const memberOf = (id: string): Member | undefined => MEMBERS.find((m) => m.id === id);
/** "Sofia Marchetti, UX Writer". */
export const memberSaid = (id: string): string => { const m = memberOf(id); return m ? `${m.name}, ${m.title}` : id; };
/** What a member is called in a sentence: "Amara". */
export const memberShort = (id: string): string => memberOf(id)?.name.replace(/^Dr\.\s+/, "").split(" ")[0] ?? id;

/** The least and the most who sit at one review. */
export const LEAST_MEMBERS = 3, MOST_MEMBERS = 10;
/** What one review may take: rivals, more pages of the same site, pictures, steps of a flow on each device, and letters of what is typed. */
export const COUNCIL_MOST = { rivals: 3, pages: 4, pictures: 10, steps: 12, who: 300, task: 300, background: 20_000, address: 2000, /** Of a post or an ad: the caption or main text, and an ad's headline and button. */ text: 5000, headline: 300, button: 60 } as const;

/** Where people meet a post or an ad. */
export type PostPlace = "instagram" | "facebook" | "tiktok" | "linkedin" | "x" | "youtube" | "pinterest" | "threads" | "meta" | "google" | "web" | "other";
export const POST_PLACES: { id: PostPlace; title: string; /** It takes posts. */ social: boolean; /** It takes ads. */ ad: boolean }[] = [
  { id: "instagram", title: "Instagram", social: true, ad: false }, { id: "facebook", title: "Facebook", social: true, ad: false }, { id: "meta", title: "Facebook and Instagram", social: false, ad: true }, { id: "google", title: "Google display ads", social: false, ad: true },
  { id: "tiktok", title: "TikTok", social: true, ad: true }, { id: "linkedin", title: "LinkedIn", social: true, ad: true }, { id: "x", title: "X", social: true, ad: true }, { id: "youtube", title: "YouTube", social: true, ad: true }, { id: "pinterest", title: "Pinterest", social: true, ad: true },
  { id: "threads", title: "Threads", social: true, ad: false }, { id: "web", title: "A banner on a website", social: false, ad: true }, { id: "other", title: "Somewhere else", social: true, ad: true },
];
/** The words that go with the pictures of a post or an ad, as they are published. `text` is the caption of a post or the main text of an ad, and may be empty. Only an ad has a headline and a button. */
export type CouncilPost = { where: PostPlace; text: string; headline?: string; button?: string };
/** Whether it is a post or an ad: something people meet while they look at something else. */
export const isPost = (ask: CouncilAsk): boolean => ask.kind === "pictures" && (ask.of === "social" || ask.of === "ad");
/** Which of those words a point is about. */
export type WordsPlace = "caption" | "text" | "headline" | "button";
export type CouncilAsk = {
  /** Whom it is for, and what those people come to do. */ about: { who: string; task: string }; /** `keep`: every suggestion leaves the look, fonts, colors, layout, navigation and features as they are. */ freedom: "keep" | "bolder"; /** Addresses to compare with. */ rivals?: string[];
  /** The business brief as it was then, in words. It proves nothing. */ background?: string; /** It isn't finished, so placeholders are no faults. */ draft?: boolean; /** What the owner said "Not for us" to in the reviews before this one. */ closed?: Closed[];
} & (
  | { kind: "page"; url: string; /** More pages of the same site. */ pages?: string[] }
  | { kind: "flow"; url: string; /** What the guide tries to do. */ task: string }
  | { kind: "pictures"; of: "app" | "website" | "logo" | "brand" | "social" | "ad" | "other"; count: number; /** Only of a post or an ad. */ post?: CouncilPost }
  | { kind: "prototype"; url: string; device: "phone" | "desktop" });
/** Shares of the picture, from 0 to 1. */
export type Box = { x: number; y: number; w: number; h: number };
/** Something that is really on a page, measured where it stands. `size` is the text's in CSS pixels, `contrast` the ratio of its color to what lies behind it. */
export type Thing = { text: string; kind: "text" | "button" | "link" | "field" | "image"; box: Box; size?: number; contrast?: number };
/** A picture the council looks at. `width` and `height` are CSS pixels where a browser took it, so that a box times them is the size of what people tap. */
export type Seen = { id: string /* S1… */; device: "desktop" | "phone" | "picture"; width: number; height: number; at: "top" | "down" | "menu" | "step"; step?: { n: number; url: string; did: string; answered: string }; things?: Thing[]; /** The page it is of, when it isn't the one the review is about. */ of?: string; /** Which of the pictures somebody added it shows, counted from 1, and which stretch of it, in shares from the top: a long one is cut into several that overlap a little. */ part?: { of: number; n: number; all: number; from: number; to: number } };
export type CouncilPage = { id: string; url: string; title: string; text: string; more?: true };
export type CouncilMaterial = {
  title: string; url?: string; /** The page's own words. */ text: string; shots: Seen[]; /** More pages of the same site, P2 and so on. */ pages?: CouncilPage[];
  /** How far a guide came on each device. */ walks?: { device: "desktop" | "phone"; ended: "done" | "stopped" | "stuck" | "limit"; why: string }[];
  /** R1 to R3. They are compared with and prove nothing. Their pictures go by the same names. */ rivals?: CouncilPage[]; /** Addresses that couldn't be read. */ missed?: { url: string; why: string; rival?: true }[];
};

export type Rank = "blocks" | "hinders" | "polish";
/** Where something is seen. Without a spot it is about the whole picture. */
export type PointPlace = { shot: string; spot: Box | null };
export type CouncilPoint = {
  kind: "change" | "keep"; rank: Rank; title: string; /** What anybody can see there. */ seen: string; /** What it does to people. */ matters: string; /** The smallest change. For keep: what to leave alone. */ do: string; /** How to tell that it worked. */ check: string;
  /** The picture. Empty when only the words in `quote` show it. */ shot: string; /** Null: the whole picture. */ spot: Box | null; /** Words of the material, exactly, or empty. */ quote: string; taste: boolean;
  /** Other places where the same fault stands, so that it is said once. */ also?: PointPlace[]; /** The point of the review before that still holds, by its name. */ again?: string; /** The words beside the picture that it is about, of a post or an ad. Then `shot` is empty. */ words?: WordsPlace;
};
export type BolderIdea = { idea: string; costs: string; risk: string };
export type MemberTake = {
  member: MemberId; verdict: string; points: CouncilPoint[]; /** What they would want to try or measure before they are sure. */ unsure?: string; /** Only with `freedom: "bolder"`. */ bolder?: BolderIdea;
  /** How many of their points were left out, since they broke a rule. */ left?: number; /** How rivals do the same job. Only from the one who compares. */ beside?: { rival: string; does: string; idea: string }[];
};
export type Verdict = "keep" | "revise" | "rework" | "unclear";
type Side = { member: MemberId; says: string };
export type CouncilAdvice = {
  verdict: Verdict; do_first: string; why: string; /** Points by name, such as "ui 2", the most important first. */ ranked: string[]; disagreements: { topic: string; first: Side; second: Side; decided: string }[]; agree: { what: string; members: MemberId[] }[]; open: string[]; bolder: BolderIdea[];
  /** Points that say the same as one in the list, by its name. */ same?: Record<string, string[]>; /** Points the council decided against, and why. */ aside?: { point: string; why: string }[];
};
/** The two who disagree most, and what each answered the other. */
export type Clash = { topic: string; first: Side; second: Side };
export type CouncilReply = { member: MemberId; /** They changed their mind. */ moved: boolean; says: string };
export type CouncilReview = { title: string; ask: CouncilAsk; material: CouncilMaterial; members: MemberId[]; takes: MemberTake[]; advice: CouncilAdvice | null; date: number; /** Null: nobody disagreed. */ clash?: Clash | null; replies?: CouncilReply[]; /** What became of the review it follows, once that is known. */ compared?: CouncilCompared | null };
/** What became of a point of the review before: dealt with, better but not done, as it was, worse, or nobody can tell from what was given. */
export type CouncilFate = "fixed" | "partly" | "same" | "worse" | "unclear";
export type CouncilCompared = { uuid: string; title: string; date: number; points: { ref: string; title: string; /** What the team had said of it. */ as?: "done" | "later"; now: CouncilFate; /** What shows it. */ seen: string; shot: string; /** The point of this review that asks for the same. */ same?: string }[]; /** Changes nobody had asked for before. */ fresh: string[] };
/** What a review knows of the one it follows. Copied when it starts. `at` says where the point stood. */
export type CouncilBefore = Omit<Before, "points"> & { points: (Before["points"][number] & { seen: string; check: string; at: string })[] };

export const RANK_SAID: Record<Rank, string> = { blocks: "Blocks people", hinders: "Gets in the way", polish: "Polish" };
export const VERDICT_SAID: Record<Verdict, string> = { keep: "Keep", revise: "Revise", rework: "Rework the core", unclear: "Can’t tell from this" };
export const FATE_SAID: Record<CouncilFate, string> = { fixed: "Fixed", partly: "Partly fixed", same: "Unchanged", worse: "Worse", unclear: "Can’t tell" };
/** Said wherever a review is read. */
export const COUNCIL_NOTE = "The council is simulated: its members are invented people played by AI, and what they say is opinion. Try important changes with people who use your design.";
/** The short form, for each place where a member speaks. */
export const COUNCIL_SIMULATED = "Simulated member";

// Who sits

const LISTS = { page: ["product", "web", "ui", "writing", "access"], flow: ["product", "interaction", "research", "writing", "access"], brand: ["brand", "art", "ui", "systems", "access"], app: ["product", "ui", "interaction", "systems", "access"], prototype: ["product", "interaction", "ui", "research", "access"], social: ["art", "brand", "writing", "research", "access"], ad: ["art", "writing", "brand", "product", "access"], other: ["art", "ui", "product", "writing", "access"] } satisfies Record<string, MemberId[]>;
/** Whoever makes room for the researcher, first of all. */
const ROOM: MemberId[] = ["systems", "writing", "interaction"];
/** The five who fit what is reviewed. With rivals the researcher is one of them, since they compare. */
export function suggestMembers(ask: CouncilAsk): MemberId[] {
  const list: MemberId[] = [...LISTS[ask.kind !== "pictures" ? ask.kind : ask.of === "logo" || ask.of === "brand" ? "brand" : ask.of === "website" ? "page" : ask.of]];
  if (!ask.rivals?.length || list.includes("research")) return list;
  // The words of an ad are half of it, so there the writer stays.
  const out = ask.kind === "pictures" && ask.of === "ad" ? "product" : ROOM.find((m) => list.includes(m))!;
  return list.map((m) => (m === out ? "research" : m));
}
/** Known members, each once. Null when there are too few. */
export function cleanMembers(asked: readonly string[]): MemberId[] | null { const all = [...new Set(asked)].flatMap((id) => memberOf(id)?.id ?? []); return all.length >= LEAST_MEMBERS ? all : null; }
/** Who compares with the rivals: the researcher, or else the first who sits. */
export const comparer = (members: readonly MemberId[]): MemberId | undefined => (members.includes("research") ? "research" : members[0]);
/** Whoever sat and has no answer in the review. */
export const missingFrom = (r: Pick<CouncilReview, "members" | "takes">): MemberId[] => r.members.filter((m) => !r.takes.some((t) => t.member === m));

const address = (x: unknown) => typeof x === "string" && x.length <= COUNCIL_MOST.address && /^https?:\/\//i.test(x) && URL.canParse(x);
/** Whether a place takes this kind: "Facebook and Instagram" takes ads, and Instagram takes posts. */
export const placeTakes = (of: "social" | "ad", where: unknown): boolean => POST_PLACES.some((p) => p.id === where && p[of]);
function postFits(of: unknown, post: unknown): boolean {
  if ((of !== "social" && of !== "ad") || !post || typeof post !== "object") return false;
  const p = post as Record<string, unknown>, words = (x: unknown, most: number) => typeof x === "string" && x.length <= most, beside = (x: unknown, most: number) => x === undefined || (of === "ad" && words(x, most));
  return placeTakes(of, p.where) && words(p.text, COUNCIL_MOST.text) && beside(p.headline, COUNCIL_MOST.headline) && beside(p.button, COUNCIL_MOST.button);
}
/** Whether what was asked, as it is stored, stays within what one review may take. */
export function councilFits(ask: string): boolean {
  let a: Record<string, unknown> & { about?: Record<string, unknown> };
  try { a = JSON.parse(ask) as typeof a; } catch { return false; }
  if (!a || typeof a !== "object" || !a.about || typeof a.about !== "object") return false;
  const words = (x: unknown, most: number) => typeof x === "string" && x.length <= most, all = (x: unknown, most: number) => x === undefined || (Array.isArray(x) && x.length <= most && x.every(address));
  if (!words(a.about.who, COUNCIL_MOST.who) || !words(a.about.task, COUNCIL_MOST.task) || (a.freedom !== "keep" && a.freedom !== "bolder") || !all(a.rivals, COUNCIL_MOST.rivals) || (a.background !== undefined && !words(a.background, COUNCIL_MOST.background)) || (a.draft !== undefined && typeof a.draft !== "boolean") || (a.closed !== undefined && !Array.isArray(a.closed))) return false;
  if (a.kind === "page") return address(a.url) && all(a.pages, COUNCIL_MOST.pages);
  if (a.kind === "flow") return address(a.url) && words(a.task, COUNCIL_MOST.task) && String(a.task).trim() !== "";
  if (a.kind === "prototype") return address(a.url) && (a.device === "phone" || a.device === "desktop");
  return a.kind === "pictures" && ["app", "website", "logo", "brand", "social", "ad", "other"].includes(String(a.of)) && (a.post === undefined || postFits(a.of, a.post)) && Number.isInteger(a.count) && (a.count as number) >= 1 && (a.count as number) <= COUNCIL_MOST.pictures;
}

// What was looked at

/** What is reviewed, in a few words: "Instagram post", "Ad on Facebook and Instagram". */
export function councilWhat(ask: CouncilAsk): string {
  if (ask.kind !== "pictures") return { page: "Web page", flow: "Flow", prototype: "Prototype" }[ask.kind];
  const at = ask.post?.where ?? "other", title = POST_PLACES.find((p) => p.id === at)?.title;
  if (ask.of === "social") return at === "other" ? "Social media post" : `${title} post`;
  if (ask.of === "ad") return at === "other" ? "Digital ad" : at === "google" ? "Google display ad" : at === "web" ? "Banner on a website" : `Ad on ${title}`;
  return { app: "App in pictures", website: "Website in pictures", logo: "Logo", brand: "Brand", other: "Pictures" }[ask.of];
}
/** What a picture is called in front of people: "Step 3 on a phone", "Computer, further down (2)", "Picture 1". */
export function seenSaid(s: Pick<Seen, "id" | "device" | "at" | "step" | "of" | "part">, all: readonly Pick<Seen, "id" | "device" | "at" | "of">[] = []): string {
  if (s.device === "picture") return s.part ? `Picture ${s.part.of}${s.part.all > 1 ? `, part ${s.part.n} of ${s.part.all}` : ""}` : `Picture ${s.id.slice(1)}`;
  const on = s.device === "phone" ? "phone" : "computer";
  if (s.step) return `Step ${s.step.n} on a ${on}`;
  const alike = all.filter((x) => x.device === s.device && x.at === s.at && x.of === s.of), many = alike.length > 1, n = alike.findIndex((x) => x.id === s.id) + 1, /** Only a prototype has several first screens on one device. */ where = many && s.at === "top" ? `screen ${n}` : `${{ top: "top of the page", down: "further down", menu: "menu open", step: "a step" }[s.at]}${many ? ` (${n})` : ""}`;
  return `${on[0]!.toUpperCase()}${on.slice(1)}, ${where}${s.of ? `, ${s.of.replace(/^https?:\/\/(?:www\.)?/, "").replace(/\/$/, "")}` : ""}`;
}
/** Whether anything in these pictures was measured. */
export const wasMeasured = (m: Pick<CouncilMaterial, "shots">): boolean => m.shots.some((s) => s.things?.some((t) => t.size !== undefined || t.contrast !== undefined));
/** Said of a review in which points were left out, or nothing. */
export function leftOutSaid({ takes }: { takes: readonly Pick<MemberTake, "left">[] }): string { const n = takes.reduce((sum, t) => sum + (t.left ?? 0), 0); return n ? `${n} ${n === 1 ? "point was" : "points were"} left out, since nothing that was looked at bears ${n === 1 ? "it" : "them"} out or ${n === 1 ? "it breaks" : "they break"} a rule of the council.` : ""; }
/** What nobody can tell from what the council was given. Said in each review, so that silence isn't taken for praise. */
export function notChecked(ask: CouncilAsk, m: CouncilMaterial): string[] {
  const measured = wasMeasured(m) ? [] : ["Contrast, text size and the size of what people tap, which nobody measured"];
  if (ask.kind === "pictures" && (ask.of === "logo" || ask.of === "brand")) return ["How it holds up very small, in one color and in print", ...measured];
  if (isPost(ask)) return [ask.kind === "pictures" && ask.post?.where === "web" ? "How it looks beside other things on the page" : "How it looks beside other posts, and in the app itself", "What happens after somebody presses it", "Sound and movement, if it is a video", "What a screen reader says of it", ...measured];
  const cut = (m.walks ?? []).filter((w) => w.ended !== "done").map((w) => `What comes after the last step on a ${w.device === "phone" ? "phone" : "computer"}${w.why.trim() ? `. ${w.why.trim().replace(/[.]$/, "")}` : ""}`);
  return [...cut, "Using it with a keyboard alone, and what a screen reader says", "How fast it loads and answers", "Error messages and empty screens that the pictures don’t show", ...(m.shots.some((s) => s.device === "phone") || (ask.kind === "pictures" && ask.of === "app") ? [] : ["How it looks on a phone"]), ...measured];
}

// The list, and its numbers on the pictures

/** The point a name such as "ui 2" stands for. */
export function pointAt(takes: readonly MemberTake[], ref: string): { member: MemberId; point: CouncilPoint } | null { const [id, n] = ref.split(" "), t = takes.find((x) => x.member === id), point = t?.points[Number(n) - 1]; return t && point ? { member: t.member, point } : null; }
/** Every place where a point is seen, its own first. */
export const placesOfPoint = (p: Pick<CouncilPoint, "shot" | "spot" | "also">): PointPlace[] => [...(p.shot ? [{ shot: p.shot, spot: p.spot }] : []), ...(p.also ?? [])];
/** The words of a post or an ad that are published beside its pictures, each with its place. Nothing for anything else. */
export function postWords(ask: CouncilAsk): { place: WordsPlace; text: string }[] {
  if (ask.kind !== "pictures" || !ask.post) return [];
  const { text, headline, button } = ask.post;
  return ([["headline", headline], [ask.of === "ad" ? "text" : "caption", text], ["button", button]] as [WordsPlace, string | undefined][]).flatMap(([place, x]) => (x?.trim() ? [{ place, text: x.trim() }] : []));
}
/** How a place is said where another point says where on the picture it is. */
export const WORDS_SAID: Record<WordsPlace, string> = { caption: "In the caption", text: "In the main text", headline: "In the headline", button: "On the button" };
/** Where the words stand that a point is about, when they stand beside the pictures and in none of them. Null for every other point. */
export function wordsPlace(p: Pick<CouncilPoint, "shot" | "quote" | "words">, ask: CouncilAsk): WordsPlace | null {
  if (p.shot) return null;
  const flat = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim(), all = postWords(ask), quote = flat(p.quote);
  // What is copied whole, such as a button's words, is that, though a longer text may say it too.
  return p.words ?? (quote ? (all.find((x) => flat(x.text) === quote) ?? all.find((x) => flat(x.text).includes(quote)))?.place ?? null : null);
}
/** A point of the ranked list with its number. `others` say the same. */
export type NumberedPoint = { n: number; ref: string; member: MemberId; point: CouncilPoint; others: MemberId[] };
/** The changes in the council's order, numbered from 1. The same numbers stand on the pictures, in the list and in the text for a coding tool. */
export const numberedPoints = (r: Pick<CouncilReview, "takes" | "advice">): NumberedPoint[] => (r.advice?.ranked ?? []).flatMap((ref) => { const at = pointAt(r.takes, ref); return at ? [{ ref, ...at }] : []; }).map((x, i) => ({ n: i + 1, ...x, others: [...new Set((r.advice?.same?.[x.ref] ?? []).map((s) => s.split(" ")[0] as MemberId))].filter((m) => m !== x.member) }));
/** Names in a row: "A, B, and C". */
export const namedInRow = (names: readonly string[]): string => new Intl.ListFormat("en").format(names);
/** Who raised a point besides the one it is shown with. */
export const raisedToo = (p: Pick<NumberedPoint, "others">, how: "Raised" | "Said" = "Raised"): string => `${how} by ${namedInRow(p.others.map((x) => `the ${memberOf(x)!.title}`))} too`;
/** Something that works and has to stay, with everybody who said so. */
export type KeptPoint = Omit<NumberedPoint, "n">;
/** Whether two of them mean the same thing: at the same place, about the same words, or in the same terms. A whole picture is no place. */
function sameThing(a: CouncilPoint, b: CouncilPoint): boolean {
  const words = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim(), [p, q] = [a.spot, b.spot];
  if (p && q && a.shot === b.shot) { const both = Math.max(0, Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x)) * Math.max(0, Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y)); if (both > 0 && both / (p.w * p.h + q.w * q.h - both) >= 0.6) return true; }
  return (words(a.quote) !== "" && words(a.quote) === words(b.quote)) || sameAdvice(a, b);
}
/** What works and should stay. Each member names one thing, and often the same one, so it is shown once in the words of whoever comes first. */
export function keptPoints(takes: readonly MemberTake[]): KeptPoint[] {
  const out: KeptPoint[] = [];
  for (const t of takes) for (const [i, point] of t.points.entries()) {
    if (point.kind !== "keep") continue;
    const same = out.find((k) => sameThing(k.point, point));
    if (!same) out.push({ ref: `${t.member} ${i + 1}`, member: t.member, point, others: [] }); else if (same.member !== t.member && !same.others.includes(t.member)) same.others.push(t.member);
  }
  return out;
}
type Said = { kind?: string; title?: string; do?: string; quote?: string };
/** The answers as people have them in front of them: a point that says the same as another one stands with it, and one that the council set aside isn't asked for. Every point keeps its number. */
export function listedTakes<P extends Said>(takes: readonly { critic: string; points?: readonly P[] }[], advice: Partial<Pick<CouncilAdvice, "same" | "aside">> | null): { critic: string; points: Said[] }[] {
  const out = new Set([...Object.values(advice?.same ?? {}).flat(), ...(advice?.aside ?? []).map((a) => a.point)]);
  return takes.map((t) => ({ critic: t.critic, points: (t.points ?? []).map((p, n) => (out.has(`${t.critic} ${n + 1}`) ? { ...p, kind: "beside" } : p)) }));
}
/** How many points stand on top of a result. The rest follow below. */
export const AGENDA = 3;
/** Where a pin stands: `x` and `y` in shares of the picture, and how many pixels it moves aside so that it covers no other. */
export type Pin = NumberedPoint & { spot: Box; x: number; y: number; dx: number; dy: number };
/** How far apart two pins stand at least, in pixels, and how far from an edge. */
const APART = 28, EDGE = 14;
/** How far a pin stands off its corner, so that it doesn't cover the first letters there. */
const OFF = 9;
/**
 * The pins of one picture, each just off the top left corner of its spot. Those that would cover each other stand side by side, on a picture as narrow as `width` too. A point about the whole picture has no pin: `wholeOn` names it, for the line under the picture.
 * Draw one at left: clamp(14px, calc(x * 100% + dx px), calc(100% - 14px)), the same from the top, and moved back by half its size.
 */
export function pinsOn(all: readonly NumberedPoint[], shot: Pick<Seen, "id" | "width" | "height">, width = 300): Pin[] {
  const height = (width * shot.height) / Math.max(1, shot.width), taken: { x: number; y: number }[] = [], within = (v: number, most: number) => Math.min(Math.max(v, EDGE), Math.max(EDGE, most - EDGE));
  const moves = Array.from({ length: 11 * 11 }, (_, n) => ({ right: (n % 11) - 5, down: Math.floor(n / 11) - 5 })).sort((a, b) => Math.abs(a.down) * 3 + Math.abs(a.right) - Math.abs(b.down) * 3 - Math.abs(b.right) || b.right - a.right || b.down - a.down);
  return all.flatMap((p) => placesOfPoint(p.point).flatMap(({ shot: on, spot }) => {
    if (on !== shot.id || !spot) return [];
    const x = within(spot.x * width - OFF, width), y = within(spot.y * height - OFF, height);
    const free = moves.map((m) => ({ x: x + m.right * APART, y: y + m.down * APART })).find((at) => at.x === within(at.x, width) && at.y === within(at.y, height) && taken.every((t) => Math.hypot(t.x - at.x, t.y - at.y) >= APART - 1)) ?? { x, y };
    taken.push(free);
    return [{ ...p, spot, x: spot.x, y: spot.y, dx: Math.round(free.x - spot.x * width), dy: Math.round(free.y - spot.y * height) }];
  }));
}
/** The points that are about a whole picture. */
export const wholeOn = (all: readonly NumberedPoint[], shot: Pick<Seen, "id">): NumberedPoint[] => all.filter((p) => placesOfPoint(p.point).some((x) => x.shot === shot.id && !x.spot));

// The review after this one

/** What the next review of the same thing is told of this one, with what the team said of each point. */
export function councilBefore(r: Pick<CouncilReview, "title" | "date" | "takes" | "material" | "ask" | "advice"> & { uuid: string; marks: PointMarks; before: Pick<CouncilBefore, "closed"> | null }): CouncilBefore {
  const b = beforeOf({ uuid: r.uuid, title: r.title, date: r.date, kind: r.ask.kind, takes: listedTakes(r.takes.map((t) => ({ critic: t.member, points: t.points })), r.advice), material: r.material, marks: r.marks, before: r.before as Before | null });
  // A closed point is closed in the words of everybody who raised it.
  const same = Object.entries(r.advice?.same ?? {}).flatMap(([ref, all]) => (r.marks[ref]?.as === "no" ? all : [])).flatMap((ref): Closed[] => { const p = pointAt(r.takes, ref)?.point; return p ? [{ title: p.title, do: p.do, quote: p.quote, on: r.material.url ?? "", same: true }] : []; });
  return { ...b, closed: [...same, ...b.closed].slice(0, MOST_CLOSED), points: b.points.map((p) => { const { point } = pointAt(r.takes, p.ref)!, shot = r.material.shots.find((s) => s.id === point.shot), words = wordsPlace(point, r.ask); return { ...p, seen: point.seen, check: point.check, at: shot ? seenSaid(shot, r.material.shots) : words ? WORDS_SAID[words] : "" }; }) };
}
