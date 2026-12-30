// Social posts and ads at the Design council, as far as the screens and the page need them, until council-parts.ts has them. To join them: delete this file and take the names from there.
import type { CouncilAsk, CouncilPoint } from "./council-parts.ts";

export type PostOf = "social" | "ad";
export type CouncilPost = { /** An id of POST_PLACES. */ where: string; /** The caption of a post, or the main text of an ad. */ text: string; headline?: string; button?: string };
export const POST_PLACES = [
  { id: "instagram", title: "Instagram", social: true, ad: true }, { id: "facebook", title: "Facebook", social: true, ad: true }, { id: "tiktok", title: "TikTok", social: true, ad: true }, { id: "linkedin", title: "LinkedIn", social: true, ad: true },
  { id: "x", title: "X", social: true, ad: true }, { id: "pinterest", title: "Pinterest", social: true, ad: true }, { id: "youtube", title: "YouTube", social: true, ad: true }, { id: "display", title: "Banner on websites", social: false, ad: true }, { id: "other", title: "Somewhere else", social: true, ad: true },
] as const satisfies readonly { id: string; title: string; social: boolean; ad: boolean }[];
export const POST_MOST = { text: 5000, headline: 300, button: 60 } as const;
/** What a review of a post or an ad was given besides the pictures. */
export function postOf(ask: CouncilAsk): (CouncilPost & { of: PostOf }) | null { const a = ask as { kind: string; of?: string; post?: CouncilPost }; return a.kind === "pictures" && (a.of === "social" || a.of === "ad") && a.post ? { ...a.post, of: a.of } : null; }
const flat = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();
/** Where the words stand that a point without a picture is about. */
export function wordsPlace(p: Pick<CouncilPoint, "shot" | "quote">, ask: CouncilAsk): "caption" | "text" | "headline" | "button" | null {
  const post = postOf(ask), q = flat(p.quote);
  if (!post || p.shot || !q) return null;
  return post.button && flat(post.button).includes(q) ? "button" : post.headline && flat(post.headline).includes(q) ? "headline" : flat(post.text).includes(q) ? (post.of === "ad" ? "text" : "caption") : null;
}
