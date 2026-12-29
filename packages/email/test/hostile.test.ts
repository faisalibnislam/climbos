// Emails made to be slow, of the largest size that is read. Each took from two seconds to minutes with the patterns that were here before.
import { expect, test } from "vitest";
import { clean, contentChecks, emailOf } from "../src/index.ts";
import { TOO_DEEP } from "../src/parse.ts";

const MB = 1024 * 1024, full = (s: string, n: number) => s.repeat(Math.ceil(n / s.length)).slice(0, n), subject = { type: "newsletter", title: "", fields: {}, files: [] } as never;
const read = (name: string, body: string) => emailOf(subject, [{ name, mime: "", bytes: new TextEncoder().encode(body) }]), page = (body: string) => read("a.html", body);
const o = { image: () => null, link: (n: number) => `/l/${n}` };
/** The machines that run this can be busy, so the limit is far above what it takes, and far below what it took. */
const quick = (name: string, work: () => unknown) => test(name, async () => { const at = performance.now(); await work(); expect(performance.now() - at).toBeLessThan(3000); });

quick("what the checks look for, begun and never ended", async () => { for (const s of ["<meta ", "<meta name=", "width:"]) contentChecks(await page(full(s, 2 * MB)), { type: "newsletter", brand: "" }); contentChecks(await page(`width:${full(" ", 2 * MB)}`), { type: "newsletter", brand: "" }); });
quick("styles whose parts never end, and a size of one endless number", async () => {
  for (const css of [`.a{background:url(${full(" ", 200_000)}`, `${full("[", 500_000)}{color:red}`, `.a{color:red}${full("/* ", 500_000)}`]) clean(await page(`<style>${css}</style>Hi`), o);
  for (const style of [`max-height:${full("0", 200_000)}x;overflow:hidden`, `font:${full("1", 200_000)}`, `background:url(${full(" ", 200_000)}`]) clean(await page(`<p style="${style}">Hi</p>`), o);
  clean(await page(`<img src=x width="1${full(" ", 200_000)}x">`), o);
});
quick("a plain text without a space, full of dots, or of marks", async () => { for (const s of ["a", "a.", "a@a.", ".", "a-"]) clean(await read("a.txt", full(s, MB)), o); clean(await read("a.txt", `https://a.b/${full(".", 200_000)}x`), o); });
quick("headers as long as they may be", async () => {
  for (const s of ["a", "<", "<https://", "a@"]) { const e = await read("a.eml", `From: A <a@b.example>\nSubject: Hi\nReturn-Path: ${full(s, 100_000)}\nList-Unsubscribe: ${full(s, 100_000)}\n\nHi`); contentChecks(e, { type: "newsletter", brand: "" }); }
});
quick("a hundred thousand boxes inside one another aren’t read at all, and as many side by side are", async () => {
  await expect(page(full("<div>", 2 * MB))).rejects.toThrow(TOO_DEEP);
  await expect(read("a.eml", `From: A <a@b.example>\nContent-Type: text/html\n\n${full("<table>\n", MB)}`)).rejects.toThrow(TOO_DEEP);
  for (const s of ["<div>a</div>", "<p>a", "<br>", "<tr><td>a"]) expect((await page(full(s, 500_000))).html).toHaveLength(500_000);
});
test("what they read stays the same", async () => {
  const css = async (s: string) => clean(await page(`<style>${s}</style>Hi`), o).css;
  expect(await css('.a[href=".b"] .c{color:red}/* x */.d{background:url( "x" ) #fff}.e{background:url(x) red}')).toBe('.mail .m-a[href=".b"] .m-c{color:red}.mail .m-d{background:#fff}.mail .m-e{background:red}');
  const text = clean(await read("a.txt", "Go to (https://a.example/b). Or a.b+c@d.example, -x@y.example; www.e.example! and shop.com/a"), o).links.map((l) => l.text);
  expect(text).toEqual(["https://a.example/b", "a.b+c@d.example", "x@y.example", "www.e.example", "shop.com/a"]);
  expect((await read("a.eml", "From: A <a@b.example>\nReturn-Path: <bounce@c.example>\n\nHi")).returnPath).toBe("bounce@c.example");
  expect((await page('<div style="font-size:0">No</div><div style="font:0/0 a">No</div><div style="font:bold 0.5px a">Yes</div><div style="max-height:0.0px;overflow:hidden">No</div>')).preview).toBe("No");
});
