// The pay in a job post, read from whatever an employer typed: one amount or range, its currency and what it is paid for.
const GROUP = String.raw`\d{1,3}(?:(?:,\d{2})+,\d{3}|(?:,\d{3})+|(?:\.\d{3})+|(?:[ \u00a0\u202f]\d{3})+|(?:['’]\d{3})+)(?:[.,]\d{2})?`;
const NUM = String.raw`(?<![\d.,])(?:${GROUP}|\d{1,9}(?:[.,]\d{1,2})?)(?: ?(?:k|lpa|lakhs?|lacs?))?(?![\p{L}\d]|[.,]\d)`;
const MONEY = String.raw`(?:(?:\p{Lu}{1,2})?\$|[£€₹¥₺₽₩₦₱]|rs\.?|ksh|zł|kr|(?<!\p{L})(?:gbp|eur|usd|inr|cad|aud|nzd|sgd|hkd|kes|zar|ngn|chf|sek|nok|dkk|pln|czk|aed|sar|jpy|brl|mxn|bdt|pkr)(?!\p{L}))`;
const UNIT = String.raw`(?:hours?|hr|h|days?|weeks?|wk|months?|mo|years?|yr|annum|stunde|std|tag|woche|monat|jahr|heure|jour|semaine|mois|an|hora|d[ií]a|semana|mes|año)(?!\p{L})`;
const PER = String.raw`(?: ?(?:gross|brutto|brut|netto|net)(?!\p{L}))?(?: ?\/ ?${UNIT}| (?:an?|per|pro|par|por|im|al|au|each) ${UNIT}| p\.?a\.?(?!\p{L})| (?:hourly|daily|weekly|monthly|yearly|annually)(?!\p{L}))`;
const TO = String.raw` ?(?:-|–|—|to|bis|à) ?`;
const range = (one: string) => `${one}(?:${TO}${one})?`;
const PRICED = `(?:${range(`${MONEY} ?${NUM}`)}(?: ?${MONEY})?|${MONEY} ?${range(NUM)}|${range(`${NUM} ?${MONEY}`)}|${range(NUM)} ?${MONEY})`;
/** Read in this order: an amount with a currency and a period says more than an earlier bonus does. */
const FULL = new RegExp(`${PRICED}${PER}`, "iu"), COIN = new RegExp(PRICED, "iu"), PERIOD = new RegExp(`${range(NUM)}${PER}`, "iu");
const MOST = 300;

/** The amount of the first number of a pay, without its grouping: 24000 for "£24,000" and 3200 for "€3.200". */
export const amountOf = (n: string): number => {
  const cents = /^(\d.*\D\d{3})[.,]\d{2}$/.exec(n);
  const whole = cents ? cents[1]! : n;
  return /\D\d{3}$/.test(whole) ? Number(whole.replace(/\D/g, "")) : Number(whole.replace(",", "."));
};
/** The pay as it was typed, without anything said around it. Empty when no amount can be read. */
export function payIn(said: string): string {
  const text = said.slice(0, MOST).replace(/\s+/g, " ");
  const priced = (FULL.exec(text) ?? COIN.exec(text))?.[0];
  if (priced) return priced.trim();
  // Without a currency, "37.5 per week" is hours. Only a larger number is pay.
  const plain = PERIOD.exec(text)?.[0] ?? "";
  return plain && amountOf(/\d(?:[\d.,'’ ]*\d)?/.exec(plain)![0].trim()) >= 100 ? plain.trim() : "";
}

const EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u200d\ufe0f\u20e3]/gu;
const escaped = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The job a post's title names, without its pay, its company, emoji, brackets and anything after a dash or a bar. Empty when nothing is left. */
export function jobIn(title: string, company = ""): string {
  const own = company.trim().toLowerCase(), at = own ? new RegExp(`(?: (?:at|for|with|bei|chez)| ?@) ?${escaped(own)}(?!\\p{L})`, "giu") : null;
  const text = title.slice(0, MOST).replace(/[([{][^()[\]{}]*[)\]}]/g, " ").replace(/(?<!\p{L})[mwfdhx]\/[mwfdhx](?:\/[mwfdhx])?(?!\p{L})/giu, " ").replace(/\s+/g, " ");
  for (const part of (at ? text.replace(at, " ") : text).split(/ [-–—] ?|[–—]|[|•·]/)) {
    let said = part;
    for (let pay = payIn(said); pay; pay = payIn(said)) said = said.replace(new RegExp(`(?:(?:up to|from) )?${escaped(pay)}`, "i"), " ");
    said = said.replace(EMOJI, " ").replace(/\s+/g, " ").replace(/^[\s,.:;/&]+|[\s,.:;/&-]+$/g, "");
    if (/\p{L}/u.test(said) && said.toLowerCase() !== own) return said;
  }
  return "";
}
