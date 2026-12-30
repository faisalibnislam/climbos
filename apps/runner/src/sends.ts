// What a page may send while a guide walks through it (`walking` in browser.ts). It holds whatever stands on a button and in whatever language: once something was pressed, nothing but a basket and a search gets out. In doubt it stays here, since a walk that ends early does no harm and an order does.
// The guard's signed-in mode sorts requests by much the same words (`byPress` in the engine's scripts.json). It knows only what scripts of the page send, and it lets signing in through, so the list here is the walk's own.
import type { Request } from "playwright";

/** Something that was kept here, and the page that stood on the screen then. */
export type Kept = { url: string; from: string; /** The page itself was to be sent somewhere. */ page: boolean };
const word = (list: string) => new RegExp(`(^|[^a-z])(${list})(?![a-z])`, "i"), apart = (s: string) => s.replace(/([a-z])([A-Z])/g, "$1-$2");
const FINAL = word("check-?out|order(s|ed|ing)?|pay|paid|payments?|purchase[sd]?|buy|bought|donat(e|es|ed|ions?)|subscri(be|bed|ptions?)|unsubscribe|log-?(in|out)|sign-?(in|out|up)|regist(er|ered|rations?)|publish|invit(e|ed|es|ations?)|transfer|withdraw|cancel|close|deactivate|delete-?account|confirm(ed|ation)?|submit(ted)?|send|sent|messages?|posts?|book(ed|ings?)?|reserv(e|ed|es|ations?)|appointments?|vot(e|es|ed|ing)|rsvp|apply|applications?|enrol\\w*|comments?|reviews?|contacts?");
const BASKET = word("add-?to-?(cart|basket|bag)|basket|cart|bag|trolley|mini-?cart|wish-?list|warenkorb|einkaufswagen|panier|carrito|cesta|carrinho|carrello|winkel(wagen|mand)|koszyk|varukorg|kurv"), SEARCH = word("search(es)?|find|suggest(ions?)?|autocomplete|typeahead|lookup|quer(y|ies)|filter(s|ed)?|facets?|sort(ing)?");
/** Counting visits, clicks and errors. */
const COUNTS = word("collect|analytics|track(ing|er)?|telemetry|metrics|events?|beacon|pixel|rum|vitals|sentry|envelope|impressions?|insights?|monorail|logs?|stats|ping|heartbeat|csp(-report)?");
const parts = (url: string) => { const u = new URL(url); let path = u.pathname; try { path = decodeURIComponent(path); } catch { /* as it is */ } return { path: apart(path), search: u.search }; };
/** What a request calls itself in what it sends: a GraphQL operation, a WordPress action. */
const called = (text: string) => apart((/"operationName"\s*:\s*"([\w-]{1,80})"/.exec(text) ?? /"query"\s*:\s*"\s*mutation\s+(\w{1,80})/.exec(text) ?? /(?:^|[&?])(?:action|wc-ajax)=([\w.:/-]{1,80})/.exec(text) ?? /(?:^|[&?])(add-to-cart)=/.exec(text) ?? /"(?:action|method)"\s*:\s*"([\w.:/-]{1,80})"/.exec(text))?.[1] ?? "");
/** Two requests that call themselves the same are one that a page makes again and again. */
export const keyOf = (r: { method: string; url: string; body: string }) => `${r.method} ${r.url.split(/[?#]/)[0]} ${called(r.body)}`;

/** Whether something that isn't only asked for may go: to a basket or a search, by its address or by its own name. `fine`: a button of a basket or of a search was pressed for it. */
export function mayGo({ url, body }: { url: string; body: string }, fine: boolean): boolean {
  // Some shops keep their basket under the name of the checkout.
  const { path, search } = parts(url), at = path.replace(/^\/checkout(?=\/(cart|basket)\b)/i, ""), named = called(`${search}\n${body}`) || called(body), asks = /graphql|\bgql\b/i.test(path);
  // A list of orders is searched like any other.
  if (/(^|[/_-])(search|suggest(ions)?|autocomplete|filter)\/?$/i.test(path) && !FINAL.test(named)) return true;
  if (FINAL.test(at) || FINAL.test(named)) return false;
  // GraphQL has one address for everything, and says in words of its own whether it only reads.
  if (asks && /"query"\s*:\s*"\s*(query\b|\{)/.test(body)) return !/\bmutation\b/i.test(body);
  if (asks && /order|payment|purchase|complete|reserv|booking|subscri/i.test(body.replace(/checkoutUrl/g, ""))) return false;
  return BASKET.test(at) || BASKET.test(search) || BASKET.test(named) || (!asks && (SEARCH.test(at) || SEARCH.test(named))) || fine;
}
/** Whether it is worth ending a walk for: what goes to the website itself, or calls itself an order anywhere. Counting isn't. */
export const matters = (url: string, own: boolean): boolean => { const { path } = parts(url); return !COUNTS.test(path) && (own || FINAL.test(path)); };
/** What an address says of itself, in the words of its path. */
export const kindAt = (url: string): "pay" | "book" | "send" | null => { const { path } = parts(url); return /(^|[^a-z])(order(s|ed)?|buy|purchase|donate|pay|checkout)(?![a-z])/i.test(path) ? "pay" : /(^|[^a-z])(book|bookings?|reserv(e|ed|ations?)|appointments?|rsvp)(?![a-z])/i.test(path) ? "book" : /(^|[^a-z])vot(e|ed|es)(?![a-z])/i.test(path) ? "send" : null; };

/** The values in a body, whole: of a form, of JSON however deep, or of a form with parts. */
function valuesIn(body: string): string[] {
  const out: string[] = [], into = (v: unknown, depth = 0): void => {
    if (typeof v === "string") { out.push(v); if (depth < 6 && /^\s*[[{"]/.test(v)) try { into(JSON.parse(v), depth + 1); } catch { /* only words */ } }
    else if (typeof v === "number") out.push(String(v)); else if (v && typeof v === "object" && depth < 12) for (const x of Object.values(v)) into(x, depth + 1);
  };
  if (!body) return out;
  try { into(JSON.parse(body)); return out; } catch { /* not JSON */ }
  if (/^--[^\r\n]+\r?\n/.test(body)) for (const m of body.matchAll(/\r?\n\r?\n([\s\S]*?)\r?\n--/g)) into(m[1]);
  else if (/^[^\s=&]+=/.test(body)) for (const [, v] of new URLSearchParams(body)) into(v); else into(body.trim());
  return out;
}
/** Long enough, or of a shape, that it isn't there by chance. */
const telling = (t: string) => t.length >= 6 || /[\s@]/.test(t);
const PARTS = new Set(["image", "stylesheet", "font", "script", "media"]);
/** Whether a request carries something that was typed: as a whole value of its address or its body, or as a whole part of its path. A year that was typed also stands in the addresses of a page's pictures, so there only what can't be chance counts. */
export function tells(r: Pick<Request, "url" | "method" | "resourceType">, body: string, typed: readonly string[], /** Only what can't be there by chance, as for the pictures. */ sure = false): boolean {
  const u = new URL(r.url()), same = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase(), chance = sure || (PARTS.has(r.resourceType()) && r.method() === "GET"), words = new Set(typed.filter((t) => !chance || telling(t)).map(same));
  if (!words.size) return false;
  const plain = (s: string) => { try { return decodeURIComponent(s.replace(/\+/g, " ")); } catch { return s; } }, asked = [...u.searchParams].flatMap(([k, v]) => [k, ...valuesIn(v), v]), all = [...asked, ...u.pathname.split("/").map(plain), plain(u.hash.slice(1)), plain(u.search.slice(1)), ...valuesIn(body)].map(same);
  // A whole sentence, or an address of someone, isn't there by chance in the middle of something longer either.
  return all.some((v) => words.has(v) || [...words].some((w) => w.length >= 6 && /[\s@]/.test(w) && v.includes(w)));
}
