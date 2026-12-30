// Draws the picture other apps show when someone shares a page of climbos.app, one for each page: node --import tsx sample/og-pages.ts <address of the running site> [only pages whose address has this in it] → apps/web/public/site/og/
// A page about a type that is still coming has its drawing in the menus only where CLIMBOS_COMING=1.
import { mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { webkit } from "playwright";
import sharp from "sharp";
import { CLIMB, STOPS } from "../../web/src/site/home/climb.ts";
import { COVER, PAGES, picture } from "../../web/src/site/pages.ts";
import visits from "../../web/src/site/visits.json" with { type: "json" };

const web = new URL("../../web/", import.meta.url), data = async (path: string, type: string) => `data:${type};base64,${(await readFile(new URL(path, web))).toString("base64")}`;
/** The hillside behind each page's title. Its drawing is the one it has in the menus, taken from the running site. */
const TONE: Record<string, string> = { "/test/emails": "dawn", "/test/ads-and-social": "mist", "/test/listings-and-ai-answers": "mist", "/for/agencies": "mist", "/for/online-shops": "dawn", "/people": "mist", "/marketing-critics": "dawn", "/questions": "mist", "/guides": "dawn", "/pricing": "dawn", "/test/music-and-audio": "mist", "/test/writing": "dawn", "/test/competitors": "mist", "/test/jobs-and-career": "mist", "/test/everyday": "dawn", "/guides/how-to-test-an-email": "dawn", "/guides/how-to-test-ad-copy": "mist" };
const LIKE: Record<string, string> = { "/pricing": "/for/online-shops", "/about": "/how-it-works", "/terms": "/test/documents", "/privacy": "/sample", "/guides/why-people-leave-your-website": "/test/websites", "/guides/how-to-test-an-email": "/test/emails", "/guides/how-to-test-ad-copy": "/test/ads-and-social", "/guides/simulated-users-or-real-people": "/people" };
/** The page about the brand shows the logo itself. */
const LOGO = `<rect x="8" y="30" width="208" height="74" rx="8" fill="#fff"/><image href="/brand/climbos-logo.svg" x="30" y="52.7" width="164" height="28.6"/>`;
const site = process.argv[2] ?? "http://localhost:3114", only = process.argv[3] ?? "", font = await data("src/app/fonts/reckless/RecklessNeue-Regular.woff2", "font/woff2");
await mkdir(new URL("public/site/og/", web), { recursive: true });
const engine = await webkit.launch(), page = await engine.newPage({ viewport: { width: 390, height: 844 }, bypassCSP: true }), esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
await page.goto(site, { waitUntil: "load" }); await page.getByRole("button", { name: "Menu" }).click(); await page.waitForTimeout(900);
const drawn = await page.evaluate(() => Object.fromEntries(Array.from(document.querySelectorAll("[role=dialog] li a")).map((a) => [a.getAttribute("href"), a.querySelector("svg[viewBox='0 0 230 135']")?.innerHTML ?? ""])));
await page.setViewportSize({ width: 1200, height: 630 });
const css = `@font-face{font-family:R;src:url(${font})}*{box-sizing:border-box;margin:0}body{width:1200px;height:630px;overflow:hidden;color:#1e2719;font-family:R,Georgia,serif;position:relative;background:#c3ef88}.logo{position:absolute;left:64px;top:56px;height:40px}h1{position:absolute;left:64px;font-weight:400;line-height:1.04;letter-spacing:-.035em;text-wrap:balance}`;
for (const p of PAGES) {
  if (COVER[p.path] || !p.path.includes(only)) continue;
  if (p.path === "/") {
    const { w, h, steps } = CLIMB.wide, k = 1200 / w, top = 630 - h * k, pins = STOPS.map((s) => { const [x, y] = steps[s.step]!, next = Math.min(steps[s.step + 1]![0], w), v = visits.find((q) => q.name === s.who)!; return `<img src="${v.face}" style="position:absolute;width:58px;height:58px;border-radius:50%;border:4px solid #fff;background:#eef9dd;box-shadow:0 4px 12px #17201340;left:${(x + (next - x) * s.at) * k - 29}px;top:${top + y * k - 62}px">`; }).join("");
    await page.setContent(`<style>${css}</style><img src="/site/hills/climb.webp" style="position:absolute;left:0;bottom:0;width:1200px;-webkit-mask-image:linear-gradient(transparent,#000 18%)">${pins}<img class="logo" src="/brand/climbos-logo.svg"><h1 style="top:122px;font-size:70px;width:640px">See where people give up, before real people do</h1>`, { waitUntil: "load" });
  } else {
    const tone = TONE[p.path] ?? "lime", art = p.path === "/brand" ? LOGO : drawn[LIKE[p.path] ?? p.path] || drawn["/test"];
    await page.setContent(`<style>${css}</style><img src="/site/hills/${tone}.webp" style="position:absolute;inset:0;width:1200px;height:630px;object-fit:cover"><img class="logo" src="/brand/climbos-logo.svg"><h1 style="top:150px;width:560px;font-size:${p.title.length > 40 ? 60 : 68}px">${esc(p.title)}</h1><svg viewBox="0 0 230 135" style="position:absolute;right:-6px;top:118px;width:640px;filter:drop-shadow(0 16px 26px #17201345)">${art}</svg>`, { waitUntil: "load" });
  }
  await page.evaluate(async () => { await document.fonts.ready; await Promise.all(Array.from(document.images).map((i) => i.decode().catch(() => 0))); }); await page.waitForTimeout(150);
  await sharp(await page.screenshot()).jpeg({ quality: 80 }).toFile(fileURLToPath(new URL(`public${picture(p.path)}`, web)));
}
await engine.close();
