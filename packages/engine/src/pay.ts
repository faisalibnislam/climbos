// The pay in a job post, read from whatever an employer typed: one amount or range, its currency and what it is paid for.
// The patterns are sources for expressions with the flags "iu".

const SHORT_PER = String.raw`(?:p\.? ?[hadwm]|pcm)(?!\p{L})`;
/** A number as people type one: its thousands marked with commas, dots, spaces, apostrophes or the Indian way, with cents, and "k" or "lakh" after it. */
export const PAY_NUMBER = String.raw`(?<![\d.,])(?:\d{1,3}(?:(?:,\d{2})+,\d{3}|(?:,\d{3})+|(?:\.\d{3})+|(?:[ \u00a0\u202f]\d{3})+|(?:['’]\d{3})+)(?:[.,]\d{2})?|\d{1,9}(?:[.,]\d{1,2})?)(?: ?(?:k|lpa|lakhs?|lacs?))?(?![.,]?\d)(?=${SHORT_PER}|\P{L}|$)`;
const SIGN = String.raw`(?:(?:(?<!\p{L})\p{L}{1,2})?\p{Sc})`;
// The rand's R is a letter, so it counts only before a number of pay's size.
const LETTERS = String.raw`(?:(?<!\p{L})(?:usd|eur|gbp|cad|aud|nzd|chf|jpy|inr|sek|nok|dkk|pln|czk|huf|sgd|hkd|aed|sar|zar|ngn|kes|bdt|pkr|brl|mxn|myr|php|rs\.?|ksh|kr\.?|rm|zł|kč|ft|sfr\.?|dollars?|euros?|pounds?|rupees?|francs?|kroner|kronor)(?!\p{L})|(?<!\p{L})r(?= ?(?:\d{2,3}[ ,.\u00a0]?\d{3}|\d{2,4} ?(?:p\/|per|an? ))))`;
/** A currency's sign, code or name, or the ",-" of a price written in Europe. */
export const PAY_CURRENCY = String.raw`(?:${SIGN}|${LETTERS}|,[-–]{1,2})`;
const UNIT = String.raw`(?:hours?|hrs?|h|days?|weeks?|wk|months?|mo|years?|yrs?|annum|stunde|std|tag|woche|monat|jahr|heure|jour|semaine|mois|an|année|hora|d[ií]a|semana|mes|m[eê]s|año|ano|ora|mese|anno|giorno|uur|dag|maand|jaar|time(?:n|r)?|timmen?|uke|vecka|måned(?:en)?|månad(?:en)?|mån|mnd|år(?:et)?|godz(?:inę)?|miesiąc|mies|rok)(?!\p{L})`;
/** What a pay is for, after the amount: "/hr", " an hour", " pcm", " p/h", " monatlich". */
export const PAY_PERIOD = String.raw`(?: ?\/ ?${UNIT}| ?p\/ ?[hadwm](?!\p{L})| (?:an?|per|pro|par|por|al|alla|all['’]|im|in der|je|i|om|au|à la|each|every|za|na) ?${UNIT}| ?${SHORT_PER}| (?:hourly|daily|weekly|fortnightly|monthly|yearly|annually|annual|stündlich|monatlich|jährlich|annuel(?:le)?s?|mensuel(?:le)?s?|anual(?:es)?|mensual(?:es)?|maandelijks)(?!\p{L}))`;

const N = PAY_NUMBER, BEFORE = String.raw`(?:(?:${SIGN}|${LETTERS}) ?){1,2}`, AFTER = String.raw` ?(?:(?:\p{L}{1,2})?\p{Sc}(?!\d)|${LETTERS}(?! ?\d)|,[-–]{1,2}(?: ?\p{Sc})?)`;
const TO = String.raw` ?(?:-|–|—|(?<!\p{L})(?:to|up to|bis|bis zu|à|a|tot|til|till)(?!\p{L})) ?`, GROSS = String.raw`(?: (?:gross|brutto|brut|net|netto|bruto|neto|lordi|netti)(?!\p{L}))`;
const SUM = new RegExp(`(?<one>${BEFORE}${N}(?:${AFTER})?|${N}${AFTER}|${N})(?:${TO}(?<two>(?:${BEFORE})?${N}(?:${AFTER})?))?(?<per>${GROSS}?${PAY_PERIOD}|${GROSS})?`, "giu");
const MONEY = new RegExp(`${PAY_CURRENCY}|lpa|lakhs?|lacs?`, "iu"), PERIOD = new RegExp(PAY_PERIOD, "iu"), STARTS = new RegExp(`^(?:${BEFORE})`, "iu"), DIGITS = /\d(?:[\d.,'’ \u00a0\u202f]*\d)?/;
const MOST = 300;

/** The amount of one number, without its marks: 24000 for "£24,000" and 3200 for "€3.200". */
export const amountOf = (n: string): number => {
  const cents = /^(\d.*\D\d{3})[.,]\d{2}$/.exec(n), whole = cents ? cents[1]! : n;
  return /\D\d{3}$/.test(whole) ? Number(whole.replace(/\D/g, "")) : Number(whole.replace(",", "."));
};
const numberIn = (t: string) => amountOf(DIGITS.exec(t)?.[0] ?? "0"), worth = (t: string) => numberIn(t) * (/\dk| k/i.test(t) ? 1000 : 1);

/** An amount in a text, from `at` to `end`. */
export type Sum = { at: number; end: number; period: boolean };
/** Every amount of money in a text, or number with a period of pay's size. */
export function sumsIn(text: string): Sum[] {
  return [...text.matchAll(SUM)].flatMap((m) => {
    const { one = "", two, per = "" } = m.groups!, after = text.slice(m.index + m[0].length);
    let said = m[0], paid = per;
    // "£12 - 40 hours" and "5 - £30,000" are no ranges.
    if (two !== undefined && ((worth(two) < worth(one) && numberIn(two) < numberIn(one)) || (!per && /^ ?(?:hours?|hrs?|days?|shifts?|weeks?|people|%)/i.test(after)) || (!MONEY.test(one) && STARTS.test(two)))) {
      if (!MONEY.test(one)) return MONEY.test(two) ? [{ at: m.index + m[0].indexOf(two, one.length), end: m.index + m[0].length, period: PERIOD.test(per) }] : [];
      said = one; paid = "";
    }
    // Without a currency, "37.5 per week" is hours. Only a larger number is pay.
    if (!MONEY.test(said.slice(0, said.length - paid.length)) && !(PERIOD.test(paid) && numberIn(one) >= 100)) return [];
    return [{ at: m.index, end: m.index + said.trimEnd().length, period: PERIOD.test(paid) }];
  });
}

const EXTRA = String.raw`(?:bonus(?:es)?|commission|allowances?|budget|vouchers?|discount|tips|fund|premium|supplement|weighting)`, KIND = String.raw`(?:joining|sign(?:ing)?[ -]?on|signing|welcome|referral|retention|annual|yearly|quarterly|monthly|performance|attendance|training|learning|travel|car|meal|clothing|relocation|christmas|holiday|one[- ]off|cash|golden|wellness|loyalty|night|evening|weekend|shift|overtime|unsocial hours|inner|outer|london)`;
const NOT_PAY = [new RegExp(String.raw`(?<!\p{L})${EXTRA}[ :(-]{1,3}(?:(?:of|up to|worth|is|from|around) ){0,2}$`, "iu"), new RegExp(String.raw`^[ -]?(?:${KIND} ){0,2}${EXTRA}(?!\p{L})`, "iu")];
const TARGET = [/(?<!\p{L})(?:ote|on[- ]target earnings)[ :(-]{1,3}(?:(?:of|up to|is) ){0,2}$/iu, /^[ -]?(?:ote|on[- ]target)(?!\p{L})/iu], BASIC = [/(?<!\p{L})(?:basic|base)(?: (?:salary|pay|of|is))*[ :(-]{1,3}$/iu, /^[ -]?(?:basic|base)(?!\p{L})/iu];
const near = ([before, after]: RegExp[], text: string, s: Sum) => before!.test(text.slice(Math.max(0, s.at - 40), s.at)) || after!.test(text.slice(s.end, s.end + 40));
/** "Hourly rate: £14" names its period first. */
const FIRST = /(?<!\p{L})(hourly|daily|weekly|monthly|annual|yearly) (?:rate|pay|salary|wages?|gross)(?: (?:of|is|from))?\W{0,3}$/iu, SAID: Record<string, string> = { hourly: "hour", daily: "day", weekly: "week", monthly: "month", annual: "year", yearly: "year" };

/** The pay as it was typed, without anything said around it. A bonus isn't pay, and a basic pay comes before what could be earned with it. Empty when no amount can be read. */
export function payIn(said: string): string {
  const text = said.slice(0, MOST).replace(/\s+/g, " ").replace(/(between [^\p{L}]{1,20}(?:k|pounds|euros|dollars)? ?)and (?=\P{L})/iu, "$1to ");
  const all = sumsIn(text).filter((s) => !near(NOT_PAY, text, s)), paid = all.filter((s) => !near(TARGET, text, s));
  const best = paid.find((s) => near(BASIC, text, s)) ?? paid.find((s) => s.period) ?? paid[0] ?? all[0];
  if (!best) return "";
  const first = best.period ? null : FIRST.exec(text.slice(0, best.at));
  return text.slice(best.at, best.end).trim() + (first ? ` per ${SAID[first[1]!.toLowerCase()]}` : "");
}
