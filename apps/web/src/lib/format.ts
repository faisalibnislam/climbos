export const DOLLAR = 1_000_000;
/** Micro-dollars as money. Small amounts keep the cents that matter. */
export const money = (micro: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(micro / DOLLAR);
export const when = (at: number | string) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(at));
export const day = (at: number | string) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(at));
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
export const initials = (name: string) => name.split(" ").filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
/** The dollars a test costs in credit. Claude's price plus half, unless the team pays Anthropic itself. */
export const about = (dollars: number) => (dollars < 1 ? "Under $1" : `About $${Math.round(dollars)}`);
