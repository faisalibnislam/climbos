// What a person's description may not say: it tells what someone does, never which group they belong to.
const GROUPS = /\b(?:muslims?|islam(?:ic)?|christians?|catholics?|protestants?|evangelicals?|pentecostals?|orthodox|hindus?|hinduism|buddhis(?:t|ts|m)|sikhs?|jains?|jew(?:s|ish)?|taoists?|shinto|atheists?|agnostics?|religious|devout|pious|spiritists?)\b/i;
const PARTIES = /\b(?:republicans?|democrats?|democratic party|conservatives?|liberals?|labou?r party|tory|tories|socialists?|communists?|left-wing|right-wing|leftists?|bjp|congress party|awami|bnp|jamaat|cdu|spd|afd|green (?:party|voter)s?|apc|pdp|bolsonar\w*|lula|trump\w*|biden|modi|hasina|ldp)\b/i;
/** Green is a color and greens are food. Only with a capital are they a party. */
const GREENS = /\bthe Greens\b/;
const SELF = /\b(?:woman|women|man|men|lady|gentleman|male|female|girl|boy|housewife|husband|wife|mother|father|mum|mom|dad|grandmother|grandfather|he|she|his|her|him)\b/i;
const PEOPLES = "Afghan Albanian Algerian American Angolan Argentine Argentinian Armenian Australian Austrian Azerbaijani Bahraini Bangladeshi Belarusian Belgian Beninese Bhutanese Bolivian Bosnian Botswanan Brazilian British Bulgarian Burkinabe Burmese Burundian Cambodian Cameroonian Canadian Chadian Chilean Chinese Colombian Congolese Croatian Cuban Cypriot Czech Danish Dominican Dutch Ecuadorian Egyptian Emirati English Eritrean Estonian Ethiopian Fijian Filipino Filipina Finnish French Gabonese Gambian Georgian German Ghanaian Greek Guatemalan Guinean Haitian Honduran Hungarian Icelandic Indian Indonesian Iranian Iraqi Irish Israeli Italian Ivorian Jamaican Japanese Jordanian Kazakh Kenyan Korean Kosovar Kuwaiti Kyrgyz Lao Latvian Lebanese Liberian Libyan Lithuanian Macedonian Malagasy Malawian Malaysian Maldivian Malian Maltese Mauritian Mexican Moldovan Mongolian Montenegrin Moroccan Mozambican Namibian Nepali Nepalese Nicaraguan Nigerian Nigerien Norwegian Omani Pakistani Palestinian Panamanian Paraguayan Peruvian Polish Portuguese Qatari Romanian Russian Rwandan Salvadoran Saudi Scottish Senegalese Serbian Singaporean Slovak Slovenian Somali Spanish Sudanese Surinamese Swedish Swiss Syrian Taiwanese Tajik Tanzanian Thai Togolese Tunisian Turkish Turkmen Ugandan Ukrainian Uruguayan Uzbek Venezuelan Vietnamese Welsh Yemeni Zambian Zimbabwean Aboriginal African Arab Asian Berber European Hispanic Kurdish Latina Latino Maori Roma Tribal Zulu Yoruba Igbo Hausa Kikuyu Luo Tamil Bengali Punjabi Malay Han";
const LANGUAGE_BEFORE = "simple|plain|basic|written|spoken|good|poor|clear|fluent|broken|formal|slow|in|into|from|speak|speaks|speaking|read|reads|reading|write|writes|writing|learn|learns|learning|understand|understands|of|with|and|or|between|prefers|knows|knowing|small|little|some|only|short", LANGUAGE_AFTER = "text|texts|word|words|version|versions|translation|translations|subtitles|page|pages|sentence|sentences|menu|menus|language|names|slowly|well|too|is|and|or";
/** Each word also with a capital, as at the start of a sentence. */
const either = (words: string) => words.split("|").flatMap((w) => [w, w[0]!.toUpperCase() + w.slice(1)]).join("|");
/**
 * Finds a nationality or an ethnic group, but not a language: "simple English helps" says how someone reads. `also` are the country's own first languages, which often name a people too.
 * Made when it is needed, because a browser that can't look behind would otherwise fail to load at all.
 */
export const peoples = (also: string[] = []): RegExp => {
  const names = [...new Set([...PEOPLES.split(" "), ...also.map((x) => x.replace(/\(.*\)/, "").trim()).filter((x) => /^[\p{L} '’-]{2,}$/u.test(x) && x !== "Other")])].join("|");
  return new RegExp(`(?<!\\b(?:${either(LANGUAGE_BEFORE)})\\s)\\b(?:${names})s?\\b(?!\\s+(?:${LANGUAGE_AFTER})\\b)|\\b(?:${names})\\s+(?:food|dish|dishes|tea|coffee|people|patriot|products|goods|brands|families|culture|traditions)\\b`);
};
/** A job without the words that say someone's religion or gender: "housewife" is a homemaker, "Catholic priest" a priest. */
export function plainJob(job: string): string {
  let t = job.replace(/\bhousewife\b/gi, "homemaker").replace(/\b(?:mother|father|mum|mom|dad)\b/gi, "parent").replace(/\b(?:woman|man|lady|girl|boy)\b/gi, "worker").replace(/\b(?:women|men)(?:'s|’s)?\b/gi, "").replace(/\b(?:fe)?male\b/gi, "");
  for (let i = 0; i < 6; i++) { const m = GROUPS.exec(t) ?? PARTIES.exec(t) ?? SELF.exec(t); if (!m) break; t = t.slice(0, m.index) + t.slice(m.index + m[0].length); }
  return t.replace(/\s+/g, " ").replace(/^[\s,-]+|[\s,-]+$/g, "") || "between jobs";
}
/** Why a text can't be used, or null. `home`, habits and temperament are all held to it. */
export function wrongWords(text: string, nationalities: RegExp = /$^/): string | null {
  for (const [why, re] of [["names a religion", GROUPS], ["names a party or a camp", PARTIES], ["names a party or a camp", GREENS], ["says their gender", SELF], ["names a nationality", nationalities]] as const) { const m = re.exec(text); if (m) return `${why}: “${m[0]}”`; }
  return null;
}
