// The languages a report or a translated website can be in. On its own, because the figures need it and `language.ts` leads back to them.
import { completed, type Run } from "./types.ts";

/** What a report can be translated to. */
export const languages: { id: string; title: string; own: string }[] = ([
  ["ar", "Arabic", "العربية"], ["bn", "Bengali", "বাংলা"], ["zh", "Chinese (simplified)", "简体中文"], ["cs", "Czech", "Čeština"], ["da", "Danish", "Dansk"], ["nl", "Dutch", "Nederlands"], ["fi", "Finnish", "Suomi"], ["fr", "French", "Français"], ["de", "German", "Deutsch"],
  ["el", "Greek", "Ελληνικά"], ["he", "Hebrew", "עברית"], ["hi", "Hindi", "हिन्दी"], ["id", "Indonesian", "Bahasa Indonesia"], ["it", "Italian", "Italiano"], ["ja", "Japanese", "日本語"], ["ko", "Korean", "한국어"], ["nb", "Norwegian", "Norsk"], ["pl", "Polish", "Polski"],
  ["pt", "Portuguese (Brazil)", "Português"], ["ro", "Romanian", "Română"], ["ru", "Russian", "Русский"], ["es", "Spanish", "Español"], ["sv", "Swedish", "Svenska"], ["th", "Thai", "ไทย"], ["tr", "Turkish", "Türkçe"], ["uk", "Ukrainian", "Українська"], ["ur", "Urdu", "اردو"], ["vi", "Vietnamese", "Tiếng Việt"],
] as const).map(([id, title, own]) => ({ id, title, own }));
/** Who read a translated website, said under the verdict of every version of its report. Null for other tests, and when nobody finished. */
export function translatedLine(run: Run): string | null {
  const { translated } = run.setup, language = translated && languages.find((l) => l.id === translated.language)?.title.replace(/ \(.*/, ""), n = completed(run).length;
  return language && n > 0 ? `Read by ${n === 1 ? "1 person" : `${n} people`} whose first language is ${language}.` : null;
}
