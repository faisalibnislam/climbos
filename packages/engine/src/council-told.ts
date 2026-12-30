// What the result of a design review says in the same words on its page in the app, on a shared link and on paper.
import type { CouncilAsk, CouncilCompared, CouncilFate, CouncilPoint, CouncilReview, Verdict } from "./council-parts.ts";
import { leftOutSaid, memberOf, missingFrom, namedInRow, pointAt } from "./council-parts.ts";
import { postOf, POST_PLACES, wordsPlace } from "./council-post.ts";
import { shortAddress } from "./panel-review.ts";

/** With a stop at its end. */
export const full = (t: string) => t.trim().replace(/[^.!?…]$/, "$&.");
/** What a verdict means, for somebody who reads it the first time. */
export const VERDICT_MEANS: Record<Verdict, string> = { keep: "It works as it is.", revise: "The design holds, and some things in it need to change.", rework: "The main idea needs another try before the details do.", unclear: "What they were shown isn’t enough to judge it." };
/** What nobody may miss who reads the result: whoever is missing, what couldn't be read, a walk that got stuck, and points that were left out. A guide that stopped before it paid did what it was told, so that isn't among them. */
export function worthKnowing(r: Pick<CouncilReview, "members" | "takes" | "material">): string[] {
  const missing = missingFrom(r).flatMap((x) => { const m = memberOf(x); return m ? [`${m.name} (${m.title})`] : []; }), left = leftOutSaid(r);
  return [
    ...(missing.length ? [`${namedInRow(missing)} didn’t answer this time, so this review is without them.`] : []),
    ...(r.material.missed ?? []).map((x) => `${shortAddress(x.url)} couldn’t be read. ${full(x.why)}`),
    ...(r.material.walks ?? []).flatMap((w) => (w.ended === "stuck" || w.ended === "limit" ? [`On a ${w.device === "phone" ? "phone" : "computer"} the guide ${w.ended === "stuck" ? "couldn’t get any further" : "ran out of steps"}, so nobody saw what comes after.${w.why.trim() ? ` ${full(w.why)}` : ""}`] : [])),
    ...(left ? [left] : []),
  ];
}
const bare = (t: string) => t.toLowerCase().replace(/[“”"'’‘]/g, "").replace(/\s+/g, " ").trim();
/** Whether the words of the design say anything that the point doesn't quote already. */
export const quoteAdds = (p: Pick<CouncilPoint, "quote" | "seen" | "title">): boolean => { const q = bare(p.quote); return q !== "" && !bare(`${p.seen} ${p.title}`).includes(q); };
/** The points of the review before with what became of each, the worst first, and then what is new. `ref` leads to the point of this review that asks for the same. */
export type FateLine = { key: string; fate: CouncilFate | "new"; title: string; says: string; ref?: string };
export function fateLines(c: CouncilCompared, takes: CouncilReview["takes"]): FateLine[] {
  const was = (["worse", "same", "partly", "fixed", "unclear"] as const).flatMap((fate) => c.points.filter((p) => p.now === fate).map((p): FateLine => ({ key: p.ref, fate, title: p.title, says: [p.as && fate !== "fixed" ? `You marked it ${p.as === "done" ? "Done" : "Later"}.` : "", fate === "unclear" ? "" : p.seen].filter(Boolean).join(" "), ...(p.same ? { ref: p.same } : {}) })));
  return [...was, ...c.fresh.flatMap((ref): FateLine[] => { const at = pointAt(takes, ref); return at ? [{ key: `new ${ref}`, fate: "new", title: at.point.title, says: "", ref }] : []; })];
}
/** The words that came with a post or an ad, each under its name, and where it appears. */
export type PostWords = { place: string; lines: { id: "caption" | "text" | "headline" | "button"; name: string; says: string }[] };
export function postWords(ask: CouncilAsk): PostWords | null {
  const p = postOf(ask); if (!p) return null;
  const lines = [{ id: p.of === "ad" ? "text" as const : "caption" as const, name: p.of === "ad" ? "Main text" : "Caption", says: p.text }, { id: "headline" as const, name: "Headline", says: p.headline ?? "" }, { id: "button" as const, name: "Button", says: p.button ?? "" }].filter((l) => l.says.trim());
  return { place: POST_PLACES.find((x) => x.id === p.where)?.title ?? "", lines };
}
const PLACE = { caption: "In the caption", text: "In the main text", headline: "In the headline", button: "On the button" } as const;
/** Where a point is that stands in the words and in no picture: "In the caption". */
export const wordsSaid = (p: Pick<CouncilPoint, "shot" | "quote">, ask: CouncilAsk): string | null => { const at = wordsPlace(p, ask); return at && PLACE[at]; };
