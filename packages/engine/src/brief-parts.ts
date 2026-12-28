// The business brief of a project: what the owner says about the business, a few lines in fixed parts. Without anything else of the engine, since the backend merges a draft with it.
// Simulated visitors never read it: they would know what a page meant to say.

export type BriefId = "sells" | "for" | "notFor" | "instead" | "why" | "objections" | "proof" | "tone" | "goal";
export const BRIEF: readonly { id: BriefId; title: string; /** What belongs in it, for an empty box and for Claude. */ asks: string }[] = [
  { id: "sells", title: "What you sell", asks: "The products or services, what they cost and how people buy them" },
  { id: "for", title: "Who it’s for", asks: "The people who get the most out of it, and when they need it" },
  { id: "notFor", title: "Not for", asks: "People it doesn’t suit" },
  { id: "instead", title: "What they use instead", asks: "Rivals, workarounds, or doing nothing" },
  { id: "why", title: "Why choose you", asks: "What you have that the others don’t" },
  { id: "objections", title: "Common objections", asks: "What people say before they decide against it, and your answer" },
  { id: "proof", title: "Proof", asks: "Reviews, numbers, customers, prizes, guarantees" },
  { id: "tone", title: "Tone of voice", asks: "How you sound, words you use and words you never use" },
  { id: "goal", title: "Main goal", asks: "The one thing people should do" },
];
/** The most letters of one part. */
export const MOST_PART = 600;
export type From = { url: string; /** Words of that page, exactly. */ quote: string };
export type Drafted = { text: string; from: From };
/** `by` says whose words they are. A line of a person's never changes by itself: what the website says now is `suggested` beside it. */
export type BriefLine = { text: string; by: "site" | "person"; from?: From; suggested?: Drafted };
export type Brief = Partial<Record<BriefId, BriefLine>>;
export type Draft = Partial<Record<BriefId, Drafted>>;

const same = (a: string, b: string) => { const flat = (t: string) => t.toLowerCase().replace(/\s+/g, " ").replace(/[\s.]+$/, "").trim(); return flat(a) === flat(b); };

/** A new draft of the website over what is there. */
export function mergeDraft(brief: Brief, draft: Draft): Brief {
  const out: Brief = {};
  for (const { id } of BRIEF) {
    const old = brief[id], now = draft[id];
    if (old?.by === "person") out[id] = { text: old.text, by: "person", ...(now && !same(now.text, old.text) ? { suggested: now } : {}) };
    else if (now) out[id] = { text: now.text, by: "site", from: now.from };
  }
  return out;
}
/** What a person typed into a part. The same words change nothing, so looking into a box doesn't make its line theirs. */
export function typedPart(brief: Brief, id: BriefId, text: string): Brief {
  const old = brief[id], words = text.trim();
  return words === (old?.text ?? "").trim() ? brief : { ...brief, [id]: { text: words, by: "person", ...(old?.suggested ? { suggested: old.suggested } : {}) } };
}
/** Uses the suggestion beside a part, or lets it go. */
export function settlePart(brief: Brief, id: BriefId, use: boolean): Brief {
  const old = brief[id];
  if (!old?.suggested) return brief;
  return { ...brief, [id]: use ? { text: old.suggested.text, by: "site", from: old.suggested.from } : { text: old.text, by: old.by } };
}
/** The filled parts in words, or nothing. Suggestions aren't the owner's word yet. */
export const briefTold = (brief: Brief): string => BRIEF.flatMap(({ id, title }) => { const t = brief[id]?.text.trim(); return t ? [`${title}: ${t}`] : []; }).join("\n");
