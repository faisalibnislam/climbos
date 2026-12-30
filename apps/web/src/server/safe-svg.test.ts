// Which drawings are drawn at all. A drawing program can be kept busy for minutes, or made to take gigabytes, by a file of a few kilobytes, and nothing stops it once it has begun.
import sharp from "sharp";
import { describe, expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
const { drawPicture } = await import("./look-files"), { drawing } = await import("./safe-svg");
const NS = 'xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:svg="http://www.w3.org/2000/svg"', svg = (inside: string, before = "") => Buffer.from(`${before}<svg ${NS} width="300" height="100">${inside}</svg>`), many = (n: number, f: (n: number) => string) => Array.from({ length: n }, (_, k) => f(k)).join("");
const EXPORT = "This drawing holds a picture, an effect or very many shapes. Export the logo as PNG and use that.", why = (raw: Buffer) => drawPicture(raw, "wide").then(() => "ok", (e: Error) => e.message);
const rect = '<rect width="300" height="100" fill="#0f0"/>';

describe("ordinary logos pass", () => {
  test.each<[string, Buffer]>([
    ["Figma: a clip path, a mask and a gradient", Buffer.from('<svg width="120" height="40" viewBox="0 0 120 40" fill="none" xmlns="http://www.w3.org/2000/svg">\n<g clip-path="url(#clip0_1_2)">\n<mask id="mask0_1_2" style="mask-type:luminance" maskUnits="userSpaceOnUse" x="0" y="0" width="120" height="40">\n<path d="M120 0H0V40H120V0Z" fill="white"/>\n</mask>\n<g mask="url(#mask0_1_2)">\n<path fill-rule="evenodd" clip-rule="evenodd" d="M0 0H120V40H0V0Z" fill="url(#paint0_linear_1_2)"/>\n</g>\n</g>\n<defs>\n<linearGradient id="paint0_linear_1_2" x1="0" y1="0" x2="120" y2="40" gradientUnits="userSpaceOnUse">\n<stop stop-color="#112233"/>\n<stop offset="1" stop-color="#445566"/>\n</linearGradient>\n<clipPath id="clip0_1_2">\n<rect width="120" height="40" fill="white"/>\n</clipPath>\n</defs>\n</svg>\n')],
    ["Illustrator: a DOCTYPE, a style sheet and a clip path made with use", Buffer.from('<?xml version="1.0" encoding="utf-8"?>\r\n<!-- Generator: Adobe Illustrator 27.0.0, SVG Export Plug-In . SVG Version: 6.00 Build 0)  -->\r\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\r\n<svg version="1.1" id="Layer_1" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" x="0px" y="0px" viewBox="0 0 300 100" style="enable-background:new 0 0 300 100;" xml:space="preserve">\r\n<style type="text/css">\r\n\t.st0{clip-path:url(#SVGID_2_);}\r\n\t.st1{fill:url(#SVGID_3_);stroke:#000000;stroke-miterlimit:10;}\r\n</style>\r\n<g><defs><rect id="SVGID_1_" width="300" height="100"/></defs><clipPath id="SVGID_2_"><use xlink:href="#SVGID_1_"  style="overflow:visible;"/></clipPath><g class="st0"><radialGradient id="SVGID_3_" cx="150" cy="50" r="90" gradientUnits="userSpaceOnUse"><stop  offset="0" style="stop-color:#FFFFFF"/><stop  offset="1" style="stop-color:#000000"/></radialGradient><path class="st1" d="M0,0h300v100H0V0z"/></g></g>\r\n</svg>\r\n')],
    ["Inkscape: names of its own, and a path on a Windows computer", svg(`<sodipodi:namedview xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd" sodipodi:docname="C:\\logos\\a.svg"/>${rect}`)],
    ["a prefix, a byte order mark, words and letters from anywhere", Buffer.concat([Buffer.from("efbbbf", "hex"), Buffer.from('<svg:svg xmlns:svg="http://www.w3.org/2000/svg" width="300" height="100"><svg:title>Café &amp; Söhne 山 — a &lt;b&gt;</svg:title><svg:text x="9" y="50">Café &#8212; Söhne</svg:text></svg:svg>')])],
    ["a drawing of a few hundred shapes", svg(many(600, (n) => `<path d="M${n % 300} 0c1 2 3 4 5 6z" fill="#${String(n).padStart(3, "0")}"/>`))],
    ["a detailed path", svg(`<path d="M0 0${many(3000, (n) => `l${n % 7} ${n % 5}`)}z"/>`)],
  ])("%s", async (_, raw) => { expect(await why(raw)).toBe("ok"); });
});

describe("what could blow up isn't drawn", () => {
  const big = async () => (await sharp({ create: { width: 3000, height: 3000, channels: 3, background: "#000" } }).png().toBuffer()).toString("base64");
  test("a picture inside, under any name", async () => {
    const data = `data:image/png;base64,${await big()}`;
    for (const x of [`<image href="${data}" width="9" height="9"/>`, `<image\n xlink:href="${data}"/>`, `<svg:image href="${data}"/>`, `<x:image xmlns:x="http://www.w3.org/2000/svg" href="${data}"/>`, `<filter id="f"><feImage href="${data}"/></filter>`, "<IMAGE/>"]) expect(await why(svg(x)), x.slice(0, 40)).toBe(EXPORT);
  });
  test("filters, as elements or in a style, however they are written", async () => {
    for (const x of ["<filter/>", '<svg:filter id="a"/>', '<rect filter="blur(9px)"/>', '<rect filter="&#98;lur(9px)"/>', '<rect style="filter:blur(9px)"/>', '<rect style="fill:red; FILTER : drop-shadow(1px 1px 1px red)"/>', "<style>rect{filter:blur(9px)}</style>", "<style>rect{f\\69lter:blur(9px)}</style>", "<style><![CDATA[rect{fil]]><![CDATA[ter:blur(9px)}]]></style>", "<style>rect{fil<!-- -->ter:blur(9px)}</style>", "<style>rect{filter/**/:blur(9px)}</style>", '<rect style="f&#105;lter:blur(9px)"/>', '<style>@import url("data:text/css;base64,cmVjdHt9");</style>', "<style>&#64;import 'a.css';</style>"]) expect(await why(svg(x + rect)), x).toBe(EXPORT);
    expect(await why(svg(rect, '<?xml-stylesheet href="data:text/css;base64,cmVjdHt9"?>'))).toBe(EXPORT); expect(await why(svg('<rect filter="none" width="9" height="9"/>'))).toBe("ok");
  });
  test("names of its own for other text", async () => {
    for (const before of ['<!DOCTYPE svg [<!ENTITY a "b">]>', '<!DOCTYPE svg PUBLIC "x" "y" [\n<!ENTITY ns "z">\n]>', "<!DOCTYPE svg []>", "<!doctype svg [ ]>", '<!ENTITY a "b">']) expect(await why(svg(rect, before)), before).toBe(EXPORT);
  });
  test("another encoding, which could hide all of it", async () => {
    const text = `<svg ${NS} width="9" height="9">${rect}</svg>`; expect(await why(Buffer.from(`\ufeff${text}`, "utf16le"))).toBe(EXPORT); expect(await why(Buffer.from(text, "utf16le"))).toBe(EXPORT);
    for (const e of ["UTF-16", "utf-7", "IBM037", "UTF-32"]) expect(await why(svg(rect, `<?xml version="1.0" encoding="${e}"?>`)), e).toBe(EXPORT); expect(await why(svg(rect, "<?xml version='1.0' encoding='UTF-8' standalone='no'?>"))).toBe("ok");
    expect(await why(Buffer.concat([svg("<title>"), Buffer.from("ff", "hex")]))).toBe(EXPORT);
  });
  test("shapes that use shapes that use shapes, and patterns", async () => {
    const twice = (n: number, link: (id: string) => string) => `<g id="a0">${rect}</g>${many(n, (k) => `<g id="a${k + 1}">${link(`a${k}`)}${link(`a${k}`)}</g>`)}`;
    expect(await why(svg(twice(30, (id) => `<use href="#${id}"/>`)))).toBe(EXPORT); expect(await why(svg(twice(30, (id) => `<use xlink:href="#${id}"/>`)))).toBe(EXPORT); expect(await why(svg(twice(30, (id) => `<use href="&#35;${id}"/>`)))).toBe(EXPORT);
    expect(await why(svg('<g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g>'))).toBe(EXPORT); expect(await why(svg('<pattern id="p" width="1" height="1"/>'))).toBe(EXPORT); expect(await why(svg('<marker id="p"/>'))).toBe(EXPORT);
    const masks = `<style>${many(30, (k) => `.m${k + 1}{mask:url( '#k${k}' )}`)}</style>${many(31, (k) => `<mask id="k${k}"><rect class="m${k}"/><rect class="m${k}"/></mask>`)}`; expect(await why(svg(masks))).toBe(EXPORT);
  });
  test("too many shapes, too deep, too long a line or too many words", async () => {
    for (const x of [rect.repeat(6000), "<g opacity='.9'>".repeat(60) + rect + "</g>".repeat(60), `<path d="M0 0${many(30_000, (n) => `L${(n * 7919) % 300} ${(n * 104729) % 100}`)}"/>`, `<polygon points="${many(30_000, (n) => `${(n * 7919) % 300} ${(n * 104729) % 100} `)}"/>`, `<text>${"word ".repeat(2000)}</text>`, `<text id="t">${"word ".repeat(300)}</text>${'<use href="#t"/>'.repeat(1000)}`, '<circle r="150" stroke="red" stroke-dasharray=".5"/>'.repeat(3000), '<rect style="mix-blend-mode:multiply" width="300" height="100"/>'.repeat(2000), `<style>rect{mix-blend-mode:multiply}</style>${rect.repeat(2000)}`, `<radialGradient id="g"><stop/></radialGradient>${'<rect fill="url(#g)" width="300" height="100"/>'.repeat(3000)}`]) expect(await why(svg(x)), x.slice(0, 40)).toBe(EXPORT);
  });
  test("one that is broken is refused, and quickly", async () => {
    const at = performance.now(); for (const x of ["<g>", "</g>", "<g a='<'/>", `<a "${'<a "'.repeat(700_000)}`, "<!--".repeat(700_000), "<g ".repeat(900_000), `<style>${"/*".repeat(900_000)}</style>`]) expect(drawing(svg(x)), x.slice(0, 20)).toBe("heavy"); drawing(svg(`<g id="${"&#".repeat(900_000)}"/>`)); expect(performance.now() - at).toBeLessThan(2000);
  });
  test("what is no drawing is told apart", () => { for (const x of ["hello", "<html><svg/></html>", "", "GIF89a"]) expect(drawing(Buffer.from(x)), x).toBe("other"); expect(drawing(svg(rect))).toBe("fine"); });
});

test("nothing is fetched from anywhere but the drawing itself, not even from inside an address", async () => {
  const inner = Buffer.from(`<svg ${NS} width="300" height="100">${rect}</svg>`).toString("base64"), data = `data:image/svg+xml;base64,${inner}`;
  const bad: [string, Buffer][] = [
    ["include", svg(`<xi:include xmlns:xi="http://www.w3.org/2001/XInclude" href="${data}" parse="xml"/>`)], ["use", svg(`<use href="${data}#a"/>`)], ["xlink", svg(`<use xlink:href=" ${data}#a"/>`)], ["a file", svg('<use href="logo.svg#a"/>')], ["spelled out", svg('<use href="&#100;ata:x#a"/>')],
    ["fill", svg(`<rect width="9" height="9" fill="url(${data}#a)"/>`)], ["style", svg(`<rect width="9" height="9" style="fill:url( '${data}#a')"/>`)], ["sheet", svg(`<style>.a{mask:url("${data}#a")}</style>${rect}`)], ["base", Buffer.from(`<svg ${NS} xml:base="${data}" width="300" height="100"><use href="#a"/></svg>`)],
  ];
  for (const [name, raw] of bad) { expect(drawing(raw), name).toBe("heavy"); expect(await why(raw), name).toBe(EXPORT); }
  expect(drawing(svg(`<defs><g id="a">${rect}</g></defs><a href="https://larkmoor.example/"><use href="#a"/></a><rect width="9" height="9" fill="url( '#g' )"/>`))).toBe("fine");
});
