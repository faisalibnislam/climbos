// Makes the visitors' pictures: node faces/make.mjs <folder of originals> <output folder> [ids]
// Each original is a 512 × 512 cut-out. It gets its own light background and is saved at 512 and 128 pixels.
// Set SHARP to any file inside a package that depends on sharp.
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { createRequire } from "node:module";
import { background } from "../src/faces.ts"; import groups from "../shared/faces.json" with { type: "json" };

const [,, from, to, only] = process.argv, sharp = createRequire(process.env.SHARP ?? import.meta.url)("sharp");
function rgb({ l, c, h }, lighter = 0) {
  const L = l + lighter, a = c * Math.cos(h * Math.PI / 180), b = c * Math.sin(h * Math.PI / 180);
  const x = (L + .3963377774 * a + .2158037573 * b) ** 3, y = (L - .1055613458 * a - .0638541728 * b) ** 3, z = (L - .0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [4.0767416621 * x - 3.3077115913 * y + .2309699292 * z, -1.2684380046 * x + 2.6097574011 * y - .3413193965 * z, -.0041960863 * x - .7034186147 * y + 1.707614701 * z];
  return `rgb(${linear.map((v) => Math.round(255 * Math.min(1, Math.max(0, v <= .0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - .055))))})`;
}
const ids = only ? only.split(",") : Object.values(groups).flatMap((s) => s.match(/.{3}/g)).map((x) => String(parseInt(x, 36)).padStart(5, "0"));
for (const s of [512, 128]) fs.mkdirSync(path.join(to, String(s)), { recursive: true });
let n = 0; const start = Date.now(); sharp.concurrency(1);
await Promise.all(Array.from({ length: Math.max(2, os.cpus().length - 4) }, async () => {
  while (n < ids.length) {
    const id = ids[n++], b = background(id), [big, small] = [512, 128].map((s) => path.join(to, String(s), `${id}.webp`));
    if (fs.existsSync(big) && fs.existsSync(small)) continue;
    const back = Buffer.from(`<svg width="512" height="512"><defs><radialGradient id="g" cx=".5" cy=".38" r=".75"><stop offset="0" stop-color="${rgb(b, .022)}"/><stop offset="1" stop-color="${rgb(b)}"/></radialGradient></defs><rect width="512" height="512" fill="url(#g)"/></svg>`);
    const { data, info: raw } = await sharp(back).composite([{ input: path.join(from, `profile-${id}.png`) }]).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const webp = { quality: 84, effort: 6, smartSubsample: true };
    await sharp(data, { raw }).webp(webp).toFile(big);
    await sharp(data, { raw }).resize(128, 128, { kernel: "lanczos3" }).webp(webp).toFile(small);
  }
}));
console.log(`${ids.length} pictures in ${Math.round((Date.now() - start) / 1000)} s`);
