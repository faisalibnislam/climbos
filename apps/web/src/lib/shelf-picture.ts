// The shelf of a test, drawn in the person's own browser: a shop's shelf with packages, a results page of a marketplace, or a list of local businesses beside a plain map. It imitates no real shop, marketplace or map.
// Six pictures, one for each order in which people meet it, and one of each thing close up. Made-up rivals are drawn from shapes and colours, and so is the tested thing when it has no picture.
// A picture somebody adds is trimmed to its content and stands as high as the others, so nobody is told apart by a white frame.
import { fnv1a, shelfOrders, type OnShelf, type Shelf, type ShelfForm } from "@climbos/engine";
import { closePicture, shelfPicture } from "@climbos/cloud/uploads";
import { art, artOf, coloursOf, dice, SANS, write, type Box, type Cover, type Ctx } from "./first-look";
import { CLOSE, SHELF } from "./idea-words";
import { CANT_OPEN, jpeg } from "./picture";

/** One thing as it is drawn, with its picture when it has one. */
export type Paint = { thing: OnShelf; picture?: Cover; /** What its drawing is made from, when it isn’t its name. */ drawn?: string };
/** The pictures of one thing: what stands on the shelf, and what is seen of it close up. */
export type Pictures = { front?: Blob; close?: Blob[] };

// ---- A picture's own content

/** How far two colours may be apart and still count as the same paper. */
const ALIKE = 14;
/** Less of a picture than this is no content of its own. */
const SPECK = 0.04;
type Pixels = Uint8ClampedArray;
const near = (d: Pixels, i: number, c: readonly number[]) => (d[i + 3]! < 32 ? c[3]! < 32 : c[3]! >= 32 && Math.abs(d[i]! - c[0]!) <= ALIKE && Math.abs(d[i + 1]! - c[1]!) <= ALIKE && Math.abs(d[i + 2]! - c[2]!) <= ALIKE);
/** The colour all four corners share, or null for a photo that goes to its edge. */
function paper(d: Pixels, w: number, h: number): readonly number[] | null {
  const at = (x: number, y: number) => { const i = (y * w + x) * 4; return [d[i]!, d[i + 1]!, d[i + 2]!, d[i + 3]!] as const; }, first = at(0, 0);
  return [[w - 1, 0], [0, h - 1], [w - 1, h - 1]].every(([x, y]) => near(d, (y! * w + x!) * 4, first)) ? first : null;
}
/** Where the content of a picture is: without the paper around it. All of it when there is none, or nothing else. */
export function contentBox(d: Pixels, w: number, h: number): Box {
  const all = { x: 0, y: 0, w, h }, ground = paper(d, w, h);
  if (!ground) return all;
  let left = w, top = h, right = -1, low = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!near(d, (y * w + x) * 4, ground)) { if (x < left) left = x; if (x > right) right = x; if (y < top) top = y; low = y; }
  // Next to nothing stands out: a white thing on white, of which only a shadow would be left.
  return right < 0 || (right - left + 1) * (low - top + 1) < w * h * SPECK ? all : { x: left, y: top, w: right - left + 1, h: low - top + 1 };
}
/** The same picture with the paper around its content cleared, from the edges inwards, so white inside it stays. Null when there is no paper, or when hardly anything would be left where the content is: that was no paper, but a white thing on white. */
export function clearedEdges(d: Pixels, w: number, h: number): Pixels | null {
  const ground = paper(d, w, h);
  if (!ground) return null;
  const out = new Uint8ClampedArray(d), seen = new Uint8Array(w * h), next: number[] = [];
  const look = (n: number) => { if (!seen[n] && near(d, n * 4, ground)) { seen[n] = 1; next.push(n); } };
  for (let x = 0; x < w; x++) { look(x); look((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { look(y * w); look(y * w + w - 1); }
  let gone = 0;
  for (let n = next.pop(); n !== undefined; n = next.pop()) { out[n * 4 + 3] = 0; gone++; const x = n % w; if (x) look(n - 1); if (x < w - 1) look(n + 1); if (n >= w) look(n - w); if (n < w * (h - 1)) look(n + w); }
  const b = contentBox(d, w, h);
  return (b.w === w && b.h === h) || w * h - gone < b.w * b.h * 0.15 ? null : out;
}
/** A picture in its place: as high as the place, or as wide when it is a wide one, and standing on its ground. */
export function fitted(p: { width: number; height: number }, b: Box): Box { const by = Math.min(b.w / p.width, b.h / p.height), w = p.width * by, h = p.height * by; return { x: b.x + (b.w - w) / 2, y: b.y + b.h - h, w, h }; }

// ---- Where things stand

const { width: W, height: H } = SHELF, HEAD = 96, MAP = 720;
/** One place for each of them, from left to right and from the top down. */
export function placesOf(form: ShelfForm, n: number): Box[] {
  if (form === "local") return Array.from({ length: n }, (_, i) => ({ x: 24, y: HEAD + i * 142, w: MAP - 48, h: 142 }));
  const top = n <= 3 ? n : Math.ceil(n / 2), rows = n <= 3 ? 1 : 2, head = form === "listing" ? HEAD : 0, h = form === "listing" ? (H - head) / 2 : (H - head) / rows, w = W / Math.max(3, top);
  return Array.from({ length: n }, (_, i) => { const low = i >= top, here = low ? n - top : top; return { x: (W - here * w) / 2 + (low ? i - top : i) * w, y: head + (low ? h : 0), w, h }; });
}

// ---- Drawing

const INK = "#22261f", SOFT = "#5d625a";
const round = (c: Ctx, b: Box, r: number, fill: string) => { c.fillStyle = fill; c.beginPath(); c.roundRect(b.x, b.y, b.w, b.h, r); c.fill(); };
/** The letter people name it by. */
function letter(c: Ctx, t: OnShelf, x: number, y: number, r = 17) {
  c.fillStyle = INK; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
  c.fillStyle = "#fff"; c.font = `700 ${Math.round(r * 1.15)}px ${SANS}`; c.textAlign = "center"; c.textBaseline = "middle"; c.direction = "ltr"; c.fillText(t.id, x, y + 1);
}
/** Five stars, as far filled as the figure beside them says. */
function stars(c: Ctx, rating: string, x: number, y: number, size: number) {
  const value = Number(rating), star = (cx: number, r: number) => { c.beginPath(); for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * Math.PI) / 5, k = i % 2 ? r * 0.45 : r; c.lineTo(cx + Math.cos(a) * k, y + Math.sin(a) * k); } c.closePath(); c.fill(); };
  for (const [fill, share] of [["#d7d8d2", 5], ["#c8871a", value]] as const) { c.save(); c.beginPath(); c.rect(x, y - size, size * 1.15 * share, size * 2); c.clip(); c.fillStyle = fill; for (let i = 0; i < 5; i++) star(x + size * (0.55 + i * 1.15), size * 0.55); c.restore(); }
  c.fillStyle = SOFT; c.font = `${Math.round(size * 0.95)}px ${SANS}`; c.textAlign = "left"; c.textBaseline = "middle"; c.direction = "ltr"; c.fillText(rating, x + size * 6.1, y + 1);
}
/** A pack nobody sells: a box, a carton or a pouch, with its name and its line on it. */
function pack(c: Ctx, t: OnShelf, b: Box, drawn: string) {
  const roll = dice(fnv1a(`${t.name} pack`)), kind = Math.floor(roll() * 3), h = b.h, w = Math.min(b.w * 0.86, h * (0.58 + roll() * 0.1)), side = w * 0.09, x = b.x + (b.w - w) / 2, roof = kind === 1 ? h * 0.13 : 0, y = b.y + roof;
  c.save();
  c.fillStyle = "rgba(30,30,20,.22)"; c.beginPath(); c.ellipse(x + w / 2, b.y + h, w * 0.56, h * 0.022, 0, 0, 7); c.fill();
  c.beginPath(); if (kind === 2) c.roundRect(x, y, w, h - roof, [w * 0.12, w * 0.12, w * 0.05, w * 0.05]); else c.rect(x, y, w, h - roof); c.clip();
  const p = art(c, { x, y, w, h: h - roof }, drawn, false), front = w - (kind === 2 ? 0 : side);
  // Its name stands on a clear band, so it can be read whatever is drawn behind it.
  c.fillStyle = p[0]; c.fillRect(x, y + h * 0.06, w, h * 0.3);
  if (kind !== 2) { c.fillStyle = "rgba(0,0,0,.2)"; c.fillRect(x + front, y, side, h); } else { c.fillStyle = "rgba(255,255,255,.35)"; c.fillRect(x, y + h * 0.035, w, h * 0.012); }
  const pad = front * 0.08, end = write(c, t.name, { x: x + pad, y: y + h * 0.09, w: front - 2 * pad, h: h * 0.2 }, { size: Math.round(w * 0.17), least: 10, most: 2, font: SANS, color: p[3], bold: true, center: true, space: 1.08 });
  if (t.line) write(c, t.line, { x: x + pad, y: Math.max(end + h * 0.012, y + h * 0.24), w: front - 2 * pad, h: h * 0.1 }, { size: Math.round(w * 0.082), least: 9, most: 2, font: SANS, color: p[3], center: true });
  c.restore();
  if (roof) { c.fillStyle = p[1]; c.beginPath(); c.moveTo(x, y + 1); c.lineTo(x + w * 0.1, b.y + roof * 0.35); c.lineTo(x + w * 0.9, b.y + roof * 0.35); c.lineTo(x + w, y + 1); c.fill(); c.fillStyle = p[2]; c.fillRect(x + w * 0.1, b.y, w * 0.8, roof * 0.4); }
}
/** What is sold in a pack and seen in it: food and drink, and little else. The last word of what people search for says it, so a coffee table is a table. */
const PACKED = /^(?:drinks?|beverages?|milks?|juices?|smoothies?|water|sodas?|lemonades?|coffees?|espresso|teas?|cocoa|beers?|ales?|lagers?|ciders?|wines?|gins?|whisk(?:e?y|ies)|vodkas?|rums?|kombucha|foods?|snacks?|crisps|chips|crackers?|popcorn|pretzels|nuts|almonds|cashews|peanuts|chocolates?|cand(?:y|ies)|sweets|gum|cookies?|biscuits?|cakes?|brownies?|breads?|buns|bagels?|cereals?|granola|muesli|porridge|oats|oatmeal|rice|pasta|noodles|spaghetti|flour|sugar|salt|pepper|spices?|herbs|seasonings?|sauces?|ketchup|mustard|mayonnaise|mayo|dressings?|vinegar|oils?|butter|margarine|cheeses?|yogh?urts?|creams?|ice-cream|eggs|honey|jams?|marmalades?|syrups?|spreads?|hummus|soups?|broths?|beans|lentils|chickpeas|tofu|tuna|sausages?|bacon|ham|jerky|pizzas?|meals?|supplements?|vitamins?|gumm(?:y|ies)|kibble|treats?)$/i;
/** Those that are food only when another word says so: a protein bar, but not a pull-up bar. */
const MAYBE = /^(?:bars?|powders?|mix(?:es)?|balls?|bites?|capsules|pods|sticks?|rolls?|drops|shots?)$/i, FOOD = /\b(?:protein|snack|energy|chocolate|cereal|granola|oat|fruit|nut|coffee|tea|cocoa|milk|baking|cake|pancake|soup|spice|collagen|electrolyte|cheese|vegan|ginger|vitamin)s?\b/i;
export function inPack(what: string): boolean {
  const last = what.split(/\s+(?:for|with|without|from|in|to|near)\s+|[,;(]/i)[0]!.split(/\s+of\s+/i).at(-1)!.trim().split(/\s+/).at(-1) ?? "", word = last.replace(/[^\p{L}\p{M}-]/gu, "");
  return PACKED.test(word) || (MAYBE.test(word) && FOOD.test(what));
}
const GROUND = "#f1f1ed";
/** A thing of any other kind, on a results page: a plain tile with one simple shape on it. It shows nothing of what the thing looks like, and is never a carton that nobody searched for. */
function tile(c: Ctx, b: Box, drawn: string) {
  const [, one, two] = coloursOf(drawn), { picture } = artOf(drawn), s = Math.min(b.w, b.h), cx = b.x + b.w / 2, cy = b.y + b.h / 2, r = s * 0.27;
  const shape = (fill: string, path: () => void) => { c.fillStyle = fill; c.beginPath(); path(); c.fill(); };
  c.save(); round(c, b, 8, GROUND);
  if (picture === 0) { shape(one, () => c.arc(cx, cy, r, 0, 7)); shape(two, () => c.arc(cx + r * 0.35, cy + r * 0.35, r * 0.45, 0, 7)); }
  else if (picture === 1) shape(one, () => c.roundRect(cx - r, cy - r, r * 2, r * 2, r * 0.35));
  else if (picture === 2) { shape(one, () => c.arc(cx, cy + r * 0.1, r, Math.PI, 0)); shape(two, () => c.roundRect(cx - r, cy + r * 0.25, r * 2, r * 0.4, r * 0.2)); }
  else if (picture === 3) { shape(one, () => c.arc(cx, cy, r, 0, 7)); shape(GROUND, () => c.arc(cx, cy, r * 0.52, 0, 7)); }
  else if (picture === 4) for (const [fill, y] of [[one, -0.75], [two, -0.2], [one, 0.35]] as const) shape(fill, () => c.roundRect(cx - r * 1.15, cy + r * y, r * 2.3, r * 0.4, r * 0.2));
  else if (picture === 5) { shape(one, () => c.arc(cx - r * 0.45, cy, r * 0.75, 0, 7)); shape(two, () => c.arc(cx + r * 0.55, cy, r * 0.75, 0, 7)); }
  else if (picture === 6) shape(one, () => { c.moveTo(cx, cy - r * 1.1); c.lineTo(cx + r * 1.1, cy); c.lineTo(cx, cy + r * 1.1); c.lineTo(cx - r * 1.1, cy); });
  else { shape(one, () => c.roundRect(cx - r * 0.95, cy - r, r * 0.85, r * 2, r * 0.42)); shape(two, () => c.roundRect(cx + r * 0.1, cy - r * 0.4, r * 0.85, r * 1.4, r * 0.42)); }
  c.restore();
}
/** Somebody's own picture, standing where a drawn one would. */
function own(c: Ctx, picture: Cover, b: Box, ground: boolean) {
  const at = fitted(picture, { x: b.x + b.w * 0.05, y: b.y, w: b.w * 0.9, h: b.h });
  if (ground) { c.save(); c.fillStyle = "rgba(30,30,20,.22)"; c.beginPath(); c.ellipse(at.x + at.w / 2, at.y + at.h, at.w * 0.54, b.h * 0.022, 0, 0, 7); c.fill(); c.restore(); }
  c.drawImage(picture, at.x, at.y, at.w, at.h);
}
/** One thing in its place. Among tiles a picture somebody added stands on the same ground as the rest. */
const thing = (c: Ctx, p: Paint, b: Box, packed: boolean) => (p.picture ? (packed || round(c, b, 8, GROUND), own(c, p.picture, packed ? b : { ...b, y: b.y + 6, h: b.h - 12 }, packed)) : packed ? pack(c, p.thing, b, p.drawn ?? p.thing.name) : tile(c, b, p.drawn ?? p.thing.name));
/** On a shop’s shelf everything stands in a pack. On a results page only what is sold in one does. */
const packs = (s: Pick<Shelf, "form" | "what">) => s.form === "packaging" || inPack(s.what);
/** A business has no pack: its picture fills a square, and so does the drawing of one that has none. */
function sign(c: Ctx, p: Paint, b: Box) {
  c.save(); c.beginPath(); c.roundRect(b.x, b.y, b.w, b.h, 10); c.clip();
  if (p.picture) { const by = Math.max(b.w / p.picture.width, b.h / p.picture.height), sw = b.w / by, sh = b.h / by; c.drawImage(p.picture, (p.picture.width - sw) / 2, (p.picture.height - sh) / 2, sw, sh, b.x, b.y, b.w, b.h); } else art(c, b, p.drawn ?? p.thing.name, false);
  c.restore();
}

/** A shop's shelf: packages on boards, each with the shop's own tag under it. */
function shop(c: Ctx, here: Paint[], places: Box[]) {
  const wall = c.createLinearGradient(0, 0, 0, H); wall.addColorStop(0, "#efece4"); wall.addColorStop(1, "#dedad0"); c.fillStyle = wall; c.fillRect(0, 0, W, H);
  const tag = 116;
  for (const y of new Set(places.map((b) => b.y + b.h))) { c.fillStyle = "#b9b3a6"; c.fillRect(0, y - tag - 14, W, 14); c.fillStyle = "#cbc6ba"; c.fillRect(0, y - tag, W, tag); }
  here.forEach((p, i) => {
    const b = places[i]!, floor = b.y + b.h - tag - 14, high = Math.min(floor - b.y - 26, 620), t = p.thing, x = b.x + 34, w = b.w - 68, y = floor + 26;
    round(c, { x, y, w, h: tag - 24 }, 6, "#fffefa"); letter(c, t, x + 28, y + 28);
    if (t.price) write(c, t.price, { x: x + 56, y: y + 8, w: w - 68, h: 34 }, { size: 27, least: 16, most: 1, font: SANS, color: INK, bold: true });
    const at = t.price ? y + 45 : y + 14, inset = t.price ? 14 : 56, end = write(c, t.name, { x: x + inset, y: at, w: w - inset - 12, h: 22 }, { size: 18, least: 14, most: 1, font: SANS, color: INK, bold: true });
    if (t.line) write(c, t.line, { x: x + inset, y: end, w: w - inset - 12, h: 20 }, { size: 15, least: 12, most: 1, font: SANS, color: SOFT });
    thing(c, p, { x: b.x, y: floor - high, w: b.w, h: high }, true);
  });
}
/** The line over what came up: what they had searched for. */
function asked(c: Ctx, what: string, n: number, w: number) {
  round(c, { x: 24, y: 22, w: w - 48, h: 52 }, 10, "#ffffff"); c.strokeStyle = "#d3d6ce"; c.lineWidth = 1.5; c.beginPath(); c.roundRect(24, 22, w - 48, 52, 10); c.stroke();
  c.strokeStyle = SOFT; c.lineWidth = 3; c.beginPath(); c.arc(54, 45, 9, 0, 7); c.stroke(); c.beginPath(); c.moveTo(61, 52); c.lineTo(68, 59); c.stroke();
  write(c, what, { x: 84, y: 32, w: w - 260, h: 30 }, { size: 22, least: 16, most: 1, font: SANS, color: INK });
  c.fillStyle = SOFT; c.font = `17px ${SANS}`; c.textAlign = "right"; c.textBaseline = "middle"; c.direction = "ltr"; c.fillText(`${n} results`, w - 44, 49);
}
/** A results page: a card for each. */
function results(c: Ctx, s: Shelf, here: Paint[], places: Box[]) {
  c.fillStyle = "#f1f2ee"; c.fillRect(0, 0, W, H); asked(c, s.what, here.length, W);
  here.forEach((p, i) => {
    const b = places[i]!, t = p.thing, card = { x: b.x + 14, y: b.y + 4, w: b.w - 28, h: b.h - 18 }, x = card.x + 16, w = card.w - 32, high = 208;
    round(c, card, 12, "#ffffff"); c.fillStyle = "#e9eae5"; c.fillRect(card.x + 16, card.y + high + 24, card.w - 32, 1);
    thing(c, p, { x: card.x + 20, y: card.y + 16, w: card.w - 40, h: high }, packs(s)); letter(c, t, card.x + 30, card.y + 30);
    let y = write(c, t.name, { x, y: card.y + high + 36, w, h: 46 }, { size: 20, least: 16, most: t.line ? 1 : 2, font: SANS, color: INK, bold: true });
    if (t.line) y = write(c, t.line, { x, y: y + 1, w, h: 22 }, { size: 16, least: 13, most: 1, font: SANS, color: SOFT });
    if (t.rating) { stars(c, t.rating, x, y + 17, 17); y += 32; }
    if (t.price) write(c, t.price, { x, y: y + 4, w, h: 34 }, { size: 26, least: 16, most: 1, font: SANS, color: INK, bold: true });
  });
}
/** A plain map of nowhere: a few streets, a park and a river, the person in the middle, and each business as far away as it says. */
function map(c: Ctx, s: Shelf) {
  c.save(); c.beginPath(); c.rect(MAP, 0, W - MAP, H); c.clip();
  c.fillStyle = "#ebece6"; c.fillRect(MAP, 0, W - MAP, H); c.fillStyle = "#d5e2c4"; c.beginPath(); c.roundRect(MAP + 40, 120, 150, 190, 24); c.fill(); c.beginPath(); c.roundRect(MAP + 300, 640, 190, 130, 24); c.fill();
  c.strokeStyle = "#c6dbe2"; c.lineWidth = 46; c.beginPath(); c.moveTo(MAP - 20, 830); c.bezierCurveTo(MAP + 160, 740, MAP + 240, 960, W + 30, 840); c.stroke();
  c.strokeStyle = "#ffffff"; for (const [width, all] of [[20, [[MAP + 250, -10, MAP + 230, H + 10], [MAP - 10, 420, W + 10, 460]]], [11, [[MAP + 90, -10, MAP + 70, H + 10], [MAP + 390, -10, MAP + 400, H + 10], [MAP - 10, 90, W + 10, 70], [MAP - 10, 610, W + 10, 590], [MAP - 10, 250, W + 10, 300]]]] as const) { c.lineWidth = width; for (const [a, b, x, y] of all) { c.beginPath(); c.moveTo(a!, b!); c.lineTo(x!, y!); c.stroke(); } }
  const far = s.things.map((t) => Number(/\d+(?:[.,]\d+)?/.exec(t.place ?? "")?.[0].replace(",", ".") ?? NaN)), known = far.filter(Number.isFinite), most = Math.max(...known, 0), cx = MAP + 240, cy = 440;
  c.fillStyle = "#3f6f8f"; c.beginPath(); c.arc(cx, cy, 11, 0, 7); c.fill(); c.strokeStyle = "#fff"; c.lineWidth = 4; c.stroke(); write(c, "You", { x: cx - 40, y: cy + 14, w: 80, h: 20 }, { size: 16, most: 1, font: SANS, color: INK, bold: true, center: true });
  s.things.forEach((t, i) => { const r = Number.isFinite(far[i]) && most ? 90 + (260 * far[i]!) / most : 130 + 70 * (i % 3), a = -Math.PI / 2 + (i * 2 * Math.PI) / s.things.length + 0.35, x = Math.min(W - 40, Math.max(MAP + 40, cx + Math.cos(a) * r * 0.62)), y = cy + Math.sin(a) * r; c.fillStyle = INK; c.beginPath(); c.moveTo(x - 10, y + 12); c.lineTo(x, y + 32); c.lineTo(x + 10, y + 12); c.fill(); letter(c, t, x, y, 19); });
  c.restore();
}
function nearby(c: Ctx, s: Shelf, here: Paint[], places: Box[]) {
  c.fillStyle = "#ffffff"; c.fillRect(0, 0, W, H); asked(c, s.what, here.length, MAP);
  here.forEach((p, i) => {
    const b = places[i]!, t = p.thing, x = b.x + 184, w = b.w - 190;
    if (i) { c.fillStyle = "#e4e5df"; c.fillRect(b.x, b.y, b.w, 1); }
    letter(c, t, b.x + 20, b.y + 34); sign(c, p, { x: b.x + 52, y: b.y + 14, w: 114, h: 114 });
    let y = write(c, t.name, { x, y: b.y + 12, w, h: 30 }, { size: 23, least: 16, most: 1, font: SANS, color: INK, bold: true });
    if (t.rating) { stars(c, t.rating, x, y + 14, 16); y += 28; }
    if (t.line) y = write(c, t.line, { x, y: y + 2, w, h: 24 }, { size: 17, least: 13, most: 1, font: SANS, color: SOFT });
    const last = [t.price, t.place].filter(Boolean).join("  ·  ");
    if (last) write(c, last, { x, y: y + 4, w, h: 24 }, { size: 18, least: 13, most: 1, font: SANS, color: INK, bold: true });
  });
  map(c, s);
}
/** One order of the shelf. */
export function scene(c: Ctx, s: Shelf, here: Paint[]) {
  const places = placesOf(s.form, here.length);
  if (s.form === "packaging") shop(c, here, places); else if (s.form === "listing") results(c, s, here, places); else nearby(c, s, here, places);
}
/** One thing by itself, large, with its letter and name under it. */
function closer(c: Ctx, s: Shelf, p: Paint, whole: boolean) {
  const { width: w, height: h } = CLOSE, foot = 78;
  c.fillStyle = "#f3f2ed"; c.fillRect(0, 0, w, h); c.fillStyle = "#ffffff"; c.fillRect(0, h - foot, w, foot);
  if (whole && p.picture) { const at = fitted(p.picture, { x: 20, y: 20, w: w - 40, h: h - foot - 40 }); c.drawImage(p.picture, at.x, 20 + (h - foot - 40 - at.h) / 2, at.w, at.h); }
  else if (s.form === "local") sign(c, p, { x: 20, y: 20, w: w - 40, h: h - foot - 40 }); else thing(c, p, { x: 60, y: 28, w: w - 120, h: h - foot - 60 }, packs(s));
  letter(c, p.thing, 44, h - foot / 2, 20); write(c, p.thing.name, { x: 80, y: h - foot / 2 - 17, w: w - 110, h: 34 }, { size: 26, least: 16, most: 1, font: SANS, color: INK, bold: true });
}

const canvasOf = (width: number, height: number) => { const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height; const c = canvas.getContext("2d"); if (!c) throw new Error("This browser can’t draw the shelf, so use another one."); c.imageSmoothingQuality = "high"; return { canvas, c }; };
const opened = (blob: Blob) => createImageBitmap(blob).catch(() => { throw new Error(CANT_OPEN); });
/** A picture without the paper around its content, so it stands on the shelf like the others. */
async function cutOut(blob: Blob): Promise<Cover> {
  const bitmap = await opened(blob), { canvas, c } = canvasOf(bitmap.width, bitmap.height);
  c.drawImage(bitmap, 0, 0); bitmap.close();
  const all = c.getImageData(0, 0, canvas.width, canvas.height), b = contentBox(all.data, canvas.width, canvas.height), kept = canvasOf(b.w, b.h), clear = clearedEdges(all.data, canvas.width, canvas.height);
  if (clear) { all.data.set(clear); c.putImageData(all, 0, 0); }
  kept.c.drawImage(canvas, b.x, b.y, b.w, b.h, 0, 0, b.w, b.h);
  return kept.canvas;
}
/** No two of them have the same colours or the same picture on them, as far as there are enough. */
export function drawings(s: Shelf): Record<string, string> {
  const colours = new Set<number>(), pictures = new Set<number>(), out: Record<string, string> = {};
  for (const t of s.things) for (let n = 0; ; n++) { const from = `${t.name}${n || ""}`, a = artOf(from); if (n < 200 && (colours.has(a.colours) || pictures.has(a.picture))) continue; colours.add(a.colours); pictures.add(a.picture); out[t.id] = from; break; }
  return out;
}
const DRAWN = "The shelf couldn’t be drawn. Try again.";
/** Draws the shelf in all six orders, or in the first few. `pictures` are those somebody added, by letter. */
export async function drawShelf(s: Shelf, pictures: Record<string, Pictures>, most = Infinity): Promise<File[]> {
  const drawn = drawings(s), paints = await Promise.all(s.things.map(async (t): Promise<Paint> => { const front = pictures[t.id]?.front; return { thing: t, drawn: drawn[t.id], ...(front ? { picture: s.form === "local" ? await opened(front) : await cutOut(front) } : {}) }; })), out: File[] = [];
  for (const [n, order] of shelfOrders(s.things.length).slice(0, most).entries()) { const { canvas, c } = canvasOf(W, H); scene(c, s, order.map((i) => paints[i]!)); out.push(new File([await jpeg(canvas, DRAWN)], shelfPicture(n + 1), { type: "image/jpeg" })); }
  return out;
}
/** Draws each of them close up: its own pictures where somebody added some, and otherwise what stands on the shelf, larger. So nothing is told apart by having no picture. */
export async function drawClose(s: Shelf, pictures: Record<string, Pictures>): Promise<File[]> {
  const out: File[] = [], drawn = drawings(s);
  for (const t of s.things) {
    const { front, close = [] } = pictures[t.id] ?? {}, shown: { blob?: Blob; whole: boolean }[] = close.length ? close.map((blob) => ({ blob, whole: true })) : [{ blob: front, whole: false }];
    for (const [n, { blob, whole }] of shown.entries()) { const { canvas, c } = canvasOf(CLOSE.width, CLOSE.height); closer(c, s, { thing: t, drawn: drawn[t.id], ...(blob ? { picture: whole || s.form === "local" ? await opened(blob) : await cutOut(blob) } : {}) }, whole); out.push(new File([await jpeg(canvas, DRAWN)], closePicture(t.id, n + 1), { type: "image/jpeg" })); }
  }
  return out;
}
