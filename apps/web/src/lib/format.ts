export const DOLLAR = 1_000_000;
/** Real money, from micro-dollars: a package's price, and for the platform owner what Claude cost. What a team has, uses or limits is in credits. */
export const money = (micro: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(micro / DOLLAR);
export const when = (at: number | string) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(at));
export const day = (at: number | string) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(at));
export const plural = (n: number, one: string, many = /\bperson$/.test(one) ? one.replace(/person$/, "people") : `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
export const initials = (name: string) => name.split(" ").filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();

// Credits. The books count 10,000 for one credit, and a limit or an estimate counts 1 for a hundred.

const CREDIT = 10_000, counted = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "credit" : "credits"}`;
/** What a team has, from the books. Rounded down, so it never promises a credit that isn't there. */
export const credits = (micro: number) => counted(Math.floor(micro / CREDIT));
/** The same without the word, for a narrow place that says it already. */
export const creditNumber = (micro: number) => Math.floor(micro / CREDIT).toLocaleString("en-US");
/** What something used, from the books. Rounded up, so a small action never reads as free. */
export const used = (micro: number) => (micro > 0 && micro < CREDIT ? "less than 1 credit" : counted(Math.max(0, Math.ceil(micro / CREDIT))));
/** A limit, which is a whole number of credits. */
export const limitSaid = (units: number) => counted(Math.round(units * 100));
const stepOf = (n: number) => (n < 20 ? 1 : n < 100 ? 5 : n < 1000 ? 10 : 50);
/** An estimate as a round number of credits. */
export const rounded = (units: number) => { const n = units * 100, step = stepOf(n); return Math.max(1, (step >= 10 ? Math.round(n / step) : Math.ceil(n / step - 1e-9)) * step); };
/** The most something can take, in words. Rounded up, as it is a promise, but never past the limit where it stops. */
export const mostSaid = (units: number, limit = Infinity) => { const n = units * 100, step = stepOf(n); return limitSaid(Math.min(limit, Math.max(1, Math.ceil(n / step - 1e-9) * step) / 100)); };
/** An estimate in words, to follow "It costs". */
export const about = (units: number) => (units < 0.01 ? "less than 1 credit" : `about ${counted(rounded(units))}`);
/** The most beside an estimate, or null where that is the same number and saying it twice would only make people look for a difference. */
export const mostBeside = (likely: number, most: number, limit = Infinity) => { const said = mostSaid(most, limit); return about(likely) === `about ${said}` ? null : `At most ${said}`; };
/** The same to stand alone. */
export const About = (units: number) => { const s = about(units); return s.charAt(0).toUpperCase() + s.slice(1); };
