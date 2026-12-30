// What a review by the Design council holds, put together from its parts. For its own page (council.ts) and for whoever has its link (reviews.ts).
import type { CouncilAsk, CouncilMaterial, CouncilReview, MemberId, Seen } from "@climbos/engine/council-parts";
import type { Doc } from "./_generated/dataModel";
import { bodyOf, type Part, read } from "./reviewRules";

type Review = Doc<"reviews">;
/** One way through a flow, as it is kept until the other is there too. */
export type KeptWalk = { walk: NonNullable<CouncilMaterial["walks"]>[number]; title?: string; shots: Seen[] };
export const walkedIn = (all: Part[]) => (["desktop", "phone"] as const).flatMap((d) => read<KeptWalk | null>(bodyOf(all, `walk:${d}`), null) ?? []);
/** The review as the engine reads it. While a flow is walked, what is there of it stands for the material. */
export function reviewIn(r: Review, all: Part[]): CouncilReview {
  const walks = walkedIn(all), none: CouncilMaterial = { title: walks.find((w) => w.title)?.title ?? "", text: "", shots: walks.flatMap((w) => w.shots), ...(walks.length ? { walks: walks.map((w) => w.walk) } : {}) }, clash = bodyOf(all, "clash"), given = read<CouncilMaterial>(bodyOf(all, "material"), none), body = <T>(key: string) => read<T | null>(bodyOf(all, key), null);
  return { title: r.title, ask: read<CouncilAsk>(bodyOf(all, "ask"), {} as CouncilAsk), material: { ...given, title: given.title ?? "", text: given.text ?? "", shots: given.shots ?? [] }, members: r.seats as MemberId[], takes: r.seats.flatMap((m) => body<CouncilReview["takes"][number]>(`take:${m}`) ?? []), advice: body("advice"), date: r.createdAt,
    /** Missing until somebody has looked for one. */ ...(clash === null ? {} : { clash: read<CouncilReview["clash"]>(clash, null) }), replies: r.seats.flatMap((m) => body<NonNullable<CouncilReview["replies"]>[number]>(`reply:${m}`) ?? []), compared: body("compared") };
}
