// Small PowerPoint, Word and PDF files written by the tests, with the parts PowerPoint and Word give theirs.
import { createHash } from "node:crypto";
import { part, zipOf, type ZipEntry } from "../../../packages/scenes/src/zip.fixture.ts";

export { part, zipOf, type ZipEntry };
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships", A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const HEAD = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;
const TYPES = part("[Content_Types].xml", `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`);

/** One relationship: its id, its target, and whether it leads outside the file. */
export type Rel = [id: string, target: string, outside?: boolean];
export const rels = (list: Rel[]) => `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, to, out]) => `<Relationship Id="${id}" Type="${R}/x" Target="${to}"${out ? ` TargetMode="External"` : ""}/>`).join("")}</Relationships>`;

export const para = (text: string, props = "") => `<a:p>${props ? `<a:pPr${props}` : ""}<a:r><a:t>${text}</a:t></a:r></a:p>`;
export const bullet = (text: string) => para(text, `><a:buChar char="•"/></a:pPr>`);
export const shape = (paras: string, type = "", hidden = false) => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="x"${hidden ? ` hidden="1"` : ""}/><p:cNvSpPr/><p:nvPr>${type ? `<p:ph type="${type}"/>` : ""}</p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/>${paras}</p:txBody></p:sp>`;
export const photo = (id: string, alt = "") => `<p:pic><p:nvPicPr><p:cNvPr id="4" name="Picture 1" descr="${alt}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${id}"/></p:blipFill><p:spPr/></p:pic>`;
export const grid = (rows: string[][]) => `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="5" name="t"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><a:graphic><a:graphicData uri="table"><a:tbl>${rows.map((r) => `<a:tr h="1">${r.map((c) => `<a:tc><a:txBody><a:bodyPr/>${para(c)}</a:txBody></a:tc>`).join("")}</a:tr>`).join("")}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
export const slide = (inside: string, attrs = "") => `${HEAD}<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="${A}" xmlns:r="${R}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"${attrs}><p:cSld><p:spTree>${inside}</p:spTree></p:cSld></p:sld>`;

export type Slide = { xml: string; rels?: Rel[]; over?: Partial<ZipEntry> };
/** A deck whose slides are stored the other way round than they are shown, so only the relationships give the order. */
export function pptx(slides: Slide[], more: ZipEntry[] = [], main = "ppt/presentation.xml"): Uint8Array {
  const no = (i: number) => slides.length - i;
  return zipOf([
    TYPES,
    part(main, `${HEAD}<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="${R}"><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`).join("")}</p:sldIdLst></p:presentation>`),
    part("ppt/_rels/presentation.xml.rels", rels(slides.map((_, i): Rel => [`rId${i + 1}`, i % 2 ? `/ppt/slides/slide${no(i)}.xml` : `slides/slide${no(i)}.xml`]))),
    ...slides.flatMap((s, i) => [part(`ppt/slides/slide${no(i)}.xml`, s.xml, s.over), ...(s.rels ? [part(`ppt/slides/_rels/slide${no(i)}.xml.rels`, rels(s.rels))] : [])]),
    ...more,
  ]);
}

export const wp = (text: string, props = "") => `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ""}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
export const heading = (text: string, style = "Heading1") => wp(text, `<w:pStyle w:val="${style}"/>`);
export const item = (text: string) => wp(text, `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>`);
export const wtable = (rows: string[][]) => `<w:tbl>${rows.map((r) => `<w:tr>${r.map((c) => `<w:tc>${wp(c)}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`;
export const wphoto = (id: string, alt = "") => `<w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" name="Picture 1" descr="${alt}"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="${id}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
export const styles = (list: string) => part("word/styles.xml", `${HEAD}<w:styles xmlns:w="${W}">${list}</w:styles>`);
/** A Word file under the name Word for the web gives its main part, when asked. */
export function docx(body: string, links: Rel[] = [], more: ZipEntry[] = [], main = "document"): Uint8Array {
  return zipOf([
    TYPES,
    part(`word/${main}.xml`, `${HEAD}<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:a="${A}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><w:body>${body}<w:sectPr/></w:body></w:document>`),
    part(`word/_rels/${main}.xml.rels`, rels(links)), ...more,
  ]);
}

const md5 = (...all: Uint8Array[]) => createHash("md5").update(Buffer.concat(all)).digest();
/** RC4, which PDFs were first locked with. Node no longer has it. */
function rc4(key: Uint8Array, data: Uint8Array): Buffer {
  const s = Array.from({ length: 256 }, (_, i) => i), out = Buffer.alloc(data.length);
  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i]! + key[i % key.length]!) & 255; [s[i], s[j]] = [s[j]!, s[i]!]; }
  for (let n = 0, i = 0, j = 0; n < data.length; n++) { i = (i + 1) & 255; j = (j + s[i]!) & 255; [s[i], s[j]] = [s[j]!, s[i]!]; out[n] = data[n]! ^ s[(s[i]! + s[j]!) & 255]!; }
  return out;
}
const PAD = Buffer.from("28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A", "hex"), ID = Buffer.alloc(16, 7), padded = (s: string) => Buffer.concat([Buffer.from(s, "latin1"), PAD]).subarray(0, 32);
/** How a PDF is locked with a password to open it. An empty one opens for everyone, and only the owner may print. */
function lock(password: string) {
  const owner = rc4(md5(padded("the owner's")).subarray(0, 5), padded(password)), may = Buffer.alloc(4);
  may.writeInt32LE(-64);
  const key = md5(padded(password), owner, may, ID).subarray(0, 5);
  return {
    entry: `<< /Filter /Standard /V 1 /R 2 /O <${owner.toString("hex")}> /U <${rc4(key, PAD).toString("hex")}> /P -64 >>`,
    stream: (words: string, no: number) => rc4(md5(key, Buffer.from([no & 255, no >> 8, 0, 0, 0])).subarray(0, 10), Buffer.from(words, "latin1")).toString("latin1"),
  };
}

/** A PDF of letter pages. Each page is the lines on it, with the size of their letters. `password` locks it: an empty one only forbids printing. */
export function pdf(pages: [text: string, size: number][][], password?: string): Uint8Array {
  const locked = password === undefined ? null : lock(password);
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${pages.map((_, n) => `${4 + n * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  pages.forEach((lines, n) => {
    const plain = lines.map(([text, size], i) => `BT /F1 ${size} Tf 72 ${700 - i * 60} Td (${text}) Tj ET`).join("\n"), words = locked?.stream(plain, 5 + n * 2) ?? plain;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + n * 2} 0 R >>`, `<< /Length ${words.length} >>\nstream\n${words}\nendstream`);
  });
  if (locked) objects.push(locked.entry);
  let out = "%PDF-1.4\n";
  const at = objects.map((o, n) => { const here = out.length; out += `${n + 1} 0 obj\n${o}\nendobj\n`; return here; }), xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${locked ? ` /Encrypt ${objects.length} 0 R /ID [<${ID.toString("hex")}> <${ID.toString("hex")}>]` : ""} >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}
