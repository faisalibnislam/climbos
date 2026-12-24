// How problems are ordered and copied, and how addresses compare.

const WORST = ["critical", "high", "medium", "low"];
type Ranked = { severity: string; times: number; last: number; back: boolean };
/** Which problem to fix first: the worst, then one that came back, then the one seen most often, then the newest. */
export const worstFirst = (a: Ranked, b: Ranked) => WORST.indexOf(a.severity) - WORST.indexOf(b.severity) || Number(b.back) - Number(a.back) || b.times - a.times || b.last - a.last;
/** What Copy the fix copies: enough for someone who hasn't seen the report. */
export const fixText = (p: { host: string; project?: string | null; title: string; fix: string }) => `${p.title}\n${p.project ? `Project: ${p.project}` : `Website: ${p.host}`}${p.fix ? `\n\nHow to fix it: ${p.fix}` : ""}`;
/** Addresses compare without "www.", as the server counts them. */
export const bare = (host: string) => host.toLowerCase().replace(/^www\./, "");
