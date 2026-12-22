// Photographs the screens climbOS itself draws for each kind of test, with a made-up tea shop in them, for the pages of climbos.app.
// The words pinned on them are ours, as the site says. Where each one points is measured on the real screen.
//   node --import tsx sample/scenes.ts <folder with tins.jpg and hills.jpg>   → apps/web/public/site/scenes/ and apps/web/src/site/scenes.json
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { faceOf, faceUrl, personas, type Subject } from "@climbos/engine";
import { scene, SCENE_URL, type Scene, type SceneFile, type SceneOptions } from "@climbos/scenes";
import { webkit, type Page } from "playwright";
import sharp from "sharp";
import "../src/photos.ts";
import { server } from "../test/site.ts";
import { shop } from "./shop.ts";

const given = process.argv[2]!, SIZE = { width: 1040, height: 650 }, out = new URL("../../web/public/site/scenes/", import.meta.url);
const read = async (name: string) => new Uint8Array(await sharp(await readFile(`${given}/${name}`)).resize(1080).jpeg({ quality: 82 }).toBuffer());
const tins = await read("tins.jpg"), hills = await read("hills.jpg");
type Pin = { who: string; say: string; mood: "good" | "unsure" | "bad"; /** The words they were looking at, or a place on a picture from 0 to 1. */ on: string | { picture: string; at: [number, number] } };
type Shot = { id: string; alt: string; pins: Pin[]; open: (p: Page) => Promise<void> };

const engine = await webkit.launch(), context = await engine.newContext({ viewport: SIZE, deviceScaleFactor: 2, colorScheme: "light" });
let now: Scene | null = null;
await context.route("https://scene.climbos.invalid/**", (r) => {
  const path = new URL(r.request().url()).pathname, f = now!.files.get(path) ?? now!.files.get(path.slice(1));
  return path === "/" ? r.fulfill({ contentType: "text/html; charset=utf-8", body: now!.html }) : f ? r.fulfill({ contentType: f.mime, body: Buffer.from(f.bytes) }) : r.fulfill({ status: 404, body: "" });
});
const draw = (s: Subject, files: SceneFile[] = [], email?: Parameters<typeof scene>[3], shown?: Parameters<typeof scene>[4], o?: SceneOptions, path = "") => async (p: Page) => { now = scene(s, files, "desktop", email, shown, o); await p.goto(SCENE_URL + path); };
const pic = (name: string, bytes: Uint8Array): SceneFile => ({ name, mime: "image/jpeg", bytes });
const file = (name: string, mime = "image/jpeg") => ({ asset: name, name, mime, bytes: 100_000 }) as unknown as Subject["files"][number];

/** A slide of a made-up investor deck, drawn as a picture, as a PDF's pages reach the scene. */
async function slide(html: string) {
  const p = await context.newPage(); await p.setViewportSize({ width: 1280, height: 720 });
  await p.setContent(`<style>body{margin:0;font-family:Georgia,serif;background:#f6f3ea;color:#26301f}main{box-sizing:border-box;height:720px;padding:72px 84px}h1{font-size:58px;line-height:1.1;font-weight:400;margin:0 0 40px}td,th{font:22px/1.2 -apple-system,sans-serif;padding:13px 18px 13px 0;text-align:left;border-bottom:1px solid #cfcab9}small{font:13px -apple-system,sans-serif;color:#9b9682}</style><main>${html}</main>`);
  const b = await p.screenshot(); await p.close(); return new Uint8Array(b);
}
const slides = [await slide("<h1>We grew 34% in a year, on four farms and no advertising</h1><table><tr><th>Year<th>Orders<th>Average order<th>Repeat buyers<th>Revenue</tr><tr><td>2023<td>4,180<td>$27<td>31%<td>$112,900</tr><tr><td>2024<td>5,240<td>$29<td>38%<td>$152,000</tr><tr><td>2025<td>6,610<td>$31<td>44%<td>$203,700</tr></table><p style='margin-top:150px'><small>Figures exclude wholesale, subscriptions paused for more than 60 days and refunds after 30 days.</small></p>"), await slide("<h1>What we’re asking for</h1>")];
const email = { subject: "The first spring tea is here", preview: "Picked on 4 April, in your kitchen by Friday", fromName: "Larkmoor Tea", fromAddress: "hello@larkmoor.example", replyTo: null, source: "html" as const, parts: { html: true, text: false }, dkim: [], listUnsubscribe: null, listUnsubscribePost: null, authResults: [], inline: [{ cid: "hills", mime: "image/jpeg", bytes: new Uint8Array(await sharp(hills).resize(1120, 300, { fit: "cover", position: "bottom" }).jpeg({ quality: 82 }).toBuffer()) }], size: 900, droppedInline: 0, htmlCut: false,
  text: "", html: `<table width="560" align="center" style="width:560px;margin:0 auto;font-family:Georgia,serif;color:#2b2a26"><tr><td><img src="cid:hills" width="560" height="150" alt="Tea growing on misty hills" style="display:block;width:560px;height:150px"></td></tr><tr><td style="padding:22px 6px"><h1 style="font-size:30px;font-weight:400;margin:0 0 10px">The first spring tea is here</h1><p style="font-size:17px;line-height:26px;margin:0 0 14px">It came from Hollow Farm this morning, and there are 300 tins. The date on the lid says 4 April.</p><p style="margin:0 0 14px"><a href="https://larkmoor.example/spring" style="display:inline-block;background:#31543d;color:#ffffff;padding:12px 24px;font-size:16px;text-decoration:none">See the spring tea</a></p><p style="font-size:13px;color:#77705f;margin:0">Delivery is $9.50, or free with two tins.</p></td></tr></table>` };
const store = await server((r) => shop(r.path.split("?")[0]!));

const shots: Shot[] = [
  { id: "website", alt: "The home page of Larkmoor Tea, a made-up tea shop, as a visitor sees it", open: async (p) => { await p.goto(store.base); }, pins: [
    { who: "Maya Thompson", say: "I clicked it twice. Nothing happened", mood: "bad", on: "Find my tea" },
    { who: "Ingrid Solberg", say: "Four farms, and they name them. I like that", mood: "good", on: "four family farms" },
    { who: "Robert Hayes", say: "Is this the monthly one my daughter gets?", mood: "unsure", on: "Subscribe" } ] },
  { id: "inbox", alt: "An inbox with Larkmoor Tea’s newsletter among other people’s emails", open: draw({ type: "newsletter", title: email.subject, files: [], fields: { seed: "lark" } }, [], email as never), pins: [
    { who: "Priya Nair", say: "They tell me the day it was picked. I’d open that", mood: "good", on: "Picked on 4 April" } ] },
  { id: "email", alt: "Larkmoor Tea’s newsletter, opened", open: draw({ type: "newsletter", title: email.subject, files: [], fields: { seed: "lark" } }, [], email as never, undefined, undefined, "email"), pins: [
    { who: "Maya Thompson", say: "$9.50 delivery on one tin? That’s where I stop", mood: "bad", on: "Delivery is $9.50" },
    { who: "Ingrid Solberg", say: "300 tins makes me want to hurry a little", mood: "good", on: "300 tins" } ] },
  { id: "search-ad", alt: "A results page with Larkmoor Tea’s ad among other ads", open: draw({ type: "searchAd", title: "loose leaf tea gift", files: [], fields: { headlines: "Loose Leaf Tea Gifts\nPicked by Four Family Farms\nIn Tins, Posted in a Day", descriptions: "Twelve teas with the picking date on every tin. From $14.\nWrapped as a present for free.", sitelinks: "Gift sets\nDelivery prices", finalUrl: "https://www.larkmoor.example/gifts", path1: "gifts", path2: "", business: "Larkmoor Tea", seed: "lark" } }, [], undefined, { headlines: ["Loose Leaf Tea Gifts", "Picked by Four Family Farms", "In Tins, Posted in a Day"], descriptions: ["Twelve teas with the picking date on every tin. From $14.", "Wrapped as a present for free."], sitelinks: ["Gift sets", "Delivery prices"], position: 2 }), pins: [
    { who: "Ingrid Solberg", say: "Wrapped for free. That’s the one I’d click", mood: "good", on: "Wrapped as a present" } ] },
  { id: "social-post", alt: "A photo feed with Larkmoor Tea’s ad between other people’s posts", open: async (p) => { await draw({ type: "socialAd", title: "Larkmoor Tea", text: "Our spring tea was picked on 4 April. The date is on the tin, so you know how fresh it is.", files: [file("tins.jpg")], fields: { feed: "photo", name: "Larkmoor Tea", handle: "larkmoor", headline: "300 tins of spring tea", button: "Shop now", finalUrl: "https://www.larkmoor.example/spring", seed: "lark" } } as Subject, [pic("tins.jpg", tins)], undefined, { headlines: [], descriptions: [], sitelinks: [], position: 1, turn: 0 })(p); await p.locator("img[src*='f/i/']").first().evaluate((e) => window.scrollTo(0, e.getBoundingClientRect().top + scrollY + 120)); }, pins: [
    { who: "Maya Thompson", say: "Pretty. I stopped for the photo", mood: "good", on: { picture: "img[src*='f/i/']", at: [0.62, 0.42] } },
    { who: "Carlos Mendoza", say: "What does it cost? I’m not opening it to find out", mood: "bad", on: "Shop now" } ] },
  { id: "deck", alt: "A slide from Larkmoor Tea’s investor deck", open: draw({ type: "deck", title: "Larkmoor Tea deck", files: [file("deck.pdf", "application/pdf")], fields: {} }, slides.map((bytes, n) => ({ name: `page-${n + 1}.png`, mime: "image/png", from: "deck.pdf", bytes }))), pins: [
    { who: "Priya Nair", say: "Repeat buyers up to 44%. Say that in the title", mood: "good", on: { picture: "img", at: [0.327, 0.602] } },
    { who: "Robert Hayes", say: "I can’t read the small print, so I wonder what it hides", mood: "bad", on: { picture: "img", at: [0.2, 0.865] } } ] },
  { id: "app-listing", alt: "An app store’s results with a tea timer app among other apps", open: draw({ type: "appListing", title: "Larkmoor Steep Timer", text: "Pick your tea and it tells you when to stop.", files: [file("icon.jpg")], fields: { subtitle: "The right minute for every tea", maker: "Larkmoor Tea", category: "Food & drink", price: "", term: "tea timer", icon: "icon.jpg", seed: "lark" } }, [pic("icon.jpg", tins)], undefined, undefined, { place: 2 }), pins: [
    { who: "Priya Nair", say: "‘The right minute for every tea’. I get it at once", mood: "good", on: "right minute" },
    { who: "Maya Thompson", say: "This one looks like a timer. I’d tap it first", mood: "bad", on: "step by step" } ] },
  { id: "ai-answer", alt: "What an AI assistant answers when someone asks for a tea shop", open: draw({ type: "aiAnswer", title: "Larkmoor Tea", files: [], fields: { questions: "Where can I buy fresh loose leaf tea online?", seed: "lark" } }, [], undefined, undefined, { asked: { question: "Where can I buy fresh loose leaf tea online?", answer: "A few small shops print the picking date on their tins, which is the simplest sign of fresh tea.\n\n- Larkmoor Tea sells loose tea from four family farms, in tins with the picking date on the lid. Tins start at $14.\n- Your local tea shop can often tell you when a tea arrived.\n\nBuy small amounts and use them within a year.", sources: [{ host: "larkmoor.example", title: "Larkmoor Tea: our farms" }], searches: 1, at: "2026-12-20T10:00:00Z", model: "a" } }), pins: [
    { who: "Carlos Mendoza", say: "It leaves out delivery. I’d be annoyed later", mood: "bad", on: "Tins start at $14" } ] },
  { id: "hills", alt: "", open: async (p) => { await p.setContent(`<style>body{margin:0}img{width:1040px;height:650px;object-fit:cover}</style><img src="data:image/jpeg;base64,${Buffer.from(hills).toString("base64")}">`); }, pins: [] },
];
await mkdir(out, { recursive: true });
/** The box of these words on the page, rather than of the paragraph they are in. */
const words = (p: Page, text: string) => p.evaluate((text) => {
  const all = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = all.nextNode(); n; n = all.nextNode()) {
    const i = n.textContent!.indexOf(text);
    if (i < 0 || !n.parentElement!.getClientRects().length) continue;
    const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + text.length); const b = r.getBoundingClientRect();
    if (b.width) return { x: b.x, y: b.y, width: b.width, height: b.height };
  }
  return null;
}, text);
const made: Record<string, unknown> = {};
for (const s of shots) {
  const p = await context.newPage(); await s.open(p); await p.waitForTimeout(400);
  const pins = [];
  for (const { who, say, mood, on } of s.pins) {
    const at = typeof on === "string" ? [0.5, 0.5] as const : on.at, box = typeof on === "string" ? await words(p, on) : await p.locator(on.picture).first().boundingBox({ timeout: 4000 }).catch(() => null), person = personas.find((x) => x.name === who)!;
    if (!box || box.y + box.height * at[1] > SIZE.height || box.y + box.height * at[1] < 0) { console.log(`!! ${s.id}: “${say}” has nothing to point at`, box); continue; }
    pins.push({ who, age: person.age, job: person.occupation, face: faceUrl(faceOf(person)), say, mood, x: Math.round((box.x + box.width * at[0]) / SIZE.width * 1000) / 10, y: Math.round((box.y + box.height * at[1]) / SIZE.height * 1000) / 10,
      // The size of the words, so the site can draw a line around them.
      ...(typeof on === "string" ? { w: Math.round(box.width / SIZE.width * 1000) / 10, h: Math.round(box.height / SIZE.height * 1000) / 10 } : {}) });
  }
  await sharp(await p.screenshot()).resize(1800).webp({ quality: 80 }).toFile(new URL(`${s.id}.webp`, out).pathname.replaceAll("%20", " "));
  if (s.id !== "hills") made[s.id] = { alt: s.alt, pins };
  await p.close();
}
await writeFile(new URL("../../web/src/site/scenes.json", import.meta.url), `${JSON.stringify(made, null, 1)}\n`);
await engine.close(); store.close();
