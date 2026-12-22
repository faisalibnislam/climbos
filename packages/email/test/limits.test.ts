import { describe, expect, it } from "vitest";
import type { Subject } from "@climbos/engine";
import { emailOf, parseEml, preheaderOf, textOf } from "../src/index.ts";

const enc = (s: string) => new TextEncoder().encode(s);
const subject = (o: Partial<Subject> = {}): Subject => ({ type: "newsletter", title: "", files: [], fields: {}, ...o });
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const withInline = (n: number, bigAt: number[] = []) => {
  let s = 'From: A <a@example.com>\r\nSubject: Many\r\nMIME-Version: 1.0\r\nContent-Type: multipart/related; boundary="B"\r\n\r\n--B\r\nContent-Type: text/html\r\n\r\n<p>hi</p>\r\n';
  for (let i = 0; i < n; i++) {
    const body = bigAt.includes(i) ? Buffer.alloc(2 * 1024 * 1024 + 10, 1).toString("base64") : PNG;
    s += `--B\r\nContent-Type: image/png\r\nContent-Transfer-Encoding: base64\r\nContent-ID: <c${i}>\r\nContent-Disposition: inline\r\n\r\n${body}\r\n`;
  }
  return enc(s + "--B--\r\n");
};

describe("limits", () => {
  it("refuses an email over 10 MB with a plain message", async () => {
    await expect(parseEml(new Uint8Array(10 * 1024 * 1024 + 1))).rejects.toThrow("This email is too big to read (over 10 MB).");
    await expect(emailOf(subject({ text: "x".repeat(10 * 1024 * 1024 + 1) }), [])).rejects.toThrow("too big");
  });
  it("keeps 20 inline pictures and counts the rest", async () => {
    const e = await parseEml(withInline(23));
    expect(e.inline).toHaveLength(20);
    expect(e.droppedInline).toBe(3);
  });
  it("drops an inline picture over 2 MB", async () => {
    const e = await parseEml(withInline(3, [1]));
    expect(e.inline.map((i) => i.cid)).toEqual(["c0", "c2"]);
    expect(e.droppedInline).toBe(1);
  });
  it("refuses MIME nested deeper than 20", async () => {
    let s = "From: a@example.com\r\nSubject: deep\r\nMIME-Version: 1.0\r\n";
    for (let i = 0; i < 30; i++) s += `Content-Type: multipart/mixed; boundary="b${i}"\r\n\r\n--b${i}\r\n`;
    s += "Content-Type: text/plain\r\n\r\nhi\r\n";
    await expect(parseEml(enc(s))).rejects.toThrow();
  });
  it("refuses huge headers", async () => {
    await expect(parseEml(enc(`From: a@example.com\r\nX-Big: ${"a".repeat(300 * 1024)}\r\n\r\nhi\r\n`))).rejects.toThrow();
  });
  it("cuts HTML over 2 MB and marks it", async () => {
    const html = "<p>" + "word ".repeat(500_000) + "</p>";
    const e = await emailOf(subject({ text: html, fields: { format: "html" } }), []);
    expect(e.htmlCut).toBe(true);
    expect(e.html!.length).toBeLessThanOrEqual(2 * 1024 * 1024);
    const small = await emailOf(subject({ text: "<p>hi</p>", fields: { format: "html" } }), []);
    expect(small.htmlCut).toBe(false);
  });
});

describe("hidden preheaders", () => {
  const pre = (style: string) => preheaderOf(`<div style="${style}">Secret line</div><p>Body</p>`);
  it.each([
    "max-height:0;overflow:hidden",
    "max-height: 0px !important; overflow: hidden",
    "font-size:0",
    "opacity:0",
    "line-height:0",
    "width:0;height:0",
    "display:none",
  ])("%s is hidden", (style) => {
    expect(pre(style)).toBe("Secret line");
    expect(textOf(`<div style="${style}">Secret line</div><p>Body</p>`)).toBe("Body");
  });
  it("max-height:0 alone, or a normal box, stays visible", () => {
    expect(pre("max-height:0")).toBe("");
    expect(pre("font-size:14px;opacity:1")).toBe("");
  });
});

describe("an MJML email", () => {
  // MJML wraps every block in font-size:0 to close the gaps between columns, and gives the text its own size further in.
  const mjml = `<div style="display:none;font-size:1px;max-height:0;overflow:hidden">Three pots for one balcony</div><div style="line-height:1.5"><table><tr><td style="direction:ltr;font-size:0px;padding:20px 0">
<div style="font-size:0px;text-align:left"><div style="font-family:Arial;font-size:13px;line-height:1">Hello Pat, your pots are ready.</div></div></td></tr></table></div>`;
  it("shows the text that sets its own size inside font-size:0", () => {
    expect(textOf(mjml)).toContain("Hello Pat, your pots are ready.");
    expect(textOf(mjml)).not.toContain("Three pots");
    expect(preheaderOf(mjml)).toBe("Three pots for one balcony");
  });
  it.each(["font-size:2em", "font-size:120%", "font-size:inherit", "color:red"])("still hides %s inside font-size:0", (style) => {
    expect(textOf(`<div style="font-size:0"><p style="${style}">Secret</p></div><p>Body</p>`)).toBe("Body");
  });
  it("never shows a size inside display:none", () => {
    expect(textOf('<div style="display:none"><p style="font-size:14px">Secret</p></div><p>Body</p>')).toBe("Body");
  });
});

describe(".html file encoding", () => {
  const f = (bytes: Uint8Array) => ({ name: "a.html", mime: "text/html", bytes });
  it("reads a meta charset", async () => {
    const b = Uint8Array.from([...enc('<meta charset="iso-8859-1"><p>caf'), 0xe9, ...enc("</p>")]);
    expect((await emailOf(subject(), [f(b)])).text ?? (await emailOf(subject(), [f(b)])).html).toContain("café");
  });
  it("reads an http-equiv content charset", async () => {
    const b = Uint8Array.from([...enc('<meta http-equiv="Content-Type" content="text/html; charset=windows-1252"><p>Gr'), 0xfc, ...enc("</p>")]);
    expect((await emailOf(subject(), [f(b)])).html).toContain("Grü");
  });
  it("reads a UTF-16 BOM and a UTF-8 BOM without keeping the mark", async () => {
    const u16 = new Uint8Array([0xff, 0xfe, ...Buffer.from("<p>Hé</p>", "utf16le")]);
    expect((await emailOf(subject(), [f(u16)])).html).toBe("<p>Hé</p>");
    const u8 = new Uint8Array([0xef, 0xbb, 0xbf, ...enc("<p>Hé</p>")]);
    expect((await emailOf(subject(), [f(u8)])).html).toBe("<p>Hé</p>");
  });
  it("falls back to UTF-8 for an unknown charset", async () => {
    const b = enc('<meta charset="nonsense"><p>Hé</p>');
    expect((await emailOf(subject(), [f(b)])).html).toContain("Hé");
  });
});
