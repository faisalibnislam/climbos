// Whose request it is, when the runner asks for something in place of the browser (`carry` and `politely` in browser.ts). A badge must never make a request carry more than WebKit alone would have sent:
// another company's frame inside the tested website could otherwise call it with the visitor's own sign-in, and read the answer. Where it can't be told what WebKit would send, less goes along.
// What WebKit sends in each case was recorded with test/asker.test.ts, which holds this against it.
import type { Request } from "playwright";

/** Which of a site's cookies go along: every one, all but the Strict ones, only those a site gives out for use anywhere, or none. */
export type Cookies = "all" | "lax" | "open" | "none";
export type Asker = { /** It is the tested website that asks, or the visit itself. Anybody else asks through the browser, without a badge. */ own: boolean; cookies: Cookies };
type Asked = { url: string; method: string; /** The page itself, a page inside it, or a file. */ what: "page" | "inside" | "file"; headers: Record<string, string>; /** The page on the screen, and the frame that asks for a file. */ top: string; frame: string; /** Nobody led here: the address was opened as if somebody typed it. */ typed?: boolean; /** The way here began on another site and was sent on by this one. */ strayed?: boolean };

const originOf = (url: string | undefined) => (url && URL.canParse(url) ? new URL(url).origin : null), hostOf = (url: string) => (URL.canParse(url) ? new URL(url).host : "");
/** `covers` are the website's own addresses (badge.ts). */
export function askerOf({ url, method, what, headers, top, frame, typed, strayed }: Asked, covers?: RegExp): Asker {
  // Only https has this header, and no page can set it. Without it the address of whoever asks is compared.
  const from = what === "file" ? frame : headers.referer, said = headers["sec-fetch-site"] ?? (typed ? "none" : originOf(from) === new URL(url).origin ? "same-origin" : "cross-site");
  if (what === "page") {
    // An address that is opened while another website is on the screen comes, for WebKit, from there.
    const elsewhere = said === "none" && /^https?:/.test(top) && hostOf(top) !== hostOf(url);
    if (!strayed && !elsewhere && ["none", "same-origin", "same-site"].includes(said)) return { own: true, cookies: "all" };
    return { own: true, cookies: method === "GET" || method === "HEAD" ? "lax" : "open" };
  }
  // Inside another website's page WebKit gives out no cookies at all.
  if (said === "same-origin") return { own: true, cookies: hostOf(top) === hostOf(url) ? "all" : "none" };
  // The website under its other address, with or without "www.". Whether a script asked for its cookies can't be told, so it gets none.
  return { own: from !== undefined && covers?.test(from) === true, cookies: "none" };
}
/** The cookies of a jar that go along. */
export const chosen = <C extends { sameSite: "Strict" | "Lax" | "None" }>(jar: C[], which: Cookies): C[] => jar.filter((c) => which === "all" || (which === "lax" && c.sameSite !== "Strict") || (which === "open" && c.sameSite === "None"));
/** The frame that asks, or nothing for a request that belongs to none. */
export const frameOf = (r: Request): string => { try { return r.frame().url(); } catch { return ""; } };
