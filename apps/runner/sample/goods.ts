// Prints the brand onto the blank goods in sample/goods/ for the brand page: node --import tsx sample/goods.ts <address of the running site> [only this one] → apps/web/public/site/goods/
// The blanks are pictures an AI drew, without a word or a logo on them. Everything printed on them here is the real artwork, so the logo is always exact.
import { mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { webkit } from "playwright";
import sharp, { type Sharp } from "sharp";
import { CLIMB } from "../../web/src/site/home/climb.ts";
import { climb, draw } from "./terraces.ts";

const web = new URL("../../web/", import.meta.url), here = new URL("./goods/", import.meta.url), site = process.argv[2] ?? "http://localhost:3477", only = process.argv[3], W = 1536, H = 1024, /** The blanks and the prints on them are twice as fine as that. */ FINE = 2;
const data = async (u: URL, type: string) => `data:${type};base64,${(await readFile(u)).toString("base64")}`;
const LOGO = "/brand/climbos-logo.svg", DARK = "/brand/climbos-logo-dark.svg", MARK = "/brand/climbos-mark.svg";

/** Our lime comes out of the camera too green. Every lime pixel is moved to the brand's own hue, and keeps its light. */
async function blank(name: string, tune: boolean) {
  const { data: px } = await sharp(fileURLToPath(new URL(`${name}.webp`, here))).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  if (tune) {
    let r = 0, b = 0, n = 0; const is = (i: number) => px[i + 1]! > 90 && px[i + 1]! > px[i]! * 1.08 && px[i]! > px[i + 2]! * 1.15;
    for (let i = 0; i < px.length; i += 3) if (px[i + 1]! > 200 && is(i)) { r += px[i]! / px[i + 1]!; b += px[i + 2]! / px[i + 1]!; n++; }
    const fr = 195 / 239 / (r / n), fb = 136 / 239 / (b / n);
    for (let i = 0; i < px.length; i += 3) if (is(i)) { const k = Math.min(1, (px[i + 1]! / Math.max(1, px[i + 2]!) - 1.15) / 0.35); if (k > 0) { px[i] = Math.min(255, px[i]! * (1 + (fr - 1) * k)); px[i + 2] = Math.min(255, px[i + 2]! * (1 + (fb - 1) * k)); } }
  }
  return `data:image/png;base64,${(await sharp(px, { raw: { width: W * FINE, height: H * FINE, channels: 3 } }).png().toBuffer()).toString("base64")}`;
}
type Box = [x: number, y: number, w: number, h: number];
/** A printed surface: where it is, how far it is turned, and how its ink sits. `multiply` lets the light and the weave of a pale thing through, `screen` those of a dark one. */
const face = ([x, y, w, h]: Box, inside: string, o: { turn?: number; blend?: string; look?: string } = {}) => `<div style="position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;overflow:hidden;transform-origin:0 0;transform:rotate(${o.turn ?? 0}deg);mix-blend-mode:${o.blend ?? "multiply"};${o.look ?? ""}">${inside}</div>`;
const img = (src: string, css: string) => `<img src="${src}" style="position:absolute;${css}">`;
const text = (t: string, css: string) => `<p style="position:absolute;margin:0;${css}">${t}</p>`;
/** The same hills on a larger sheet. They are drawn anew, dot by dot, because the ones on the site are made for a phone. */
const larger = (sheet: ReturnType<typeof climb>, k: number) => ({ ...sheet, w: Math.round(sheet.w * k), h: Math.round(sheet.h * k), sun: { ...sheet.sun!, x: sheet.sun!.x * k, y: sheet.sun!.y * k, r: sheet.sun!.r * k }, layers: sheet.layers.map((l) => ({ ...l, d: l.d.replace(/-?\d+(?:\.\d+)?/g, (n) => String(Number(n) * k)), reach: l.reach * k })) });
const HILLS: string[] = [], url = async (p: Sharp) => `data:image/png;base64,${(await p.png().toBuffer()).toString("base64")}`;
await draw(larger(climb(CLIMB.tall, true), FINE), async (n, picture) => { if (n) HILLS[n - 1] = await url(picture); });
const WIDE = await url(await draw(larger(climb(CLIMB.wide, false), 1.2)));
/** The hill of the home page, without its sky, standing at the foot of whatever it is printed on. */
const hill = (css: string) => HILLS.map((h) => img(h, css)).join("");
const S = "font-family:R;font-weight:400;letter-spacing:-.035em;", I = "font-family:I;letter-spacing:-.005em;";
const FACE = await data(new URL("face.webp", here), "image/webp");
const again = (src: string, points: string) => `<div style="position:absolute;inset:0;background:url(${src}) 0 0/100% 100%;clip-path:polygon(${points})"></div>`;

const GOODS: Record<string, { lime?: boolean; draw: (photo: string) => string }> = {
  cards: { lime: true, draw: (photo) =>
    face([112, 196, 806, 489], img(DARK, "left:64px;top:122px;width:600px"), { turn: -12.3, blend: "screen" })
    + again(photo, "522px 490px,1322px 324px,1422px 812px,624px 976px")
    + face([524, 491, 815, 494], hill("left:-6px;bottom:-400px;width:830px") + img(LOGO, "left:46px;top:46px;width:190px") + text("Ann Lee", `${S}left:44px;top:236px;font-size:58px;line-height:60px`) + text("Product", `${I}left:47px;top:300px;font-size:21px;line-height:28px`) + text("hello@climbos.app<br>climbos.app", `${I}left:47px;top:392px;font-size:19px;line-height:27px`), { turn: -11.7 }) },
  mugs: { lime: true, draw: () =>
    face([226, 312, 486, 550], hill("left:-20px;bottom:0;width:530px") + img(LOGO, "left:68px;top:74px;width:350px"), { look: "border-radius:0 0 40px 40px/0 0 26px 26px" })
    + face([824, 98, 484, 536], text("climbOS<br>finds<br>problems.", `${S}left:52px;top:96px;font-size:100px;line-height:94px;color:#fff`) + img(MARK, "left:58px;top:420px;width:50px"), { blend: "normal", look: "opacity:.94" }) },
  tote: { draw: () =>
    face([466, 352, 590, 628], hill("left:-6px;bottom:-110px;width:604px") + text("See where people give up, before real people do", `${S}left:42px;top:34px;width:520px;font-size:71px;line-height:69px;color:#1e2719`), { look: "border-radius:0 0 6px 6px;opacity:.95" }) },
  tee: { draw: () =>
    face([478, 250, 580, 560], text("You can’t see your own website for the first time twice", `${S}left:0;top:0;width:580px;font-size:87px;line-height:84px;text-align:center;color:#f5f5f2`) + img(DARK, "left:170px;top:410px;width:240px"), { blend: "screen", look: "opacity:.93" }) },
  cap: { lime: true, draw: () => face([468, 392, 580, 120], img(LOGO, "left:0;top:4px;width:580px"), { look: "opacity:.96" }) },
  bottles: { lime: true, draw: () =>
    face([352, 330, 238, 600], hill("left:-190px;bottom:0;width:640px") + img(MARK, "left:77px;top:60px;width:84px"), { look: "border-radius:0 0 18px 18px/0 0 12px 12px" })
    + `<div style="position:absolute;left:352px;top:600px;width:238px;height:330px;border-radius:0 0 18px 18px/0 0 12px 12px;background:linear-gradient(90deg,#0004,#fff1 22%,#fff2 38%,#0000 60%,#0005)"></div>`
    + `<img src="${LOGO}" style="position:absolute;left:1042px;top:546px;width:430px;transform:translate(-50%,-50%) rotate(-90deg);opacity:.95">` },
  desk: { lime: true, draw: () =>
    face([76, 65, 621, 876], hill("left:-8px;bottom:-190px;width:640px") + img(LOGO, "left:52px;top:52px;width:168px") + text("Dear Ann,", `${S}left:52px;top:176px;font-size:40px;line-height:44px`) + text("Five simulated visitors went through your checkout this morning. Two of them got to the end.<br><br>The other three stopped at the delivery price, which only shows up on the last page. Put it beside the basket and send them again. We’ll tell you how far they get.", `${I}left:53px;top:244px;width:430px;font-size:16.5px;line-height:27px`) + text("The people at climbOS", `${I}left:53px;top:486px;font-size:16.5px;font-weight:600`))
    + face([750, 77, 700, 320], img(DARK, "left:52px;top:52px;width:230px") + text("Space Cherries LLC<br>5242 Elbetee Lane<br>Alexandria, VA 22312", `${I}left:54px;bottom:46px;font-size:15px;line-height:23px;color:#fff`), { blend: "screen" })
    + face([784, 490, 584, 432], hill("left:-8px;bottom:-150px;width:610px") + img(LOGO, "left:42px;top:46px;width:260px"), { blend: "normal", look: "border-radius:0 18px 18px 0;opacity:.95" }) },
  badges: { lime: true, draw: () =>
    face([279, 330, 391, 522], img(FACE, "left:32px;top:30px;width:128px;border-radius:50%") + text("Ann<br>Lee", `${S}left:32px;top:186px;font-size:92px;line-height:84px`) + text("Product", `${I}left:34px;top:374px;font-size:26px`) + img(LOGO, "left:32px;bottom:34px;width:170px"))
    + face([862, 330, 391, 522], hill("left:-6px;bottom:-60px;width:470px") + img(LOGO, "left:46px;top:52px;width:300px"), { blend: "normal", look: "border-radius:0 0 16px 16px;opacity:.95" }) },
  board: { draw: () =>
    face([174, 116, 1186, 596], `<div style="position:absolute;inset:0;background:#c3ef88 url(/site/hills/grain.png) 0 0/220px"></div>` + img(WIDE, "left:0;bottom:-40px;width:1190px;-webkit-mask-image:linear-gradient(transparent,#000 20%)") + text("See where people give up, before real people do", `${S}left:54px;top:50px;width:660px;font-size:86px;line-height:83px;color:#1e2719`) + img(DARK, "right:48px;bottom:42px;width:270px"), { blend: "normal", look: "box-shadow:inset 0 0 30px #0002" }) },
};

await mkdir(new URL("public/site/goods/", web), { recursive: true });
const engine = await webkit.launch(), page = await engine.newPage({ viewport: { width: W, height: H }, bypassCSP: true, deviceScaleFactor: FINE });
const css = `@font-face{font-family:R;src:url(${await data(new URL("src/app/fonts/reckless/RecklessNeue-Regular.woff2", web), "font/woff2")})}@font-face{font-family:I;font-weight:100 900;src:url(/fonts/inter.woff2)}body{margin:0;width:${W}px;height:${H}px;overflow:hidden;color:#1e2719;position:relative}`;
await page.goto(`${site}/robots.txt`);
for (const [name, { lime, draw }] of Object.entries(GOODS)) {
  if (only && only !== name) continue;
  const photo = await blank(name, !!lime);
  await page.setContent(`<style>${css}</style><img src="${photo}" style="position:absolute;left:0;top:0;width:${W}px;height:${H}px">${draw(photo)}`, { waitUntil: "load" });
  await page.evaluate(async () => { await document.fonts.ready; await Promise.all(Array.from(document.images).map((i) => i.decode().catch(() => { throw new Error(`No picture at ${i.src.slice(0, 80)}`); }))); }); await page.waitForTimeout(150);
  const shot = await page.screenshot(), to = (end: string) => fileURLToPath(new URL(`public/site/goods/${name}${end}.webp`, web));
  await Promise.all([sharp(shot).resize({ width: 2400 }).webp({ quality: 84 }).toFile(to("")), sharp(shot).resize({ width: 1400 }).webp({ quality: 82 }).toFile(to("-m")), sharp(shot).resize({ width: 900 }).webp({ quality: 78 }).toFile(to("-s"))]);
}
await engine.close();
