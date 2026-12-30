// The page of a shared review, whether the marketing critics or the Design council made it. A link and its PDF both come through here, so they always show the same.
import "server-only";
import type { Result } from "@climbos/cloud/client";
import { councilHtml, criticsHtml, type PageOptions } from "@climbos/engine";
import { modelsBy } from "./chat-held";
import faces from "./council-faces.json";
import { criticFace, reviewOf } from "./critics";

/** A member's portrait inside a page that fetches nothing: a PDF, a file or a shared link. The app's own pages use the larger ones in public/council. */
export const memberFace = (id: string): string | undefined => { const face = (faces as Record<string, string>)[id]; return face && `data:image/webp;base64,${face}`; };
type Shared = Exclude<NonNullable<Result<"web", "reviews.view">>, { locked: true }>;
/** `picture` gives the address or the data of a screen that the link shows, by its name. */
export function sharedPage(found: Shared, o: Pick<PageOptions, "brand" | "pdf"> & { picture: (name: string) => string | undefined }): string {
  const picture = (id: string) => (found.shots.includes(id) ? o.picture(id) : undefined);
  return found.panel ? councilHtml(found.review, { ...o, face: memberFace, picture }) : criticsHtml(reviewOf(found), { ...o, model: modelsBy(found.made), face: criticFace, picture });
}
