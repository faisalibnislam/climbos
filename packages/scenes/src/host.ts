// The name of an international address as a person reads it. One that could pass for another stays in its xn-- form, as
// browsers do it, and so does anything unsure. Server only (node:url).
import { domainToASCII, domainToUnicode } from "node:url";

/** The accented letters a country's own language writes. Anywhere else an accent can stand in for a plain letter. */
const ACCENTS: Record<string, string> = {
  de: "äöüß", at: "äöüß", ch: "äöüéèàç", fr: "àâçéèêëîïôùûüÿœæ", es: "áéíóúüñ", pt: "áàâãçéêíóôõú", br: "áàâãçéêíóôõú", it: "àèéìòù",
  se: "åäö", fi: "åäö", no: "æøå", dk: "æøå", pl: "ąćęłńóśźż", cz: "áčďéěíňóřšťúůýž", hu: "áéíóöőúüű", is: "áðéíóúýþæö", tr: "çğöşü",
};
/** Scripts that don't read as Latin. One name keeps to one of them, except that Japanese writes three together and Korean two. */
const SCRIPTS = ["Cyrillic", "Greek", "Arabic", "Hebrew", "Thai", "Devanagari", "Bengali", "Tamil", "Telugu", "Gujarati", "Gurmukhi", "Kannada", "Malayalam", "Hangul"]
  .map((s) => new RegExp(String.raw`^(?:\p{Script=${s}}|[\p{M}0-9-])+$`, "u"))
  .concat([/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々ー0-9-]+$/u, /^[\p{Script=Han}\p{Script=Hangul}0-9-]+$/u]);
/** Cyrillic and Greek letters that look like Latin ones. A name made of nothing else can read as an English word. */
const LOOKALIKE = /^[асԁеһіјӏорԛѕԝхуьъҽпгѵѡкмтнвαικνορτυχωηγ0-9-]+$/u;

function plain(label: string, country: string): boolean {
  if (/^[a-z0-9_-]*$/.test(label)) return true;
  if ([...label].every((c) => /[a-z0-9-]/.test(c) || ACCENTS[country]?.includes(c))) return true;
  // Full-width and other styled forms of a letter are never taken as they are.
  return label === label.normalize("NFKC") && !LOOKALIKE.test(label) && SCRIPTS.some((s) => s.test(label));
}

/** `host` in readable form, or in its xn-- form when it isn't plainly safe to read. */
export function readableHost(host: string): string {
  const ascii = domainToASCII(host), read = ascii && domainToUnicode(ascii);
  if (!read) return host;
  const labels = read.split("."), country = labels.filter(Boolean).at(-1)!;
  return labels.every((l) => plain(l, country)) ? read : ascii;
}
