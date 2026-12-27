// The money a price can be asked in. A list of our own, because browsers name currencies differently and some know more of them than others.
/** Code, name, and other words somebody might look for it by. US dollar first, then the ones most people sell in, then the rest by name. */
const LIST: [code: string, name: string, also?: string][] = [
  ["USD", "US dollar", "United States America"], ["EUR", "Euro", "Europe Austria Belgium Finland France Germany Greece Ireland Italy Netherlands Portugal Spain"], ["GBP", "British pound", "UK United Kingdom England Scotland Wales sterling"], ["CAD", "Canadian dollar", "Canada"], ["AUD", "Australian dollar", "Australia"],
  ["AED", "UAE dirham", "United Arab Emirates Dubai"], ["ARS", "Argentine peso", "Argentina"], ["BDT", "Bangladeshi taka"], ["BRL", "Brazilian real"], ["CHF", "Swiss franc", "Switzerland Liechtenstein"], ["CLP", "Chilean peso", "Chile"], ["CNY", "Chinese yuan", "China renminbi"], ["COP", "Colombian peso"], ["CZK", "Czech koruna", "Czechia"], ["DKK", "Danish krone", "Denmark"], ["EGP", "Egyptian pound"],
  ["GHS", "Ghanaian cedi", "Ghana"], ["HKD", "Hong Kong dollar"], ["HUF", "Hungarian forint", "Hungary"], ["IDR", "Indonesian rupiah"], ["ILS", "Israeli shekel"], ["INR", "Indian rupee"], ["JPY", "Japanese yen", "Japan"], ["KES", "Kenyan shilling"], ["KRW", "South Korean won"], ["KZT", "Kazakhstani tenge"], ["LKR", "Sri Lankan rupee"], ["MAD", "Moroccan dirham", "Morocco"], ["MXN", "Mexican peso", "Mexico"],
  ["MYR", "Malaysian ringgit"], ["NGN", "Nigerian naira"], ["NOK", "Norwegian krone", "Norway"], ["NPR", "Nepalese rupee"], ["NZD", "New Zealand dollar"], ["PEN", "Peruvian sol", "Peru"], ["PHP", "Philippine peso"], ["PKR", "Pakistani rupee"], ["PLN", "Polish zloty", "Poland"], ["QAR", "Qatari riyal"], ["RON", "Romanian leu"], ["RSD", "Serbian dinar"], ["SAR", "Saudi riyal", "Saudi Arabia"], ["SEK", "Swedish krona", "Sweden"],
  ["SGD", "Singapore dollar"], ["THB", "Thai baht", "Thailand"], ["TRY", "Turkish lira", "Türkiye"], ["TWD", "Taiwan dollar"], ["TZS", "Tanzanian shilling"], ["UAH", "Ukrainian hryvnia", "Ukraine"], ["UGX", "Ugandan shilling"], ["UYU", "Uruguayan peso"], ["VND", "Vietnamese dong", "Vietnam"], ["ZAR", "South African rand"],
];
export const CURRENCIES = LIST.map(([code]) => code);
/** What a currency is called. Empty is everybody's own. */
export const currencyTitle = (code: string): string => { const one = LIST.find(([c]) => c === code); return one ? `${one[1]} (${code})` : "Each in their own money"; };
/** The currencies whose code, name or country starts with every word typed, in the list's own order. */
export function findCurrency(typed: string): string[] {
  const want = typed.toLowerCase().split(/\s+/).filter(Boolean);
  return LIST.filter((one) => { const words = one.join(" ").toLowerCase().split(/\s+/); return want.every((w) => words.some((x) => x.startsWith(w))); }).map(([code]) => code);
}
