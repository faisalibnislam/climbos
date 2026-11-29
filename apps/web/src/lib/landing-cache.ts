import "server-only";
import { updateTag } from "next/cache";

// Published landing pages (/p/[workspace]/[page]) are cached for hours under
// one tag per workspace. The cached data is only what anonymous visitors see
// (the approved snapshot and the footer), never anything about the viewer.
// Whatever changes what visitors see expires the tag straight away:
// publishing (approval decided), taking a page down, deleting it, changing its
// address, and the business name or sender details in the footer.

export const landingTag = (workspaceSlug: string) => `landing:${workspaceSlug}`;

/** From a server action, after a change visitors should see on their next load. */
export function expireLandingPages(workspaceSlug: string): void {
  updateTag(landingTag(workspaceSlug));
}
