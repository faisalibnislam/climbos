// Draws the picture other apps show when someone shares a page of climbos.app, one for each page: node --import tsx sample/og-pages.ts → apps/web/public/site/og/
import { mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { webkit } from "playwright";
import sharp from "sharp";
import { PAGES, picture } from "../../web/src/site/pages.ts";

const web = new URL("../../web/", import.meta.url), data = async (path: string, type: string) => `data:${type};base64,${(await readFile(new URL(path, web))).toString("base64")}`;
/** Which picture goes with which page, and the shapes behind it. */
const ART: Record<string, string> = { "/test": "tablet", "/test/emails": "envelope", "/test/ads-and-social": "spring", "/test/documents": "glasses", "/test/listings-and-ai-answers": "tablet", "/for/marketing-teams": "spring", "/for/agencies": "glasses", "/for/online-shops": "spring", "/people": "glasses", "/questions": "bubbles", "/guides": "door", "/guides/why-people-leave-your-website": "door", "/guides/how-to-test-an-email": "envelope", "/guides/how-to-test-ad-copy": "bubbles", "/guides/simulated-users-or-real-people": "scales" };
const PEOPLE = ["phone", "glasses", "tablet"], I = "#171f13", L = "#c9b6f4", M = "#ffb938";
const SHAPES: Record<string, string> = {
  phone: `<polygon points="60,60 300,330 230,630 -60,470" fill="${I}"/>${[0, 1, 2, 3, 4].map((n) => `<circle cx="500" cy="${50 + n * 132}" r="62" fill="${M}"/>`).join("")}`,
  glasses: `<rect width="150" height="630" fill="${L}"/><path d="M200 630V240a390 390 0 0 1 390 390z" fill="${M}"/><polygon points="330,0 560,0 560,280" fill="${I}"/>`,
  tablet: `<polygon points="140,0 420,140 230,630 0,520" fill="${M}"/><rect x="380" width="180" height="150" fill="${I}"/><rect x="450" y="150" width="110" height="150" fill="${L}"/>`,
};
const font = await data("src/app/fonts/reckless/RecklessNeue-Regular.woff2", "font/woff2"), logo = await data("public/brand/climbos-logo.svg", "image/svg+xml");
await mkdir(new URL("public/site/og/", web), { recursive: true });
const engine = await webkit.launch(), page = await engine.newPage({ viewport: { width: 1200, height: 630 } }), esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
for (const p of PAGES) {
  const art = ART[p.path] ?? "phone", who = PEOPLE.includes(art), title = p.path === "/" ? "See where people give up, before real people do" : p.title;
  await page.setContent(`<style>@font-face{font-family:R;src:url(${font})}*{box-sizing:border-box;margin:0}body{width:1200px;height:630px;overflow:hidden;background:#c3ef88;color:${I};font-family:R,Georgia,serif;position:relative}
    .logo{position:absolute;left:60px;top:54px;height:40px}h1{position:absolute;left:60px;bottom:58px;width:540px;font-weight:400;font-size:${title.length > 44 ? 62 : 72}px;line-height:1.02;letter-spacing:-.045em;text-wrap:balance}
    .side{position:absolute;right:0;top:0;width:560px;height:630px;overflow:hidden;border-left:2px solid ${I};background:${who ? `linear-gradient(${I} 1px,transparent 1px) 0 0/70px 70px,linear-gradient(90deg,${I} 1px,transparent 1px) 0 0/70px 70px` : "#10160d"}}
    .side svg{position:absolute;inset:0}.side img{position:absolute;bottom:0;left:50%;transform:translateX(-50%);height:${who ? 590 : 630}px${art === "spring" ? ";width:560px;object-fit:cover" : ""}}</style>
    <img class="logo" src="${logo}"><h1>${esc(title)}</h1><div class="side">${who ? `<svg viewBox="0 0 560 630">${SHAPES[art]}</svg>` : ""}<img src="${await data(`public/site/pictures/${art}.webp`, "image/webp")}"></div>`, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  await sharp(await page.screenshot()).jpeg({ quality: 82 }).toFile(fileURLToPath(new URL(`public${picture(p.path)}`, web)));
}
await engine.close();
