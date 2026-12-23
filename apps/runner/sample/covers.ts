// Draws the picture of every blog post and resource: an object from our own illustrations on a hillside of its own.
//   node --import tsx sample/covers.ts [slug]     → apps/web/public/blog/<slug>.webp
//   node --import tsx sample/covers.ts cut <folder with sheet1.png … sheet9.png>  → sample/objects/<slug>.webp, cut out of the sheets we had drawn
import { mkdir } from "node:fs/promises";
import sharp from "sharp";
import { draw, stairs, TONES, type Point } from "./terraces.ts";

const SHEETS = [
  ["first-click-testing", "cart-abandonment-reasons", "emails", "website-navigation-testing", "pricing-page-testing", "mobile-usability-testing"],
  ["test-your-homepage-headline", "dead-clicks", "forms-people-finish", "how-slow-is-too-slow", "site-search-testing", "landing-page-review"],
  ["website-redesign-testing", "when-to-show-shipping-costs", "product-page-questions", "checkout-testing", "subscription-terms", "return-policy-placement"],
  ["trust-signals", "showing-reviews-honestly", "sale-week-checklist", "newsletter-checklist", "testing-subject-lines", "cold-emails-people-read"],
  ["welcome-emails", "why-people-unsubscribe", "ad-and-landing-page-match", "search-ad-headlines", "social-ads-in-a-feed", "banner-blindness"],
  ["linkedin-post-testing", "how-many-people-usability-test", "usability-test-tasks", "personas-that-change-decisions", "think-aloud-testing", "rating-usability-problems"],
  ["heuristic-evaluation-or-usability-test", "what-heatmaps-show", "too-little-traffic-to-ab-test", "questions-after-a-usability-test", "usability-reports-people-act-on", "what-is-ai-user-testing"],
  ["what-simulated-visitors-get-wrong", "checking-ai-tests-against-people", "bias-in-ai-personas", "when-ai-assistants-visit", "what-ai-says-about-you", "can-chatgpt-review-your-website"],
  ["accessibility-beyond-the-checker", "pitch-deck-testing", "app-store-listing-testing", "glossary", "checklists", "compare"],
];
const TONE = ["lime", "dawn", "mist", "blush", "night"], path = (p: string) => decodeURIComponent(new URL(p, import.meta.url).pathname), [first, folder] = process.argv.slice(2), W = 1200, H = 675;
Object.assign(TONES, { blush: { sky: ["#f9dfe2", "#fff3f2"], sun: "#ffffff", hills: [["#f3c5cb", "#fdeaea"], ["#e79faa", "#f9d3d6", "#d9818f"], ["#94c256", "#d6ee9f", "#7dac42"], ["#4d6043", "#94c256", "#3a4a32"]] } });
if (first === "cut") {
  await mkdir(path("objects"), { recursive: true });
  for (const [n, names] of SHEETS.entries()) for (const [k, name] of names.entries()) {
    const cell = sharp(`${folder}/sheet${n + 1}.png`).ensureAlpha().extract({ left: (k % 3) * 512, top: Math.floor(k / 3) * 512, width: 512, height: 512 }), { data } = await cell.raw().toBuffer({ resolveWithObject: true });
    // The faint glow around an object goes, and so does anything that isn't joined to a large piece.
    for (let i = 3; i < data.length; i += 4) data[i] = data[i]! < 150 ? 0 : Math.min(255, Math.round((data[i]! - 150) * 2.7));
    const seen = new Uint8Array(512 * 512);
    for (let s = 0; s < seen.length; s++) { if (seen[s] || !data[s * 4 + 3]) continue; const all = [s]; seen[s] = 1; for (let q = 0; q < all.length; q++) { const p = all[q]!, x = p % 512; for (const t of [x ? p - 1 : -1, x < 511 ? p + 1 : -1, p - 512, p + 512]) if (t >= 0 && t < seen.length && !seen[t] && data[t * 4 + 3]) { seen[t] = 1; all.push(t); } } if (all.length < 40) for (const p of all) data[p * 4 + 3] = 0; }
    await sharp(await sharp(data, { raw: { width: 512, height: 512, channels: 4 } }).png().toBuffer()).trim().webp({ quality: 92, alphaQuality: 95 }).toFile(path(`objects/${name}.webp`));
  }
} else {
  await mkdir(path("../../web/public/blog"), { recursive: true });
  const topics = await import("../../web/src/site/blog/plan.json", { with: { type: "json" } }).then((m) => m.default as Record<string, string>), kinds = ["websites", "shops", "emails-and-ads", "research", "simulated-visitors"];
  for (const [i, name] of SHEETS.flat().entries()) {
    if (first && first !== name) continue;
    const tone = TONES[TONE[Math.max(0, kinds.indexOf(topics[name] ?? "websites"))]!]!, [far, mid, near, front] = tone.hills as [string, string, string?][], flip = i % 2 === 1, v = (n: number) => Math.sin((i + 1) * (n * 1.7 + 2.3)) * 0.5 + 0.5;
    const go = (pts: Point[]) => stairs(flip ? pts.map(([x], k): Point => [W - pts[pts.length - 1 - k]![0], pts[Math.max(0, pts.length - 2 - k)]![1]]) : pts, 38, H + 9);
    // Behind, a climb. In the middle a wide step for the object, and a lower one in front.
    const back: Point[] = [[-50, 520 - v(1) * 60], [120 + v(2) * 120, 430 - v(3) * 50], [420 + v(4) * 80, 340], [720 + v(5) * 90, 240 - v(6) * 40], [980 + v(7) * 60, 140], [1260, 140]];
    const stage: Point[] = [[-50, 640], [150 + v(8) * 70, 560], [930 + v(9) * 90, 470 - v(1) * 40], [1260, 470]], low: Point[] = [[-50, 720], [640 + v(3) * 200, 640], [1010 + v(2) * 60, 590], [1260, 590]];
    const picture = await draw({ w: W, h: H, sky: tone.sky, seed: i + 5, sun: { x: flip ? 900 - v(4) * 200 : 300 + v(4) * 200, y: 230, r: 330, colour: tone.sun }, layers: [
      { d: go(back), base: far![0], light: far![1], reach: 110, k: 0.95 }, { d: go(stage), base: mid![0], light: mid![1], ...(mid![2] ? { dark: mid![2] } : {}), reach: 90 }, { d: go(low), base: near![0], light: near![1], ...(near![2] ? { dark: near![2] } : {}), reach: 80 }] });
    void front;
    const thing = sharp(path(`objects/${name}.webp`)).resize({ width: 470, height: 430, fit: "inside", kernel: "lanczos3" }), { data, info } = await thing.png().toBuffer({ resolveWithObject: true });
    const left = Math.round((flip ? 600 : 585) - info.width / 2), top = 588 - info.height, sw = Math.round(info.width * 0.86), shade = Buffer.alloc(sw * 44 * 4); let q = i * 97 + 13; const rnd = () => (q = (q * 48271) % 2147483647) / 2147483647;
    for (let y = 0; y < 44; y++) for (let x = 0; x < sw; x++) { const t = 1 - Math.hypot((x - sw / 2) / (sw / 2), (y - 22) / 22); if (rnd() < t * 1.25) shade.set([20, 30, 14, 150], (y * sw + x) * 4); }
    await picture.composite([{ input: await sharp(shade, { raw: { width: sw, height: 44, channels: 4 } }).png().toBuffer(), left: Math.round(left + (info.width - sw) / 2), top: 566 }, { input: data, left, top }]).png().toBuffer().then((all) => Promise.all([sharp(all).webp({ quality: 74, effort: 6 }).toFile(path(`../../web/public/blog/${name}.webp`)), sharp(all).resize(640).webp({ quality: 74, effort: 6 }).toFile(path(`../../web/public/blog/${name}-s.webp`)), sharp(all).resize(1200, 630).jpeg({ quality: 78 }).toFile(path(`../../web/public/blog/${name}.jpg`))]));
  }
}
