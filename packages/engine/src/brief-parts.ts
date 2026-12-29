// The business brief of a project: what the owner says about the business, a few lines in fixed parts. Without anything else of the engine, since the backend merges a draft with it.
// Simulated visitors never read it: they would know what a page meant to say.

export type BriefId = "sells" | "for" | "notFor" | "instead" | "why" | "objections" | "proof" | "tone" | "goal" | "rules";
export const BRIEF: readonly { id: BriefId; title: string; /** What belongs in it, for an empty box and for Claude. */ asks: string; /** Only the owner fills it in: no website and no customer says what a business has decided. */ own?: true }[] = [
  { id: "sells", title: "What you sell", asks: "The products or services, what they cost and how people buy them" },
  { id: "for", title: "Who it’s for", asks: "The people who get the most out of it, and when they need it" },
  { id: "notFor", title: "Not for", asks: "People it doesn’t suit" },
  { id: "instead", title: "What they use instead", asks: "Rivals, workarounds, or doing nothing" },
  { id: "why", title: "Why choose you", asks: "What you have that the others don’t" },
  { id: "objections", title: "Common objections", asks: "What people say before they decide against it, and your answer" },
  { id: "proof", title: "Proof", asks: "Reviews, numbers, customers, prizes, guarantees" },
  { id: "tone", title: "Tone of voice", asks: "How you sound, words you use and words you never use" },
  { id: "goal", title: "Main goal", asks: "The one thing people should do" },
  { id: "rules", title: "Rules we keep", asks: "What you always or never do, such as “We never discount”", own: true },
];
/** The parts that can be drafted from a website, and that a line of customers can stand beside. */
export const DRAFTED = BRIEF.filter((p) => !p.own);
/** The most letters of one part. */
export const MOST_PART = 600;
export type From = { url: string; /** Words of that page, exactly. */ quote: string };
export type Drafted = { text: string; from: From };
/** What customers said, put beside a part by somebody who read a result of Customer voice. `quote` is a customer's own words, `work` that result. */
export type Heard = { text: string; quote: string; work: string };
/** `by` says whose words they are. A line of a person's never changes by itself: what the website says now is `suggested` beside it, and what customers said is `heard`. */
export type BriefLine = { text: string; by: "site" | "person"; from?: From; suggested?: Drafted; heard?: Heard[] };
export type Brief = Partial<Record<BriefId, BriefLine>>;
export type Draft = Partial<Record<BriefId, Drafted>>;

const same = (a: string, b: string) => { const flat = (t: string) => t.toLowerCase().replace(/\s+/g, " ").replace(/[\s.]+$/, "").trim(); return flat(a) === flat(b); };

/** What customers said waits until somebody settles it, whatever else happens to the part. */
const waiting = (line: BriefLine | undefined): Pick<BriefLine, "heard"> => (line?.heard?.length ? { heard: line.heard } : {});

/** A new draft of the website over what is there. */
export function mergeDraft(brief: Brief, draft: Draft): Brief {
  const out: Brief = {};
  for (const { id } of BRIEF) {
    const old = brief[id], now = draft[id];
    if (old?.by === "person") out[id] = { text: old.text, by: "person", ...(now && !same(now.text, old.text) ? { suggested: now } : {}), ...waiting(old) };
    else if (now) out[id] = { text: now.text, by: "site", from: now.from, ...waiting(old) };
    else if (old?.heard) out[id] = { text: "", by: "site", ...waiting(old) };
  }
  return out;
}
/** What a person typed into a part. The same words change nothing, so looking into a box doesn't make its line theirs. */
export function typedPart(brief: Brief, id: BriefId, text: string): Brief {
  const old = brief[id], words = text.trim();
  return words === (old?.text ?? "").trim() ? brief : { ...brief, [id]: { text: words, by: "person", ...(old?.suggested ? { suggested: old.suggested } : {}), ...waiting(old) } };
}
/** Uses the suggestion beside a part, or lets it go. */
export function settlePart(brief: Brief, id: BriefId, use: boolean): Brief {
  const old = brief[id];
  if (!old?.suggested) return brief;
  return { ...brief, [id]: { ...(use ? { text: old.suggested.text, by: "site", from: old.suggested.from } : { text: old.text, by: old.by }), ...waiting(old) } };
}
/** How many lines of customers may wait beside one part. */
export const MOST_BESIDE = 5;
/** Puts what customers said beside a part. The part itself stays as it is, and what it says or has beside it already isn't put there again. */
export function hearPart(brief: Brief, id: BriefId, line: Heard): Brief {
  const old = brief[id];
  if (old && [old.text, ...(old.heard ?? []).map((h) => h.text)].some((t) => same(t, line.text))) return brief;
  // Nobody has touched an empty part, so the next draft may still fill it.
  return { ...brief, [id]: { ...(old ?? { text: "", by: "site" }), heard: [...(old?.heard ?? []), line] } };
}
/** Adds a line of customers below the part's own words, or lets it go. */
export function settleHeard(brief: Brief, id: BriefId, text: string, use: boolean): Brief {
  const old = brief[id], line = old?.heard?.find((h) => h.text === text);
  if (!old || !line) return brief;
  const { heard, ...rest } = old, left = heard!.filter((h) => h !== line), more = left.length ? { heard: left } : {};
  if (use) { const own = old.text.trim(); return { ...brief, [id]: { text: own ? `${own}\n${line.text}` : line.text, by: "person", ...(old.suggested ? { suggested: old.suggested } : {}), ...more } }; }
  if (rest.text || rest.by === "person" || rest.suggested || left.length) return { ...brief, [id]: { ...rest, ...more } };
  const { [id]: _, ...others } = brief;
  return others;
}
/** Lets go of every line that waits from one result, such as one that is deleted. What somebody took into a part is theirs and stays. */
export function dropHeard(brief: Brief, work: string): Brief {
  let next = brief;
  for (const { id } of BRIEF) for (const h of brief[id]?.heard ?? []) if (h.work === work) next = settleHeard(next, id, h.text, false);
  return next;
}
/** The filled parts in words, or nothing. Suggestions aren't the owner's word yet. */
export const briefTold = (brief: Brief): string => BRIEF.flatMap(({ id, title }) => { const t = brief[id]?.text.trim(); return t ? [`${title}: ${t}`] : []; }).join("\n");
/** Whether a brief in words has rules that the business keeps. */
export const keepsRules = (told: string | undefined): boolean => Boolean(told?.split("\n").some((l) => l.startsWith(`${BRIEF.find((p) => p.id === "rules")!.title}: `)));
