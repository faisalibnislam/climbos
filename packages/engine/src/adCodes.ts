// The codes in an ad that Google or Meta fills in when it shows it, such as {KeyWord:Boots} or {{product.name}}. Nobody ever sees the code, so a test puts in what people would see before it starts.
import type { Run, Subject } from "./types.ts";

/** A code as it is written, and what people see there. Null when only the sender or the ad network knows. */
export type AdCode = { raw: string; shown: string | null };
/** Whether an ad network fills in codes in this kind of ad. */
export const takesCodes = (type: string | undefined) => type === "searchAd" || type === "socialAd";

const GOOGLE = /\{(=?)\s*([^{}\n]+?)\s*\}/g, META = /\{\{\s*([^{}\n]+?)\s*\}\}/g;
/** What stands behind the colon is the default: Google shows it as it was typed when it has nothing better, whatever the casing of the code. */
const SWAP = /^(?:keyword|param\d+|customizer\.[^:]+|location\s*\([^()]*\)|if\s*\(.*\)|(?:global_)?countdown\s*\(.*\))\s*(?::(.*))?$/i;
/** The time left as Google counts it down: in days, then hours, then minutes. Null once it has passed. */
function left(inside: string, now: Date): string | null {
  const [, y, mo, d, h, mi, s = "0"] = /(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(inside)?.map(String) ?? [];
  const minutes = (Date.UTC(+y!, +mo! - 1, +d!, +h!, +mi!, +s || 0) - now.getTime()) / 60_000, language = /["',\s]([a-z]{2}(?:[-_][a-z]{2})?)["'\s]*(?:,|$)/i.exec(inside)?.[1]?.replace("_", "-") ?? "en";
  if (!(minutes > 0)) return null;
  const [n, unit] = minutes >= 1440 ? [minutes / 1440, "day"] : minutes >= 60 ? [minutes / 60, "hour"] : [Math.max(1, minutes), "minute"];
  return new Intl.NumberFormat(language, { style: "unit", unit, unitDisplay: "long" }).format(Math.floor(n));
}
function google(raw: string, equals: string, body: string, now: Date): AdCode | null {
  const m = SWAP.exec(body);
  // The older form reads any table of the account's own, such as {=Sale.price}.
  if (!m) return equals && /^[\w ]+\.[\w ]+(?::.*)?$/.test(body) ? { raw, shown: /:(.*)$/.exec(body)?.[1]?.trim() ?? null } : null;
  const time = /^(?:global_)?countdown\s*\((.*?)\)/i.exec(body);
  return { raw, shown: (time && left(time[1]!, now)) ?? m[1]?.trim() ?? null };
}
/** A field of the shop's catalog. A test has no catalog, so the product gets a plain stand-in, and what has none is left out. */
function meta(raw: string, body: string, brand: string): AdCode {
  const field = /^product\.(\w+)/i.exec(body)?.[1]?.toLowerCase();
  return { raw, shown: !field ? null : /^(name|title)$/.test(field) ? "this product" : /price$/.test(field) ? "the listed price" : field === "brand" ? brand || "this brand" : "" };
}
const PARTS = ["headlines", "descriptions", "sitelinks", "path1", "path2", "business"];
const wordsOf = (s: Pick<Subject, "type" | "text" | "fields">): string[] => (s.type === "searchAd" ? PARTS.map((k) => s.fields[k] ?? "") : [s.text ?? "", s.fields.headline ?? ""]);
/** Every code in an ad's words, once each, in the order they come. */
export function codesIn(s: Pick<Subject, "type" | "text" | "fields">, now = new Date()): AdCode[] {
  if (!takesCodes(s.type)) return [];
  const all = wordsOf(s).flatMap((t) => (s.type === "searchAd" ? [...t.matchAll(GOOGLE)].flatMap((m) => google(m[0], m[1]!, m[2]!, now) ?? []) : [...t.matchAll(META)].map((m) => meta(m[0], m[1]!, (s.fields.name || s.fields.brand || "").trim()))));
  return [...new Map(all.map((c) => [c.raw, c])).values()];
}
/** The ad with every code in place of which people see something. `all` is what the person says stands there. `left` are the codes nobody has words for. */
export function fillAd(subject: Subject, all: Record<string, string> = {}, now = new Date()): { subject: Subject; left: string[] } {
  const codes = codesIn(subject, now).map((c) => ({ raw: c.raw, shown: all[c.raw]?.replace(/\s+/g, " ").trim() || c.shown }));
  if (!codes.length) return { subject, left: [] };
  const known = new Map(codes.flatMap((c) => (c.shown === null ? [] : [[c.raw, c.shown] as const]))), before = stoodIn(subject);
  const put = (t: string) => t.split("\n").map((line) => {
    const said = line.replace(subject.type === "searchAd" ? GOOGLE : META, (raw: string, ...rest) => {
      const shown = known.get(raw) ?? raw, at = rest.find((x) => typeof x === "number") as number;
      // A stand-in that starts a sentence starts with a capital.
      return subject.type === "socialAd" && !all[raw] && /(?:^|[.!?:]\s+)$/.test(line.slice(0, at)) ? shown.charAt(0).toUpperCase() + shown.slice(1) : shown;
    });
    return said === line ? line : said.replace(/[ \t]{2,}/g, " ").replace(/ +([.,!?;:])/g, "$1").trim();
  }).join("\n").trim();
  const fields = { ...subject.fields };
  for (const k of subject.type === "searchAd" ? PARTS : ["headline"]) if (fields[k]) fields[k] = put(fields[k]);
  if (known.size) fields.stoodIn = JSON.stringify([...before, ...known]);
  return { subject: { ...subject, ...(subject.type === "socialAd" && subject.text ? { text: put(subject.text) } : {}), fields }, left: codes.flatMap((c) => (c.shown === null ? [c.raw] : [])) };
}
/** Each code of a started ad with what people saw there. A version whose words were changed since keeps only those still in it. Empty for an ad without codes, and for tests from before they were filled in, whose people saw the codes. */
function stoodIn(subject: Subject | undefined): [raw: string, shown: string][] {
  if (!subject?.fields.stoodIn) return [];
  const words = wordsOf(subject).join("\n").toLowerCase();
  try { return (JSON.parse(subject.fields.stoodIn) as [string, string][]).filter(([, shown]) => words.includes(shown.toLowerCase())); } catch { return []; }
}
/** Why an ad whose codes nobody can fill in doesn't start. The form and the server say the same. */
export const unknownCodes = (type: string, left: string[]) => `Only ${type === "searchAd" ? "Google" : "the ad network"} knows what stands for ${left.slice(0, 3).join(" and ")}. Say what people see there, or take it out of the ad.`;
const list = new Intl.ListFormat("en-US", { type: "conjunction" }), MOST = 4;
/** Said in a report when people were shown a stand-in. Null when nobody was. */
export function stoodInNote(run: Pick<Run, "setup">): string | null {
  const { subject } = run.setup, all = stoodIn(subject), more = all.length - MOST;
  if (!all.length) return null;
  return `${subject!.type === "searchAd" ? "Google" : "The ad network"} fills in parts of this ad when it shows it. Here people saw ${list.format([...all.slice(0, MOST).map(([raw, shown]) => `${shown ? `“${shown}”` : "nothing"} for ${raw}`), ...(more > 0 ? [`stand-ins for ${more} more`] : [])])}.`;
}
