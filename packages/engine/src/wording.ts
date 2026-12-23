// What a person's description may not say: it tells what someone does, never which group they belong to.
const GROUPS = /\b(?:muslims?|islam(?:ic)?|christians?|catholics?|protestants?|evangelicals?|pentecostals?|orthodox|hindus?|hinduism|buddhis(?:t|ts|m)|sikhs?|jains?|jew(?:s|ish)?|taoists?|shinto|atheists?|agnostics?|religious|devout|pious|spiritists?)\b/i;
const PARTIES = /\b(?:republicans?|democrats?|democratic party|conservatives?|liberals?|labou?r party|tory|tories|socialists?|communists?|left-wing|right-wing|leftists?|bjp|congress party|awami|bnp|jamaat|cdu|spd|afd|green (?:party|voter)s?|apc|pdp|bolsonar\w*|lula|trump\w*|biden|modi|hasina|ldp)\b/i;
/** Green is a color and greens are food. Only with a capital are they a party. */
const GREENS = /\bthe Greens\b/;
const SELF = /\b(?:woman|women|man|men|lady|gentleman|male|female|girl|boy|housewife|husband|wife|mother|father|mum|mom|dad|grandmother|grandfather|he|she|his|her|him)\b/i;
/** Why a text can't be used, or null. `home`, habits and temperament are all held to it. */
export function wrongWords(text: string, nationalities: RegExp = /$^/): string | null {
  for (const [why, re] of [["names a religion", GROUPS], ["names a party or a camp", PARTIES], ["names a party or a camp", GREENS], ["says their gender", SELF], ["names a nationality", nationalities]] as const) { const m = re.exec(text); if (m) return `${why}: “${m[0]}”`; }
  return null;
}
