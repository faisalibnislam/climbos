// Which language a visitor's browser asks websites for.
import type { Persona } from "./types.ts";

const TAGS: Record<string, string> = {
  arabic: "ar", bengali: "bn", bulgarian: "bg", catalan: "ca", chinese: "zh-CN", croatian: "hr", czech: "cs", danish: "da", dutch: "nl", estonian: "et", farsi: "fa", filipino: "fil", finnish: "fi", french: "fr", german: "de", greek: "el",
  gujarati: "gu", hebrew: "he", hindi: "hi", hungarian: "hu", indonesian: "id", italian: "it", japanese: "ja", kannada: "kn", kikuyu: "ki", korean: "ko", latvian: "lv", lithuanian: "lt", malay: "ms", malayalam: "ml", mandarin: "zh-CN", marathi: "mr",
  norwegian: "nb", persian: "fa", polish: "pl", portuguese: "pt", punjabi: "pa", romanian: "ro", russian: "ru", serbian: "sr", slovak: "sk", slovenian: "sl", spanish: "es", swahili: "sw", swedish: "sv", tagalog: "fil", tamil: "ta", telugu: "te", thai: "th",
  turkish: "tr", twi: "ak", ukrainian: "uk", urdu: "ur", vietnamese: "vi", yoruba: "yo", zulu: "zu",
};
/** Where a language differs enough between countries that websites have both. */
const REGIONS: Record<string, Record<string, string>> = { es: { spain: "es-ES", mexico: "es-MX", argentina: "es-AR", colombia: "es-CO", chile: "es-CL", peru: "es-PE" }, pt: { brazil: "pt-BR", portugal: "pt-PT" }, fr: { canada: "fr-CA", france: "fr-FR" }, "zh-CN": { taiwan: "zh-TW", "hong kong": "zh-HK" } };
export function localeOf(p: Persona) {
  const word = p.language.toLowerCase().split(/[\s,(/]+/).find((w) => TAGS[w]), tag = word ? TAGS[word]! : "en-US";
  return REGIONS[tag]?.[p.country.trim().toLowerCase()] ?? tag;
}
