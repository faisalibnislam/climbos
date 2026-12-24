// Starting a search ad test: what was typed is checked first, for free. Then the landing page is read once and the other ads
// and results are written, side by side. Neither can stop a start: a page that won't open is a finding, and the scene has a built-in page.
import { cut } from "@climbos/cloud/cut";
import "server-only";
import { brandAt } from "./home";
import { randomBytes } from "node:crypto";
import { decodeHtml, htmlInCharset, textOf, titleOf } from "@climbos/email";
import { AD_LIMITS, adLength, fillAd, hostOf, isPrivate, linesOf, readAd, unknownCodes, webAddress, type SearchAd, type Subject } from "@climbos/engine";
import { fitResults, type Own } from "@climbos/scenes";
import { oneLine } from "@/lib/subject-lines";
import { cloud, CloudError } from "./cloud";
import { fetchPublic } from "./link";
import { SECONDS, writtenResults } from "./results";
import type { StartInput } from "./tests";

const bad = (message: string): never => { throw new CloudError("invalid", message); };
/** What a search ad test may be told. `brand`, `landing`, `landingTitle`, `landingText` and `results` are set here when it starts. */
const FIELDS = ["headlines", "descriptions", "sitelinks", "finalUrl", "path1", "path2", "business", "seed", "resultsOf"];
/** Past this, a paste went wrong. Anything shorter is tested, and the free checks say what Google allows. */
const TOO_LONG = { headline: 90, description: 180 } as const;
/** How much of the landing page is read, and how long it may take. */
const MOST_PAGE = 2 * 1024 * 1024, PAGE_SECONDS = 10, MOST_TITLE = 200, MOST_TEXT = 3000;
/** The longest a start waits for the landing page and the written results, which run side by side. */
export const WAIT_SECONDS = Math.max(SECONDS, PAGE_SECONDS);
export { mostCost } from "@/lib/ad-limits";

type Asked = NonNullable<StartInput["subject"]>;
type Here = { token: string; team: string; chat?: string };

/** The ad as it is kept, with every check that needs no network and costs nothing. */
export function checkedAd(input: Pick<StartInput, "url" | "fills">, s: Asked): Subject {
  const { left, subject: { fields: given } } = fillAd({ type: "searchAd", title: "", files: [], fields: s.fields ?? {} }, input.fills?.all), title = oneLine(s.title ?? "");
  if (!title) return bad("Type the search term.");
  const unknown = Object.keys(s.fields ?? {}).find((k) => !FIELDS.includes(k));
  if (unknown) return bad(`A search ad test can’t use ${unknown}. Use ${FIELDS.slice(0, -1).join(", ")} or ${FIELDS.at(-1)}.`);
  if (s.text?.trim() || s.files?.length || s.link) return bad("A search ad is its headlines and descriptions. Leave out text, files and links.");
  if (left.length) return bad(unknownCodes("searchAd", left));
  if (given.seed !== undefined && !/^[0-9a-f]{8}$/.test(given.seed)) return bad("seed: use 8 hex digits, such as 0a1b2c3d.");
  const list = (name: string) => linesOf(given[name] ?? ""), headlines = list("headlines"), descriptions = list("descriptions"), sitelinks = list("sitelinks");
  if (headlines.length < AD_LIMITS.headlines[0]) return bad(`Add at least ${AD_LIMITS.headlines[0]} headlines, one per line.`);
  if (headlines.length > AD_LIMITS.headlines[1]) return bad(`An ad can have at most ${AD_LIMITS.headlines[1]} headlines.`);
  if (descriptions.length < AD_LIMITS.descriptions[0]) return bad(`Add at least ${AD_LIMITS.descriptions[0]} descriptions, one per line.`);
  if (descriptions.length > AD_LIMITS.descriptions[1]) return bad(`An ad can have at most ${AD_LIMITS.descriptions[1]} descriptions.`);
  if (sitelinks.length > AD_LIMITS.sitelinks) return bad(`An ad can have at most ${AD_LIMITS.sitelinks} sitelinks.`);
  for (const [name, all, part] of [["Headline", headlines, "headline"], ["Description", descriptions, "description"]] as const) {
    const n = all.findIndex((t) => adLength(t) > TOO_LONG[part]);
    if (n >= 0) return bad(`${name} ${n + 1} is over ${TOO_LONG[part]} characters. Google allows ${AD_LIMITS[part]}.`);
  }
  const finalUrl = webAddress(given.finalUrl ?? ""), home = brandAt(input.url);
  if (!finalUrl) return bad("Type the address the ad opens.");
  // A project that is only a name has no website, so the ad speaks for the one it opens.
  const host = hostOf(finalUrl), brand = home || host;
  if (host !== brand && !host.endsWith(`.${brand}`)) return bad(`The ad’s address must be on ${brand} or one of its subdomains.`);
  const optional = Object.fromEntries((["path1", "path2"] as const).map((k) => [k, oneLine(given[k] ?? "")] as const).filter(([, v]) => v));
  return {
    type: s.type as Subject["type"], title, files: [],
    fields: {
      headlines: headlines.join("\n"), descriptions: descriptions.join("\n"), ...(sitelinks.length ? { sitelinks: sitelinks.join("\n") } : {}), finalUrl, ...optional,
      business: oneLine(given.business ?? "") || brand, seed: given.seed ?? randomBytes(4).toString("hex"), brand, ...(given.stoodIn ? { stoodIn: given.stoodIn } : {}),
    },
  };
}

/** Answers a site often gives to a reader it doesn't know, while visitors get in. They don't say the page is broken. */
const UNKNOWN_READER = [401, 403, 429];
/** What the landing page says, for the free checks. Nothing at all for an address only a Mac can reach, or a site that turned only us away. */
export async function landingFields(url: string): Promise<Record<string, string>> {
  if (isPrivate(url)) return {};
  try {
    const got = await fetchPublic(url, { allowed: (m) => m === "text/html", most: MOST_PAGE, seconds: PAGE_SECONDS, accept: "text/html" });
    const html = decodeHtml(htmlInCharset(got.bytes, got.charset));
    return { landing: "ok", landingTitle: cut(titleOf(html), MOST_TITLE), landingText: cut(textOf(html), MOST_TEXT) };
  } catch (e) { return UNKNOWN_READER.includes((e as { status?: number }).status ?? 0) ? {} : { landing: "failed" }; }
}

type Page = { results?: string; seed?: string };
/**
 * The page an earlier test of the same search showed, so two ads are met among the same others and in the same places: its results,
 * or none when it used the built-in page, and its seed. Null when this team has no such test, and a page may then be written.
 */
async function earlierPage(here: Here, uuid: string | undefined, ad: SearchAd, own: Own): Promise<Page | null> {
  if (!uuid) return null;
  try {
    const stored = await cloud("runs.get", { token: here.token, team: here.team as never, uuid }), before = (JSON.parse(stored.body) as { setup: { subject?: Subject } }).setup.subject;
    if (before?.type !== "searchAd" || oneLine(before.title).toLowerCase() !== ad.term.toLowerCase()) return null;
    const { results, seed } = before.fields;
    // The business may have a new name since, which must not turn up among the others.
    if (results && !fitResults(JSON.parse(results), own, ad.term)) return null;
    return { ...(results ? { results } : {}), ...(seed ? { seed } : {}) };
  } catch { return null; }
}

/** Where a start keeps the page it paid for, and the one an earlier try of it kept. */
export type Kept = { page: string | null; keep(page: string): Promise<unknown> };
/** The written page in what an earlier try kept, when it was for this search and still fits. A reused Idempotency-Key can bring another ad's. */
function keptPage(kept: string | null | undefined, ad: SearchAd, own: Own): string | null {
  try {
    const { term, results } = JSON.parse(kept ?? "null") as { term: string; results: string };
    return term === ad.term && fitResults(JSON.parse(results), own, term) ? results : null;
  } catch { return null; }
}
const ownOf = (subject: Subject): Own => ({ host: subject.fields.brand ?? "", business: readAd(subject).business });
/** Whether a stored search ad test can be shown again on the page it had: one written for it that still fits, or the built-in one, which its seed draws again. */
export function pageFits(subject: Subject): boolean {
  if (!subject.fields.results) return true;
  try { return fitResults(JSON.parse(subject.fields.results), ownOf(subject), readAd(subject).term) !== null; } catch { return false; }
}
/** A new page for a stored search ad test whose own can't be read: the one an earlier try kept, or one written now. Null when it can't be written, and the scene then draws its built-in page. */
export async function anotherPage(here: Here, model: string, subject: Subject, kept: Kept): Promise<string | null> {
  const ad = readAd(subject), own = ownOf(subject), again = keptPage(kept.page, ad, own);
  if (again) return again;
  const results = await writtenResults(here, model, ad, own, new AbortController().signal);
  if (results) await kept.keep(JSON.stringify({ term: ad.term, results })).catch(() => {});
  return results;
}
/** How long a start waits for what it paid for to be kept, in seconds. The cloud client itself would wait 30. */
const KEEP_SECONDS = 3;
/** Waits for `keeping`, but not for long: a start that isn't tried again never needs what was kept. */
export async function keptSoon(keeping: Promise<unknown> | undefined): Promise<void> {
  if (!keeping) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([keeping, new Promise((done) => { timer = setTimeout(done, KEEP_SECONDS * 1000); })]); } finally { clearTimeout(timer); }
}
/** `called`: a page was asked of Claude, so its cost counts. `unread`: `resultsOf` named a test whose page couldn't be used. */
export type AdStart = { subject: Subject; called: boolean; unread: boolean };

/**
 * A search ad test's subject. Refuses first; then reads the landing page and writes the results page at the same time, since
 * nothing the landing page does can refuse the start. Both are over within WAIT_SECONDS, and keeping the page within KEEP_SECONDS more.
 */
export async function adSubject(here: Here, input: StartInput, s: Asked, model: string | undefined, kept?: Kept): Promise<AdStart> {
  const subject = checkedAd(input, s), ad = readAd(subject), own: Own = { host: subject.fields.brand!, business: ad.business };
  const late = new AbortController(), timer = setTimeout(() => late.abort(new Error("timed out")), WAIT_SECONDS * 1000);
  const after = <T,>(value: T) => new Promise<T>((done) => late.signal.addEventListener("abort", () => done(value), { once: true }));
  const from = s.fields?.resultsOf?.trim();
  let called = false, unread = Boolean(from), keeping: Promise<unknown> | undefined;
  const page = async (): Promise<Page> => {
    const earlier = await earlierPage(here, from, ad, own);
    if (earlier) { unread = false; return earlier; }
    const again = keptPage(kept?.page, ad, own);
    if (again) return { results: again };
    if (!model || here.chat || late.signal.aborted) return {};
    called = true;
    const results = await writtenResults(here, model, ad, own, late.signal);
    // Kept at once, while the landing page may still be loading. Not being able to doesn't stop the start.
    if (results) keeping = kept?.keep(JSON.stringify({ term: ad.term, results })).catch(() => {});
    return results ? { results } : {};
  };
  try {
    const [landing, shown] = await Promise.all([
      Promise.race([landingFields(ad.finalUrl), after<Record<string, string>>({ landing: "failed" })]),
      Promise.race([page().catch((): Page => ({})), after<Page>({})]),
    ]);
    await keptSoon(keeping);
    // A seed that was asked for wins over the earlier test's.
    return { subject: { ...subject, fields: { ...subject.fields, ...landing, ...shown, ...(s.fields?.seed ? { seed: s.fields.seed } : {}) } }, called, unread };
  } finally { clearTimeout(timer); }
}
