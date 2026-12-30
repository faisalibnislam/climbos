// Draws the social posts and the digital ads of the brand page: node --import tsx sample/social.ts <address of the running site> [only this one] → apps/web/public/site/social/
// Every headline is one the website already uses. Whoever speaks is named as a simulated visitor, and nothing here promises sales.
import { mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { webkit } from "playwright";
import sharp from "sharp";
import visits from "../../web/src/site/visits.json" with { type: "json" };
import { CLIMB } from "../../web/src/site/home/climb.ts";
import { climb, draw, hills, larger } from "./terraces.ts";

const web = new URL("../../web/", import.meta.url), out = new URL("public/site/social/", web), site = process.argv[2] ?? "http://localhost:3477", only = process.argv[3];
/** The visitors' portraits, four times as large as the website needs them. */
const FACES = Object.fromEntries(await Promise.all(visits.map(async (v) => [v.face, `data:image/webp;base64,${(await readFile(new URL(`./goods/faces/${v.face.split("/").at(-1)}`, import.meta.url))).toString("base64")}`] as const)));
const LOGO = "/brand/climbos-logo.svg", DARK = "/brand/climbos-logo-dark.svg", INK = "#1e2719";
const at = (css: string, inside = "") => `<div style="position:absolute;${css}">${inside}</div>`, logo = (css: string, src = LOGO) => `<img src="${src}" style="position:absolute;${css}">`;
const title = (t: string, size: number, css: string, color = INK) => at(`${css};font:400 ${size}px/${Math.round(size * 0.97)}px R;letter-spacing:-.04em;color:${color};text-wrap:balance`, t);
const button = (t: string, size: number, css: string, dark = true) => at(`${css};font:500 ${size}px/1 I;padding:${size * 0.85}px ${size * 1.15}px;border-radius:${Math.min(8, size * 0.6)}px;white-space:nowrap;background:${dark ? INK : "#c3ef88"};color:${dark ? "#fff" : INK}`, t);
const face = (name: string, size: number, css: string) => { const v = visits.find((x) => x.name === name)!, left = v.steps.at(-1)!.patience, ring = left < 35 ? "#a12f4b" : left < 60 ? "#d9822b" : "#6fa02f"; return at(`${css};width:${size}px;height:${size}px;border-radius:50%;display:grid;place-items:center;background:conic-gradient(${ring} ${Math.max(left, 4)}%,#fffc 0);box-shadow:0 ${size * 0.06}px ${size * 0.2}px #1720134d`, `<img src="${FACES[v.face]}" style="width:${size * 0.88}px;height:${size * 0.88}px;border-radius:50%;border:${size * 0.03}px solid #fff;box-sizing:border-box">`); };
const said = (name: string) => { const v = visits.find((x) => x.name === name)!; return `${v.name}, ${v.age}, simulated visitor`; };

/** Someone standing on a step of the home page's hillside, where the post's own copy of it has that step. */
const UP = 1080 / CLIMB.tall.w, /** How far the foot of the hill is below the post. */ LOW = 240, stand = (name: string, size: number, step: number, along: number) => { const [x, y] = CLIMB.tall.steps[step]!, next = Math.min(CLIMB.tall.steps[step + 1]![0], CLIMB.tall.w), cx = (x + (next - x) * along) * UP, cy = 1350 + LOW - (CLIMB.tall.h - y) * UP; return at(`left:${cx - 3}px;top:${cy - 26}px;width:6px;height:26px;background:#fff`) + face(name, size, `left:${cx - size / 2}px;top:${cy - size - 20}px`); };
type Piece = { /** Stands on the hillside of the home page, whose steps are known, so people can stand on them. */ home?: boolean; w: number; h: number; tone: string; turn: number; from?: number; rise?: number; /** How much finer than its size it is drawn. */ fine?: number; inside: string };
const PIECES: Record<string, Piece> = {
  // Posts
  "post-promise": { home: true, w: 1080, h: 1350, tone: "lime", turn: 3, inside: logo("left:72px;top:72px;height:52px") + title("See where people give up, before real people do", 128, "left:68px;top:176px;width:860px") + stand("Carlos Mendoza", 140, 1, 0.5) + stand("Kwame Asante", 140, 2, 0.6) + stand("Maya Thompson", 140, 3, 0.55) + stand("Ingrid Solberg", 140, 4, 0.52) },
  "post-quote": { w: 1080, h: 1350, tone: "mist", turn: 4, from: 0.86, rise: 0.26, inside: face("Maya Thompson", 210, "left:72px;top:80px") + title("“Delivery is $9.50? On a $14 tin? No”", 148, "left:66px;top:366px;width:950px") + at("left:74px;top:836px;font:500 32px/44px I;color:#1e2719", said("Maya Thompson")) + logo("left:72px;bottom:72px;height:52px") },
  "post-shop": { w: 1080, h: 1350, tone: "night", turn: 5, from: 0.8, rise: 0.4, inside: title("One shop, six visitors, five problems", 158, "left:68px;top:76px;width:940px", "#fff") + visits.slice(0, 6).map((v, n) => face(v.name, 148, `left:${72 + n * 158}px;bottom:236px`)).join("") + logo("left:72px;bottom:72px;height:52px", DARK) },
  "post-article": { w: 1080, h: 1350, tone: "dawn", turn: 2, from: 0.84, rise: 0.3, inside: at("left:0;bottom:0;width:1080px;height:860px;background:url(/blog/cart-abandonment-reasons.webp) 50% 50%/1529px auto;-webkit-mask-image:linear-gradient(transparent,#000 30%)") + title("Cart abandonment: how to find your own reasons", 124, "left:68px;top:76px;width:940px") + logo("left:72px;bottom:64px;height:52px") },
  story: { w: 1080, h: 1920, tone: "lime", turn: 6, from: 0.8, rise: 0.34, inside: logo("left:72px;top:150px;height:56px") + title("“Button is broken. I have customers waiting”", 150, "left:66px;top:300px;width:950px") + at("left:74px;top:930px;font:500 34px/46px I", said("Carlos Mendoza")) + face("Carlos Mendoza", 340, "left:370px;top:1090px") + button("Read an example report", 42, "left:50%;transform:translateX(-50%);bottom:210px", false) },
  link: { w: 1200, h: 628, tone: "lime", turn: 5, from: 0.8, rise: 0.5, inside: logo("left:56px;top:52px;height:42px") + title("You can’t see your own website for the first time twice", 88, "left:54px;top:148px;width:800px") + face("Priya Nair", 104, "left:792px;bottom:166px") + face("Robert Hayes", 104, "left:1018px;bottom:262px") },
  // Ads, in the sizes ad networks use
  "ad-970x250": { w: 970, h: 250, tone: "lime", turn: 5, from: 0.86, rise: 0.62, fine: 2, inside: logo("left:32px;top:28px;height:24px") + title("See where people give up, before real people do", 52, "left:30px;top:76px;width:560px") + button("Read an example report", 16, "right:32px;bottom:30px") + face("Kwame Asante", 58, "left:618px;bottom:66px") + face("Ingrid Solberg", 58, "left:850px;top:34px") },
  "ad-300x600": { w: 300, h: 600, tone: "night", turn: 4, from: 0.74, rise: 0.3, fine: 3, inside: logo("left:22px;top:24px;height:22px", DARK) + title("One shop,<br>six visitors,<br>five problems", 47, "left:20px;top:82px;width:262px", "#fff") + face("Maya Thompson", 62, "left:22px;top:372px") + face("Kwame Asante", 62, "left:92px;top:372px") + face("Robert Hayes", 62, "left:162px;top:372px") + button("See what they found", 16, "left:22px;bottom:24px", false) },
  "ad-160x600": { w: 160, h: 600, tone: "dawn", turn: 3, from: 0.7, rise: 0.22, fine: 4, inside: logo("left:14px;top:18px;height:17px") + title("Would they open it?", 40, "left:13px;top:66px;width:136px") + at("left:14px;top:244px;width:130px;font:400 13px/19px I", "Test your email before you press send.") + face("Priya Nair", 74, "left:43px;top:372px") + button("Test an email", 13, "left:14px;bottom:18px") },
  "ad-300x250-a": { w: 300, h: 250, tone: "mist", turn: 6, from: 0.86, rise: 0.4, fine: 4, inside: title("“Twelve months? That’s how they catch you”", 32, "left:18px;top:16px;width:264px") + at("left:19px;top:120px;font:500 11px/15px I", said("Kwame Asante")) + face("Kwame Asante", 58, "right:22px;top:122px") + logo("left:18px;bottom:20px;height:18px") },
  "ad-300x250-b": { w: 300, h: 250, tone: "lime", turn: 2, from: 0.84, rise: 0.4, fine: 4, inside: logo("left:18px;top:18px;height:18px") + title("Pay for tests, when you test", 44, "left:17px;top:54px;width:266px") + button("See all prices", 14, "left:18px;bottom:18px") },
  "ad-320x100": { w: 320, h: 100, tone: "lime", turn: 5, from: 0.9, rise: 0.7, fine: 4, inside: logo("left:14px;top:15px;height:16px") + title("Test it on people first", 23, "left:13px;top:41px;width:130px") + button("Try it", 13, "right:14px;bottom:14px") },
};
const data = async (path: string, type: string) => `data:${type};base64,${(await readFile(new URL(path, web))).toString("base64")}`;
const css = `@font-face{font-family:R;src:url(${await data("src/app/fonts/reckless/RecklessNeue-Regular.woff2", "font/woff2")})}@font-face{font-family:I;font-weight:100 900;src:url(/fonts/inter.woff2)}html,body{width:100%;height:100%}body{margin:0;position:relative;overflow:hidden;color:${INK};background:#c3ef88}`;
await mkdir(out, { recursive: true });
const engine = await webkit.launch();
for (const [name, p] of Object.entries(PIECES)) {
  if (only && !name.includes(only)) continue;
  const fine = p.fine ?? 1, ground = `data:image/png;base64,${(await (p.home ? await draw(larger(climb(CLIMB.tall, true), UP)) : await draw(hills(p.tone, p.w * fine, p.h * fine, p.turn, { from: p.from, rise: p.rise }))).png().toBuffer()).toString("base64")}`;
  const page = await engine.newPage({ viewport: { width: p.w, height: p.h }, deviceScaleFactor: fine, bypassCSP: true });
  await page.goto(`${site}/robots.txt`); await page.setContent(`<style>${css}</style><img src="${ground}" style="position:absolute;left:0;bottom:${p.home ? -LOW : 0}px;width:100%;${p.home ? "-webkit-mask-image:linear-gradient(transparent,#000 16%)" : "height:100%"}">${p.inside}`, { waitUntil: "load" });
  await page.evaluate(async () => { await document.fonts.ready; await Promise.all(Array.from(document.images).map((i) => i.decode())); }); await page.waitForTimeout(100);
  await sharp(await page.screenshot()).webp({ quality: 84 }).toFile(fileURLToPath(new URL(`${name}.webp`, out))); await page.close();
}
await engine.close();
