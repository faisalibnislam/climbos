// Draws the picture other apps show when someone shares a page of climbos.app, one for each page: node --import tsx sample/og-pages.ts → apps/web/public/site/og/
import { mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { webkit } from "playwright";
import sharp from "sharp";
import { PAGES, picture } from "../../web/src/site/pages.ts";

const web = new URL("../../web/", import.meta.url), data = async (path: string, type: string) => `data:${type};base64,${(await readFile(new URL(path, web))).toString("base64")}`;
/** Which screen goes with which page. The others show the shop. */
const SCENES: Record<string, string> = { "/test": "social-post", "/test/emails": "inbox", "/test/ads-and-social": "social-post", "/test/documents": "deck", "/test/listings-and-ai-answers": "app-listing", "/for/marketing-teams": "social-post", "/guides/how-to-test-an-email": "email", "/guides/how-to-test-ad-copy": "search-ad" };
const scenes = JSON.parse(await readFile(new URL("src/site/scenes.json", web), "utf8")) as Record<string, { pins: { who: string; age: number; job: string; face: string; say: string }[] }>;
const font = await data("src/app/fonts/reckless/RecklessNeue-Regular.woff2", "font/woff2"), logo = await data("public/brand/climbos-logo.svg", "image/svg+xml");
await mkdir(new URL("public/site/og/", web), { recursive: true });
const engine = await webkit.launch(), page = await engine.newPage({ viewport: { width: 1200, height: 630 } }), esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
for (const p of PAGES) {
  const id = SCENES[p.path] ?? "website", pin = scenes[id]!.pins[0]!, title = p.path === "/" ? "See where people give up, before real people do" : p.title;
  await page.setContent(`<style>@font-face{font-family:R;src:url(${font})}*{box-sizing:border-box;margin:0}body{width:1200px;height:630px;overflow:hidden;background:#eef9dd;color:#161815;font-family:R,Georgia,serif;position:relative}
    .logo{position:absolute;left:64px;top:56px;height:38px}h1{position:absolute;left:64px;bottom:60px;width:500px;font-weight:400;font-size:${title.length > 44 ? 54 : 62}px;line-height:1.08;letter-spacing:-.02em;text-wrap:balance}
    .shot{position:absolute;left:610px;top:64px;width:900px;border-radius:12px;box-shadow:0 16px 48px rgb(0 0 0/.16),0 0 0 1px rgb(0 0 0/.08)}
    .note{position:absolute;right:44px;bottom:52px;width:430px;background:#fff;border-radius:12px;padding:20px 24px 20px 20px;display:flex;gap:18px;align-items:center;box-shadow:0 16px 48px rgb(0 0 0/.2),0 0 0 1px rgb(0 0 0/.06);font-size:25px;line-height:1.2}.note img{width:62px;height:62px;border-radius:50%;background:#eef9dd}</style>
    <img class="shot" src="${await data(`public/site/scenes/${id}.webp`, "image/webp")}"><img class="logo" src="${logo}"><h1>${esc(title)}</h1><div class="note"><img src="${pin.face}"><span>“${esc(pin.say)}”</span></div>`, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await sharp(await page.screenshot()).jpeg({ quality: 84 }).toFile(fileURLToPath(new URL(`public${picture(p.path)}`, web)));
}
await engine.close();
