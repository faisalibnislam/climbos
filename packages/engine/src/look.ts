// What a report looks like around its charts: the hillside at the top, the contents that follow the reader, and the page they stand on.
// All of it is plain HTML and CSS, so a shared page and a saved file need no script and no other file.
import { faceOf } from "./faces.ts";
import { escapeHtml as e, leaveTone, pct, portrait, type FaceSource } from "./figures.ts";
import { leaveTitle } from "./kinds/index.ts";
import { completed, type Run, type Visit } from "./types.ts";

// The hillside

const LAST = 5;
/** Which of the six terraces a visitor got to: the top one is for those who left satisfied, the others go by how many steps they took. */
export function terrace(v: Visit, most: number) { return leaveTone(v.leaveReason) === "good" ? LAST : Math.min(LAST - 1, Math.floor(((v.steps.length - 1) / Math.max(1, most)) * LAST)); }
/** How high a terrace lies, in shares of the picture. */
const height = (n: number) => 0.78 - n * 0.092;
/** Rounded stairs across a sheet: every corner has the same radius, whatever the sheet's shape. */
function stairs(points: [number, number][], r: number, w: number, h: number) {
  let d = `M-9 ${h + 9}V${Math.round(points[0]![1])}`;
  for (let n = 1; n < points.length; n++) { const x = Math.round(points[n]![0]), a = Math.round(points[n - 1]![1]), b = Math.round(points[n]![1]), k = Math.min(r, (a - b) / 2); d += `H${x - k}Q${x} ${a} ${x} ${a - k}V${b + k}Q${x} ${b} ${x + k} ${b}`; }
  return `${d}H${w + 9}V${h + 9}Z`;
}
function sheet(w: number, h: number, name: string) {
  const r = 22, id = `rf-${name}`, hill = (from: number, rise: number, shift: number) => stairs(Array.from({ length: 7 }, (_, n) => [(n / 6) * w + shift, (from - n * rise) * h] as [number, number]), r, w, h);
  const main = stairs(Array.from({ length: 6 }, (_, n) => [(n / 6) * w, height(n) * h] as [number, number]), r, w, h);
  // Grain: noise cut off where the shade says how much of it to keep.
  const grain = (n: number) => `<filter id="${id}-${n}" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB"><feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="${n + 3}"/><feColorMatrix values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1.9 0 0 -0.45"/><feComposite in="SourceAlpha" operator="arithmetic" k2="1" k3="1" k4="-1"/><feComponentTransfer result="d"><feFuncA type="linear" slope="18"/></feComponentTransfer><feFlood class="rf-ink${n}"/><feComposite in2="d" operator="in"/></filter>`;
  const shade = (n: number, d: string, a: [number, number], b: [number, number], most: number) => `<linearGradient id="${id}-s${n}" gradientUnits="userSpaceOnUse" x1="${a[0] * w}" y1="${a[1] * h}" x2="${b[0] * w}" y2="${b[1] * h}"><stop stop-opacity="${most}"/><stop offset="1" stop-opacity="0"/></linearGradient><path d="${d}" fill="url(#${id}-s${n})" filter="url(#${id}-${n})"/>`;
  const back = hill(0.6, 0.085, -w * 0.05), front = hill(1.16, 0.075, w * 0.07);
  return `<svg class="rf-land rf-land-${name}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><defs>${[1, 2, 3].map(grain).join("")}</defs><path class="rf-h1" d="${back}"/>${shade(1, back, [0.5, 0], [0.42, 0.85], 0.85)}<path class="rf-h2" d="${main}"/>${shade(2, main, [1, 1], [0.35, 0.2], 0.95)}<path class="rf-h3" d="${front}"/>${shade(3, front, [1, 1], [0.6, 0.75], 0.9)}</svg>`;
}
/** Everyone standing on the hill, as far up as they got. */
export function hillside(run: Run, from?: FaceSource) {
  const done = completed(run).filter((v) => v.steps.length), most = Math.max(1, ...done.map((v) => v.steps.length));
  if (done.length < 2) return "";
  const on = Array.from({ length: LAST + 1 }, (_, n) => done.filter((v) => terrace(v, most) === n)), top = on[LAST]!.length;
  const people = on.map((all, n) => {
    if (!all.length) return "";
    const some = all.length > 3 ? all.slice(0, 2) : all, reasons = new Map<string, number>();
    for (const v of all) { const why = leaveTitle(run.setup, v.leaveReason); reasons.set(why, (reasons.get(why) ?? 0) + 1); }
    const why = [...reasons].sort((a, b) => b[1] - a[1])[0]!;
    return `<div class="rf-stand" style="left:${pct(((n + 0.5) / 6) * 100 + (n ? 0 : 0.6))};top:${pct(height(n) * 100)}"><span class=rf-group>${some.map((v) => `<span class="rf-climber rf-${leaveTone(v.leaveReason)}">${from?.(faceOf(v.persona)) ? portrait(v.persona, from) : portrait(v.persona)}</span>`).join("")}${all.length > some.length ? `<span class="rf-climber rf-rest">+${all.length - some.length}</span>` : ""}</span><span class=rf-reason>${e(why[0])}${reasons.size > 1 ? ` <i>+${all.length - why[1]}</i>` : ""}</span></div>`;
  }).join("");
  return `<div class=rf-scene><div class=rf-ground aria-hidden=true>${sheet(1000, 300, "wide")}${sheet(420, 250, "tall")}${people}</div><p class=rf-below>How far each one got, by the number of steps they took. ${top ? `${top === 1 ? "The one" : `The ${top}`} at the top left satisfied.` : "Nobody left satisfied, so the top is empty."}</p></div>`;
}

// The contents

const SHORT: Record<string, string> = { "What stops people buying": "What stops them", "What stops people signing up": "What stops them", "What stops people getting in touch": "What stops them", "What stops people going further": "What stops them", "In five lines": "Summary", "Fix these first": "Fix first", "How each visit went": "Each visit", "What moved the grade": "Lost points", "By age and other groups": "Groups", "Technical checks": "Technical", "Mood on each page": "Mood by page", "Questions for real people": "Ask real people", "How long they stayed": "Who stayed" };
const QUIET = new Set(["Would they act?", "Would they act on it?"]);
export type Entry = { id: string; name: string; count?: number };
/** The sections of a drawn report, in reading order. */
export function contents(html: string, counts: Record<string, number> = {}): Entry[] {
  return [{ id: "result", name: "Result" }, ...[...html.matchAll(/<section id="([\w-]+)"[^>]*><h2>([^<]+)<\/h2>/g)].filter((m) => !QUIET.has(m[2]!)).map((m) => ({ id: m[1]!, name: SHORT[m[2]!] ?? m[2]!, ...(counts[m[2]!] ? { count: counts[m[2]!]! } : {}) }))];
}
/** Links to every section. The one being read is marked by the page's own scrolling, where the browser can do that. */
export function contentsHtml(all: Entry[]) {
  if (all.length < 4) return "";
  const rules = all.map((x, n) => `#${x.id}{view-timeline:--rf-t${n} block;view-timeline-inset:26% 73.5%}.rf-toc a[href="#${x.id}"]{animation-timeline:--rf-t${n}}`).join("");
  return `<style>.rf-has-toc{timeline-scope:${all.map((_, n) => `--rf-t${n}`).join(",")}}${rules}</style><nav class=rf-toc aria-label="In this report"><p>In this report</p>${all.map((x) => `<a href="#${x.id}"><span>${x.name}</span>${x.count ? `<small>${x.count}</small>` : ""}</a>`).join("")}</nav>`;
}

export { lookCss } from "./reportCss.ts";
/** climbOS's mark, for reports that carry no brand of their own. */
export const MARK = `<svg width="26" height="26" viewBox="0 0 1024 1024" fill="none" aria-hidden="true"><g clip-path="url(#rf-mark-clip)"><rect width="1024" height="1024" rx="128" fill="#698F35"/><path d="M-157 565.46C-157 549.882 -144.372 537.254 -128.793 537.254H213.139C228.717 537.254 241.346 524.625 241.346 509.047V296.833C241.346 281.255 253.974 268.627 269.552 268.627H481.766C497.344 268.627 509.973 255.998 509.973 240.42V28.2065C509.973 12.6284 522.601 0 538.179 0H1026.35C1029.72 0 1033.03 0.603022 1036.13 1.74931C1043.42 4.44159 1046.17 12.6611 1045.95 20.4234L1039.32 248.203C1039.09 255.966 1042.78 263.248 1045.48 270.532C1046.62 273.633 1047.23 276.94 1047.23 280.31V1046.3C1047.23 1060.63 1036.54 1072.47 1022.7 1074.27C1020.27 1074.59 1017.82 1074.83 1015.45 1075.46L302.344 1265.29C292.875 1267.81 283.076 1269.4 273.361 1268.12C252.935 1265.43 233.608 1257.2 217.511 1244.29C211.094 1239.15 204.8 1233.81 197.863 1229.4L-146.129 1010.38C-147.864 1009.28 -149.516 1008.02 -150.802 1006.42C-154.795 1001.44 -157 995.22 -157 988.776V565.46Z" fill="#C3EF88"/><path d="M476.842 823.567H256.126C240.548 823.567 227.92 836.195 227.92 851.773V1016.08C227.92 1047.23 253.177 1072.49 284.333 1072.49H1018.41C1033.99 1072.49 1046.61 1059.86 1046.61 1044.28V297.515C1046.61 281.937 1033.99 269.309 1018.41 269.309H810.384C794.806 269.309 782.178 281.937 782.178 297.515V518.231C782.178 533.809 769.549 546.438 753.971 546.438H533.255C517.677 546.438 505.049 559.066 505.049 574.644V795.36C505.049 810.938 492.42 823.567 476.842 823.567Z" fill="#94C256"/><path d="M365.947 343.725C358.053 336.27 363.329 323 374.186 323H470.919C483.173 323 494.964 327.687 503.874 336.101L665.553 488.775C673.447 496.23 668.172 509.5 657.314 509.5H560.582C548.327 509.5 536.537 504.813 527.627 496.399L365.947 343.725Z" fill="#94C256"/><path d="M658.947 50.7248C651.053 43.2704 656.329 30 667.186 30H763.919C776.173 30 787.964 34.6872 796.874 43.1009L958.553 195.775C966.447 203.23 961.172 216.5 950.314 216.5H853.582C841.327 216.5 829.537 211.813 820.627 203.399L658.947 50.7248Z" fill="#94C256"/><path d="M77.9474 611.725C70.0534 604.27 75.3289 591 86.1863 591H182.919C195.173 591 206.964 595.687 215.874 604.101L377.553 756.775C385.447 764.23 380.172 777.5 369.314 777.5H272.582C260.327 777.5 248.537 772.813 239.627 764.399L77.9474 611.725Z" fill="#94C256"/></g><defs><clipPath id="rf-mark-clip"><rect width="1024" height="1024" rx="128" fill="white"/></clipPath></defs></svg>`;
/** The page a shared report stands on: its bar, the contents beside it and its foot. */
export const pageLook = `.rp-bar{position:sticky;top:0;z-index:20;display:flex;align-items:center;gap:16px;height:60px;padding:0 24px;background:var(--bg);border-bottom:1px solid var(--line);font-size:14px}.rp-bar img{display:block;max-height:32px;max-width:180px}.rp-bar svg{flex:none;margin-right:-7px}.rp-bar b{font-size:16px;font-weight:650;letter-spacing:-.01em}.rp-bar span{min-width:0;margin-left:auto;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rp-page{display:grid;grid-template-columns:200px minmax(0,960px);justify-content:center;gap:48px;max-width:1300px;margin:0 auto;padding:28px 24px 72px}.rp-page:not(:has(.rf-toc)){grid-template-columns:minmax(0,1000px)}.rp-side{position:sticky;top:84px;align-self:start;max-height:calc(100dvh - 108px);overflow-y:auto;scrollbar-width:none}.rp-page>.rf{min-width:0}
@media(max-width:1000px){.rp-page{display:block;padding:0 24px 56px}.rp-side{top:60px;z-index:15;max-height:none;margin:0 -24px 20px;padding:8px 14px;overflow:auto hidden;background:var(--bg);border-bottom:1px solid var(--line)}.rp-side .rf-toc{display:flex;gap:2px}.rp-side .rf-toc p{display:none}.rp-side .rf-toc a{flex:none;white-space:nowrap}.rf-block,.rp-page .part{scroll-margin-top:128px}}
@media(max-width:720px){.rp-page{padding:0 16px 40px}.rp-side{margin:0 -16px 16px;padding:8px 6px}.rp-bar{padding:0 16px}}
@media print{.rp-bar,.rp-side{display:none}.rp-page{display:block;padding:0;max-width:none}}`;
