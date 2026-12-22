// Draws the strips of shapes at the top of climbOS's emails, and the logo as a picture, because mail apps don't show SVG.
//   node --import tsx sample/mail-art.ts   → apps/web/public/email/
import { mkdir, readFile } from "node:fs/promises";
import sharp from "sharp";

const out = new URL("../../web/public/email/", import.meta.url), file = (n: string) => decodeURIComponent(new URL(n, out).pathname), I = "#171f13", L = "#c9b6f4", M = "#ffb938", W = "#ffffff";
const grid = Array.from({ length: 25 }, (_, n) => `<path d="M${n * 50} 0v200"/>`).join("") + [0, 50, 100, 150, 200].map((y) => `<path d="M0 ${y}h1200"/>`).join(""), dot = (x: number, y: number, r: number, c: string) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/>`, box = (x: number, y: number, w: number, h: number, c: string) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${c}"/>`, poly = (pts: string, c: string) => `<polygon points="${pts}" fill="${c}"/>`;
const card = (x: number, y: number, w: number, h: number) => box(x + 8, y + 8, w, h, I) + `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${W}" stroke="${I}" stroke-width="2"/>`;
const ART: Record<string, string> = {
  key: box(0, 0, 200, 200, I) + dot(100, 100, 74, M) + dot(100, 100, 28, I) + poly("200,64 640,64 640,136 200,136", M) + box(480, 136, 40, 50, M) + box(560, 136, 40, 34, M) + poly("900,200 1040,0 1200,0 1200,200", L),
  people: [0, 1, 2, 3, 4].map((n) => dot(150 + n * 170, 62, 42, [M, I, L, W, I][n]!) + `<path d="M${70 + n * 170} 200a80 82 0 0 1 160 0z" fill="${[I, L, I, M, W][n]}"/>`).join("") + box(1000, 0, 200, 200, I) + dot(1100, 100, 70, M),
  words: poly("0,0 260,0 90,200 0,200", I) + card(330, 28, 420, 116) + poly("390,142 390,190 440,142", W) + box(366, 62, 300, 12, "#d9dcd3") + box(366, 94, 210, 12, M) + [0, 1, 2].map((n) => dot(900 + n * 110, 100, 48, n === 1 ? I : L)).join(""),
  drop: [180, 150, 158, 84, 40].map((h, n) => box(80 + n * 110, 200 - h, 84, h, n > 2 ? M : I)).join("") + poly("760,0 960,0 1200,170 1200,200 1080,200", L) + dot(1090, 48, 48, I),
  week: Array.from({ length: 7 }, (_, n) => box(60 + n * 104, n % 2 ? 30 : 84, 84, n % 2 ? 170 : 116, [I, L, I, M, I, W, I][n]!)).join("") + `<path d="M880 200a160 160 0 0 1 320 0z" fill="${M}"/>` + `<path d="M960 200a80 80 0 0 1 160 0z" fill="${I}"/>`,
  search: poly("0,200 0,40 300,200", I) + dot(520, 100, 88, I) + dot(520, 100, 58, W) + poly("578,150 604,124 700,200 626,200", I) + [0, 1, 2, 3].map((n) => poly(`${820 + n * 90},200 ${910 + n * 90},0 ${950 + n * 90},0 ${860 + n * 90},200`, n % 2 ? M : L)).join(""),
  credit: [0, 1, 2, 3].map((n) => `<ellipse cx="260" cy="${170 - n * 34}" rx="130" ry="34" fill="${n % 2 ? I : M}" stroke="${I}" stroke-width="2"/>`).join("") + [0, 1].map((n) => `<ellipse cx="540" cy="${170 - n * 34}" rx="130" ry="34" fill="${n % 2 ? L : I}" stroke="${I}" stroke-width="2"/>`).join("") + poly("820,200 1200,0 1200,200", I) + dot(1110, 140, 40, M),
  watch: `<path d="M120 100q190-170 380 0q-190 170-380 0z" fill="${W}" stroke="${I}" stroke-width="3"/>` + dot(310, 100, 62, I) + dot(330, 82, 18, M) + box(700, 0, 500, 100, L) + box(800, 100, 400, 100, I) + dot(1100, 150, 36, M),
};
await mkdir(file("."), { recursive: true });
await Promise.all(Object.entries(ART).map(([name, shapes]) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="200" viewBox="0 0 1200 200"><rect width="1200" height="200" fill="#c3ef88"/><g stroke="${I}" stroke-width="1.5" fill="none" opacity=".75">${grid}</g>${shapes}<path d="M0 199h1200" stroke="${I}" stroke-width="2"/></svg>`)).png({ palette: true }).toFile(file(`${name}.png`))));
const logo = await readFile(new URL("../../web/public/brand/climbos-logo.svg", import.meta.url));
await sharp(logo, { density: 300 }).resize({ height: 104 }).png().toFile(file("logo.png"));
console.log((await sharp(file("logo.png")).metadata()).width);
