// Makes the files here that no editor writes by hand: story.docx with the Mac's own Word writer, three PDFs with Chromium, and two as older programs wrote them.
// Run it from apps/runner, where Playwright is: node ../web/src/lib/fixtures/works/make.mjs. Names after it make only those PDFs. Every word in them was written for these tests.
import { execFileSync } from "node:child_process";
import { writeFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
const { chromium } = createRequire(join(process.cwd(), "package.json"))("playwright"), here = import.meta.dirname, at = (name) => join(here, name);

const page = (body, css = "") => `<!doctype html><meta charset=utf-8><style>${css}</style>${body}`;
writeFileSync(at("story.html"), page("<h1>The Late Van</h1><p>Chapter 1</p><p>The rain came early that year. Ada put the <b>kettle</b> on and waited for the van.</p><p>“You’re late,” she said — and he was.</p><p>Chapter 2</p><p>He took off his hat. 下雨了。 বৃষ্টি এল।</p>"));
if (process.argv.length < 3) execFileSync("textutil", ["-convert", "docx", "-output", at("story.docx"), at("story.html")]);
rmSync(at("story.html"));

const SAID = ["The rain came early that year, and it stayed.", "Nobody in the valley had seen the like of it.", "Ada put the kettle on and waited for the van, which was late, as it was on every other day of that long and extraordinarily unremarkable winter.", "He took off his hat and said nothing at all."];
const para = (n) => `<p>${Array.from({ length: 6 }, (_, i) => SAID[(i + n) % 4]).join(" ")}</p>`;
const book = page([1, 2].map((c) => `<h2>Chapter ${c}</h2>${Array.from({ length: 9 }, (_, i) => para(i)).join("")}<p>That was the end of chapter ${c}.</p>`).join(""), "body{font:15px/1.5 Georgia;text-align:justify;hyphens:auto}p{margin:0;text-indent:1.6em}h2{text-align:center;margin:2em 0;break-before:page}");
const script = page(`<pre>${["INT. KITCHEN - DAY", "", "Ada waits by the kettle. It has been on for longer than", "any kettle should be.", "", "                    ADA", "          You’re late, and the tea is", "          cold.", "", "EXT. YARD - NIGHT", "", "Rain."].join("\n")}</pre>`, "pre{font:16px/1.2 'Courier New'}");
const scan = page(`<svg width=500 height=600 viewBox="0 0 50 60"><rect width=50 height=60 fill=#eee />${Array.from({ length: 20 }, (_, i) => `<path d="M4 ${4 + i * 2.6}h${30 + ((i * 7) % 12)}" stroke=#333 stroke-width=.8 />`).join("")}</svg>`);
// Pages on a grid of lines, as scripts and typed books are: what starts or ends each page always stands at the same height.
const typed = (pages, lead, top = 60) => page(pages.map((lines) => `<pre>${lines.join("\n")}</pre>`).join(""), `@page{size:612px 792px;margin:0}pre{font:16px/${lead}px 'Courier New';margin:0;padding:${top}px 72px 0;break-after:page;height:700px;box-sizing:border-box}`);
const cue = (who, line) => [`${" ".repeat(20)}${who}`, `${" ".repeat(10)}${line}`, ""], ACTS = ["He turns the key.", "The rain gets louder.", "Nobody moves for a while.", "A van goes by.", "She pours the tea.", "The light goes out.", "He finds a candle.", "They both laugh."];
const grid = Array.from({ length: 8 }, (_, n) => ["INT. KITCHEN - DAY", "", ACTS[n], "", ...cue("MAYA", `This is line ${"abcdefgh"[n]} one.`), ...cue("JAMES", "I heard you."), ACTS[(n + 3) % 8], "", ...cue("MAYA", "Then say so."), ACTS[(n + 5) % 8], "", ...cue("JAMES", `And ${ACTS[n].toLowerCase()}`).slice(0, 2)]);
const cues = Array.from({ length: 8 }, (_, n) => [`          ${ACTS[n]}`, `${" ".repeat(20)}MAYA`, "          Say that again.", "", ACTS[(n + 1) % 8], "", ...cue("ADA", "No."), ACTS[(n + 4) % 8], "", `${" ".repeat(20)}JAMES`, `          ${ACTS[(n + 2) % 8]}`]);
const LINES = ["The rain came early that year and it stayed until", "the end of the harvest, which nobody had expected", "in a valley where the summers had always been dry."];
const chapters = Array.from({ length: 6 }, (_, n) => [`Chapter ${n + 1}`, "", "", ...Array.from({ length: 6 }, () => LINES).flat(), `So ended ${["one", "two", "three", "four", "five", "six"][n]}.`]);
const headed = Array.from({ length: 9 }, (_, n) => [`Lark / THE LATE VAN / ${n + 4}`, "", "", ...(n % 4 ? [] : [`Chapter ${n / 4 + 1}`]), ...Array.from({ length: 6 }, () => LINES).flat()]);
const only = process.argv.slice(2), browser = await chromium.launch();
for (const [name, html, more] of [
  ["book.pdf", book.replace("<html", "<html lang=en"), { displayHeaderFooter: true, headerTemplate: "<div style='font-size:9px;width:100%;text-align:center'>THE LATE VAN</div>", footerTemplate: "<div style='font-size:9px;width:100%;text-align:center'><span class=pageNumber></span></div>", margin: { top: "70px", bottom: "70px", left: "80px", right: "80px" } }],
  ["script.pdf", script], ["scan.pdf", scan],
  ["script-grid.pdf", typed(grid, 16)], ["script-cues.pdf", typed(cues, 16)], ["chapters.pdf", typed(chapters, 20)], ["headed.pdf", typed(headed, 28, 30)],
].filter(([name]) => !only.length || only.includes(name))) { const tab = await browser.newPage(); await tab.setContent(html); await tab.evaluate(() => { document.documentElement.lang = "en"; }); await tab.pdf({ path: at(name), format: "A5", preferCSSPageSize: name !== "book.pdf", ...more }); }
await browser.close();

/** A PDF whose fonts aren't in it. Each line is a font's number and its letters in that font's own encoding, as hex. */
function older(name, fonts, lines) {
  const text = `BT ${lines.map(([font, hex], i) => `/F${font} 12 Tf 1 0 0 1 60 ${500 - i * 40} Tm <${hex}> Tj`).join("\n")} ET`;
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 595] /Contents 4 0 R /Resources << /Font << ${fonts.map((f, i) => `/F${i} ${5 + i} 0 R`).join(" ")} >> >> >>`, `<< /Length ${text.length} >>\nstream\n${text}\nendstream`, ...fonts], at = [];
  let out = "%PDF-1.4\n";
  objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  writeFileSync(join(here, name), `${out}xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}
/** A font that names one of the character maps every PDF reader is expected to have. */
const asian = (base, map, order) => `<< /Type /Font /Subtype /Type0 /BaseFont /${base} /Encoding /${map} /DescendantFonts [<< /Type /Font /Subtype /CIDFontType0 /BaseFont /${base} /CIDSystemInfo << /Registry (Adobe) /Ordering (${order}) /Supplement 2 >> /DW 1000 /FontDescriptor << /Type /FontDescriptor /FontName /${base} /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >> >>] >>`;
older("older-asian.pdf", [asian("STSong-Light", "GBK-EUC-H", "GB1"), asian("HeiseiMin-W3", "90ms-RKSJ-H", "Japan1"), asian("HYSMyeongJo-Medium", "KSCms-UHC-H", "Korea1")], [
  [0, "b5dad2bbd5c220d3ea"], [0, "cfc2d3eac1cba3accbfdd4dab5c8d7c5c4c7c1bed7dccac7b3d9b5bdb5c4b3b5a1a3"], [0, "b5dab6fed5c2"],
  [1, "894a82aa8d7e82c182c4814194de8f9782cd927882ea82bd836f839382f091d282c182c482a282bd8142"], [2, "baf1b0a120bfcdbcad20b1d7b3e0b4c220b4cac0ba20c2f7b8a620b1e2b4d9b7c8b4d92e"],
]);
older("plain.pdf", ["<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"], ["The rain came early that year.", "Ada put the kettle on and waited."].map((l) => [0, Buffer.from(l).toString("hex")]));
