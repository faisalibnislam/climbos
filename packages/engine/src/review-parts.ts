// What one review by the marketing critics may take, for the form, the web server and the backend alike. Without anything else of the engine, since the backend counts with it.

/** Besides the page itself: more pages of the same site, rivals, and pictures in place of a page, with what one picture may be. */
export const REVIEW_MOST = { pages: 4, rivals: 3, pictures: 4, picture: 10 * 1024 * 1024, address: 2000 } as const;
export const REVIEW_PICTURES = ["image/png", "image/jpeg", "image/webp"];
/** The names of what critics see: S1 and so on for the owner's own screens and pictures, which can prove a point, and R1 to R3 for a rival's page, which never does. At most five screens of the page and one of each other. */
export const REVIEW_SHOT = /^(?:S[1-9]\d?|R[1-3])$/, REVIEW_SHOTS = 5 + REVIEW_MOST.pages + REVIEW_MOST.rivals;

const address = (x: unknown) => typeof x === "string" && x.length <= REVIEW_MOST.address && /^https?:\/\//i.test(x) && URL.canParse(x);
/** Whether what was asked, as it is stored, stays within that. */
export function askFits(ask: string): boolean {
  let a: Record<string, unknown> | null;
  try { a = JSON.parse(ask) as typeof a; } catch { return false; }
  if (!a || typeof a !== "object") return false;
  const all = (x: unknown, most: number) => x === undefined || (Array.isArray(x) && x.length <= most && x.every(address));
  return all(a.pages, REVIEW_MOST.pages) && all(a.rivals, REVIEW_MOST.rivals) && (a.leadsTo === undefined || address(a.leadsTo)) && (a.kind !== "picture" || (Number.isInteger(a.count) && (a.count as number) >= 1 && (a.count as number) <= REVIEW_MOST.pictures));
}

/** What looks like an address and is the name of a file or of a program. */
const NOT_SITES = /\.(?:js|ts|jsx|tsx|css|html?|php|py|pdf|docx?|xlsx?|pptx?|csv|txt|md|zip|png|jpe?g|webp|gif|svg|mp[34]|mov)$/i;
/** The web addresses written in some words, each site once. A name without an address is never turned into one. */
export function addressesIn(words: string): string[] {
  const seen = new Set<string>();
  return [...words.matchAll(/(?<![\p{L}\p{N}@._-])(?:https?:\/\/)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}(?![\p{L}\p{N}@])(?:\/[^\s,;)\]"“”]*)?/giu)].flatMap(([found]) => {
    const at = found.replace(/[.!?:]+$/, ""), full = /^https?:/i.test(at) ? at : `https://${at}`;
    if (!URL.canParse(full)) return [];
    const host = new URL(full).hostname.replace(/^www\./, "");
    if (NOT_SITES.test(host) || seen.has(host)) return [];
    seen.add(host); return [at];
  });
}
