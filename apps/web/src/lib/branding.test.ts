// What the Branding page works out by itself: what isn't saved yet over what is, colors as people type them, pairs that are hard to read, and what a preview may hold.
import { expect, test } from "vitest";
import { usualLook } from "@climbos/engine/brand";
import { both, changed, hardPairs, insertAt, moveIn, PALETTE, previewPage, readColor, type Saved, tidyWords, withHttps } from "./branding";

const saved = (more: Partial<Saved> = {}): Saved => ({ on: true, company: "Studio", color: "#112233", website: "", footer: "", look: usualLook("#112233"), pictures: {}, drawn: {}, fonts: {}, wordings: {}, usual: { report: { subject: "Website report for {site}", heading: "Website report for {site}", message: "{summary}", button: "Read the report" } } as Saved["usual"], ...more });

test("later changes win, and leave the rest of a part alone", () => {
  const one = both({ look: { color: { ink: "#000000" }, corners: 4 }, words: { report: { subject: "A" } } }, { look: { color: { button: "#ff0000" }, corners: 8 }, words: { report: { heading: "B" }, hear: { subject: "C" } }, brand: { company: "X" } });
  expect(one).toEqual({ look: { color: { ink: "#000000", button: "#ff0000" }, corners: 8 }, words: { report: { subject: "A", heading: "B" }, hear: { subject: "C" } }, brand: { company: "X" } });
  // A list is one thing: the new one takes the place of the old one.
  expect(both({ look: { report: { order: ["a", "b"] } } }, { look: { report: { order: ["b"] } } }).look).toEqual({ report: { order: ["b"] } });
});
test("a new main color takes the header and the button along, unless they were chosen apart", () => {
  const now = changed(saved(), { brand: { color: "#445566" } }); expect(now.look.color).toMatchObject({ header: "#445566", button: "#445566", ink: "#2b2f28" });
  const apart = saved(); apart.look.color.button = "#aa0000"; expect(changed(apart, { brand: { color: "#445566" } }).look.color).toMatchObject({ header: "#445566", button: "#aa0000" });
  expect(changed(saved(), { brand: { color: "#445566" }, look: { color: { header: "#000000" } } }).look.color).toMatchObject({ header: "#000000", button: "#445566" });
});
test("words that are climbOS's own are kept as none, so they follow when climbOS changes them", () => {
  const usual = saved().usual.report; expect(tidyWords({ subject: "Website report for {site} ", heading: "Mine", message: " " }, usual)).toEqual({ subject: "", heading: "Mine", message: "" });
  expect(changed(saved({ wordings: { report: { subject: "S", heading: "", message: "", button: "" } } }), { words: { report: { heading: "H" } } }).wordings.report).toEqual({ subject: "S", heading: "H", message: "", button: "" });
});
test("a color is read as people write it", () => {
  for (const typed of ["#1F6FEB", "1f6feb", " #1f6feb ", "rgb(31, 111, 235)", "31 111 235"]) expect(readColor(typed)).toBe("#1f6feb");
  expect(readColor("#fa0")).toBe("#ffaa00"); for (const no of ["", "#12", "#12345", "red", "rgb(300,0,0)", "#1f6feb1", "12"]) expect(readColor(no)).toBeNull();
});
test("every color of the palette has a name of its own and can be used", () => {
  expect(new Set(PALETTE.map((c) => c.name)).size).toBe(PALETTE.length); for (const c of PALETTE) expect(readColor(c.hex)).toBe(c.hex);
});
test("a pair that is hard to read is named with how hard", () => {
  const look = usualLook("#112233"); expect(hardPairs(look)).toEqual([]);
  expect(hardPairs({ ...look, color: { ...look.color, ink: "#bbbbbb" } })).toEqual(["The text is hard to read on the paper: 1.9 to 1, and 4.5 is enough."]);
  // Words on a color are black or white by themselves, and on a few middling ones neither is enough.
  const grey = "#7c7c7c", hard = hardPairs({ ...look, color: { ...look.color, header: grey, button: grey } }); expect(hard).toHaveLength(2); expect(hard[0]).toContain("in the header"); expect(hard[1]).toContain("on the button");
  expect(hardPairs({ ...look, header: "white", color: { ...look.color, header: grey } })).toEqual([]);
});
test("a blank goes in where the cursor is, over what is selected, and never past the limit", () => {
  expect(insertAt("Hi , look", 3, 3, "{name}", 100)).toEqual({ text: "Hi {name}, look", at: 9 }); expect(insertAt("Hi you", 3, 6, "{name}", 100)).toEqual({ text: "Hi {name}", at: 9 });
  expect(insertAt("12345678", 8, 8, "{name}", 10)).toBeNull();
});
test("a part moves one place, and back in the usual order nothing is kept", () => {
  expect(moveIn(["a", "b", "c"], [], "c", -1)).toEqual(["a", "c", "b"]); expect(moveIn(["a", "b", "c"], ["a", "c", "b"], "c", 1)).toEqual([]); expect(moveIn(["a", "b"], [], "a", -1)).toEqual([]);
  // One that the kept order doesn't name yet stands at its usual place.
  expect(moveIn(["a", "b", "new", "c"], ["c", "b", "a"], "c", 1)).toEqual(["b", "c", "new", "a"]);
});
test("an address gets the https:// that people leave out", () => {
  expect(withHttps("example.com")).toBe("https://example.com"); expect(withHttps(" https://a.co ")).toBe("https://a.co"); expect(withHttps("http://a.co")).toBe("https://a.co"); expect(withHttps("")).toBe("");
});

const html = `<!doctype html><html lang="en"><head><title>x</title><style>@font-face{src:url('https://reports.studio.example/fonts/lora.woff2')}@media print{p{color:red}}</style></head><body style="margin:0"><p>Hi</p><a class="b" href="https://example.com/">Open</a></body></html>`;
test("a preview leads nowhere, and takes climbOS's fonts from this address", () => {
  const page = previewPage(html, { medium: "email", dark: true, end: false }); expect(page).not.toContain("href"); expect(page).toContain(`<a class="b">Open</a>`); expect(page).toContain("url('/fonts/lora.woff2')");
  // An email has no dark side of its own.
  expect(page).not.toContain("color-scheme");
});
test("a report shows its light or dark side whatever this screen uses, and a PDF is printed on white", () => {
  expect(previewPage(html, { medium: "report", dark: true, end: false })).toContain(":root{color-scheme:dark!important}"); expect(previewPage(html, { medium: "report", dark: false, end: false })).toContain(":root{color-scheme:light!important}");
  const pdf = previewPage(html, { medium: "pdf", dark: true, end: false }); expect(pdf).toContain(":root{color-scheme:light!important}"); expect(pdf).toContain("@media all{p{color:red}}");
});
test("the side of each color is settled here, since WebKit goes by the screen and not by what the page says", () => {
  const two = `<html><head><style>:root{--a:light-dark(#fff,color-mix(in oklab,var(--x,#1) 5%,#000));--b:light-dark(rgb(1,2,3), light-dark(#aaa,#bbb))}@media (prefers-color-scheme:dark){.x{color:red}}@media (prefers-color-scheme: light){.y{color:red}}</style></head><body>light-dark is a word</body></html>`;
  const light = previewPage(two, { medium: "report", dark: false, end: false }), dark = previewPage(two, { medium: "report", dark: true, end: false });
  expect(light).toContain("--a:#fff;--b:rgb(1,2,3)}@media (max-width:0px){.x{color:red}}@media (min-width:0px){.y"); expect(dark).toContain("--a:color-mix(in oklab,var(--x,#1) 5%,#000);--b:#bbb}@media (min-width:0px){.x{color:red}}@media (max-width:0px){.y"); expect(dark).toContain("light-dark is a word");
});
test("it opens at its end when the end is what changes", () => {
  const page = previewPage(html, { medium: "email", dark: false, end: true }); expect(page).toContain("column-reverse"); expect(page).toMatch(/<body style="margin:0"><div class="all"><p>Hi<\/p>.*<\/div><\/body>/); expect(previewPage(html, { medium: "email", dark: false, end: false })).not.toContain("column-reverse");
});
