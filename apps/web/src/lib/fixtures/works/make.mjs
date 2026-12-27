// Makes the files here that no editor writes by hand: story.docx with the Mac's own Word writer, and the PDFs with Chromium.
// Run it from apps/runner, where Playwright is: node ../web/src/lib/fixtures/works/make.mjs. Every word in them was written for these tests.
import { execFileSync } from "node:child_process";
import { writeFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
const { chromium } = createRequire(join(process.cwd(), "package.json"))("playwright"), here = import.meta.dirname, at = (name) => join(here, name);

const page = (body, css = "") => `<!doctype html><meta charset=utf-8><style>${css}</style>${body}`;
writeFileSync(at("story.html"), page("<h1>The Late Van</h1><p>Chapter 1</p><p>The rain came early that year. Ada put the <b>kettle</b> on and waited for the van.</p><p>“You’re late,” she said — and he was.</p><p>Chapter 2</p><p>He took off his hat. 下雨了。 বৃষ্টি এল।</p>"));
execFileSync("textutil", ["-convert", "docx", "-output", at("story.docx"), at("story.html")]);
rmSync(at("story.html"));

const SAID = ["The rain came early that year, and it stayed.", "Nobody in the valley had seen the like of it.", "Ada put the kettle on and waited for the van, which was late, as it was on every other day of that long and extraordinarily unremarkable winter.", "He took off his hat and said nothing at all."];
const para = (n) => `<p>${Array.from({ length: 6 }, (_, i) => SAID[(i + n) % 4]).join(" ")}</p>`;
const book = page([1, 2].map((c) => `<h2>Chapter ${c}</h2>${Array.from({ length: 9 }, (_, i) => para(i)).join("")}<p>That was the end of chapter ${c}.</p>`).join(""), "body{font:15px/1.5 Georgia;text-align:justify;hyphens:auto}p{margin:0;text-indent:1.6em}h2{text-align:center;margin:2em 0;break-before:page}");
const script = page(`<pre>${["INT. KITCHEN - DAY", "", "Ada waits by the kettle. It has been on for longer than", "any kettle should be.", "", "                    ADA", "          You’re late, and the tea is", "          cold.", "", "EXT. YARD - NIGHT", "", "Rain."].join("\n")}</pre>`, "pre{font:16px/1.2 'Courier New'}");
const scan = page(`<svg width=500 height=600 viewBox="0 0 50 60"><rect width=50 height=60 fill=#eee />${Array.from({ length: 20 }, (_, i) => `<path d="M4 ${4 + i * 2.6}h${30 + ((i * 7) % 12)}" stroke=#333 stroke-width=.8 />`).join("")}</svg>`);
const browser = await chromium.launch();
for (const [name, html, more] of [
  ["book.pdf", book.replace("<html", "<html lang=en"), { displayHeaderFooter: true, headerTemplate: "<div style='font-size:9px;width:100%;text-align:center'>THE LATE VAN</div>", footerTemplate: "<div style='font-size:9px;width:100%;text-align:center'><span class=pageNumber></span></div>", margin: { top: "70px", bottom: "70px", left: "80px", right: "80px" } }],
  ["script.pdf", script], ["scan.pdf", scan],
]) { const tab = await browser.newPage(); await tab.setContent(html); await tab.evaluate(() => { document.documentElement.lang = "en"; }); await tab.pdf({ path: at(name), format: "A5", ...more }); }
await browser.close();
