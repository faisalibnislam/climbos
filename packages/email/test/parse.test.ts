import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Subject } from "@climbos/engine";
import { emailOf, imagesOf, linksOf, parseEml, previewOf, remoteImages, textOf, type EmailFile } from "../src/index.ts";

const fx = (n: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${n}`, import.meta.url)));
const file = (name: string, mime = "application/octet-stream"): EmailFile => ({ name, mime, bytes: fx(name) });
const subject = (o: Partial<Subject> = {}): Subject => ({ type: "newsletter", title: "", files: [], fields: {}, ...o });

describe("parseEml", () => {
  it("reads a text-only email", async () => {
    const e = await parseEml(fx("plain.eml"));
    expect(e.subject).toBe("Plain hello");
    expect(e.fromName).toBe("Ada Lovelace");
    expect(e.fromAddress).toBe("ada@example.com");
    expect(e.parts).toEqual({ html: false, text: true });
    expect(e.html).toBeNull();
    expect(e.text).toContain("plain text email");
    expect(e.preview).toMatch(/^Hi there/);
    expect(e.source).toBe("eml");
    expect(e.size).toBe(fx("plain.eml").length);
  });
  it("reads an HTML-only email with a reply-to", async () => {
    const e = await parseEml(fx("html-only.eml"));
    expect(e.parts).toEqual({ html: true, text: false });
    expect(e.replyTo).toBe("help@example.com");
    expect(e.preview).toBe("Hello world Read more");
    expect(e.html).toContain("<b>world</b>");
  });
  it("reads quoted-printable ISO-8859-1 and a base64 UTF-8 subject", async () => {
    const e = await parseEml(fx("latin1-qp.eml"));
    expect(e.subject).toBe("Grüße ☕");
    expect(e.fromName).toBe("Café Schön");
    expect(e.text).toContain("Grüße aus dem café!");
  });
  it("keeps inline pictures by cid", async () => {
    const e = await parseEml(fx("cid.eml"));
    expect(e.inline).toHaveLength(1);
    expect(e.inline[0]?.cid).toBe("logo123");
    expect(e.inline[0]?.mime).toBe("image/png");
    expect(e.inline[0]?.bytes.length).toBeGreaterThan(10);
  });
  it("reads DKIM, List-Unsubscribe and results headers", async () => {
    const e = await parseEml(fx("signed.eml"));
    expect(e.dkim).toEqual([{ domain: "mail.example.com", selector: "s1" }]);
    expect(e.listUnsubscribe).toContain("https://mail.example.com/u/1");
    expect(e.listUnsubscribePost).toBe("List-Unsubscribe=One-Click");
    expect(e.authResults[0]).toContain("spf=pass");
    expect(e.parts).toEqual({ html: true, text: true });
  });
});

describe("what a sent email carries", () => {
  const mail = (body: string) => new TextEncoder().encode(`From: Sam <sam@lark.example>\r\nTo: Sarah Miles <sarah@x.example>\r\nSubject: Hi\r\nMIME-Version: 1.0\r\n${body}`);
  it("keeps whom it was sent to and the names of its attachments", async () => {
    const e = await parseEml(mail('Content-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nHello Sarah\r\n--b\r\nContent-Type: application/pdf; name="Sam CV.pdf"\r\nContent-Disposition: attachment; filename="Sam CV.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERi0=\r\n--b--\r\n'));
    expect([e.toName, e.attachments]).toEqual(["Sarah Miles", ["Sam CV.pdf"]]);
  });
  it("has neither when there is none, and an inline picture isn't one", async () => {
    const e = await parseEml(fx("cid.eml"));
    expect(e.attachments).toEqual([]);
  });
});

describe("emailOf", () => {
  it("prefers the first .eml, then .html, then the pasted text", async () => {
    const e1 = await emailOf(subject({ text: "pasted" }), [file("newsletter.html", "text/html"), file("plain.eml")]);
    expect(e1.source).toBe("eml");
    const e2 = await emailOf(subject({ text: "pasted" }), [file("newsletter.html", "text/html")]);
    expect(e2.source).toBe("html");
    const e3 = await emailOf(subject({ text: "just words" }), []);
    expect(e3.source).toBe("text");
    expect(e3.text).toBe("just words");
    expect(e3.html).toBeNull();
  });
  it("knows an email file by its type when its name has no extension, as an API asset may", async () => {
    const eml = { ...file("plain.eml", "message/rfc822"), name: "asset-1" }, html = { ...file("newsletter.html", "text/html; charset=utf-8"), name: "asset-2" };
    expect((await emailOf(subject({ text: "pasted" }), [eml])).source).toBe("eml");
    expect((await emailOf(subject({ text: "pasted" }), [html])).source).toBe("html");
    expect((await emailOf(subject({ text: "pasted" }), [html, eml])).source).toBe("eml");
    const txt: EmailFile = { name: "notes", mime: "text/plain", bytes: new TextEncoder().encode("Hello from a file") };
    expect((await emailOf(subject({ text: "pasted" }), [txt])).text).toBe("Hello from a file");
    // Neither the name nor the type says email: the pasted text stays.
    expect((await emailOf(subject({ text: "pasted" }), [{ ...txt, mime: "application/octet-stream" }])).text).toBe("pasted");
  });
  it("reads an uploaded .txt as pasted plain text, after any .eml or .html", async () => {
    const txt: EmailFile = { name: "Spring News.TXT", mime: "text/plain", bytes: new TextEncoder().encode("Hello from a text file, caf\u00e9") };
    const e = await emailOf(subject({ text: "pasted", fields: { format: "html" } }), [txt]);
    expect(e.source).toBe("text");
    expect(e.text).toBe("Hello from a text file, caf\u00e9");
    expect(e.html).toBeNull();
    expect(e.parts).toEqual({ html: false, text: true });
    expect(e.preview).toMatch(/^Hello from a text file/);
    expect((await emailOf(subject(), [txt, file("plain.eml")])).source).toBe("eml");
    expect((await emailOf(subject(), [txt, file("newsletter.html", "text/html")])).source).toBe("html");
  });
  it("lets the person's words win", async () => {
    const e = await emailOf(subject({ title: "My subject", fields: { preview: "My preview", fromName: "Me", fromAddress: "me@x.com" } }), [file("plain.eml")]);
    expect(e.subject).toBe("My subject");
    expect(e.preview).toBe("My preview");
    expect(e.fromName).toBe("Me");
    expect(e.fromAddress).toBe("me@x.com");
  });
  it("ignores empty person fields", async () => {
    const e = await emailOf(subject({ title: "", fields: { preview: "", fromName: "" } }), [file("plain.eml")]);
    expect(e.subject).toBe("Plain hello");
    expect(e.fromName).toBe("Ada Lovelace");
  });
  it("treats pasted text as HTML when format is html", async () => {
    const e = await emailOf(subject({ text: "<p>Hi <i>you</i></p>", fields: { format: "html" } }), []);
    expect(e.source).toBe("html");
    expect(e.html).toBe("<p>Hi <i>you</i></p>");
    expect(e.parts).toEqual({ html: true, text: false });
  });
});

describe("html helpers", () => {
  const html = new TextDecoder().decode(fx("newsletter.html"));
  it("textOf drops style, script, head and hidden elements", () => {
    const t = textOf(html);
    expect(t).toContain("Weekly digest");
    expect(t).not.toContain("color:red");
    expect(t).not.toContain("alert");
    expect(t).not.toContain("Three things");
  });
  it("linksOf resolves against a base", () => {
    expect(linksOf(html, "https://example.com/")).toEqual([
      { href: "https://example.com/pricing", text: "See pricing" },
      { href: "https://example.com/blog", text: "read the blog" },
    ]);
    expect(linksOf(html)[0]?.href).toBe("/pricing");
  });
  it("imagesOf marks pixels", () => {
    const imgs = imagesOf(html);
    expect(imgs.map((i) => i.pixel)).toEqual([false, true, true, false]);
    expect(imgs[0]).toEqual({ src: "https://cdn.example.com/hero.png", width: 600, height: 300, alt: "Hero", pixel: false });
  });
  it("previewOf reads the hidden preheader, else the visible text", async () => {
    const e = await emailOf(subject({ text: html, fields: { format: "html" } }), []);
    expect(e.preview).toBe("Three things that shipped this week");
    expect(previewOf(e)).toBe("Three things that shipped this week");
    const long = await emailOf(subject({ text: `<p>${"word ".repeat(100)}</p>`, fields: { format: "html" } }), []);
    expect(long.preview.length).toBeLessThanOrEqual(140);
    expect(long.preview.length).toBeGreaterThan(130);
  });
  it("remoteImages skips pixels, repeats and non-http", async () => {
    const e = await emailOf(subject({ text: html + '<img src="cid:a"><img src="data:image/png;base64,AA"><img src="http://x.example.com/b.png">', fields: { format: "html" } }), []);
    expect(remoteImages(e)).toEqual(["https://cdn.example.com/hero.png", "http://x.example.com/b.png"]);
    expect(remoteImages(e, 1)).toEqual(["https://cdn.example.com/hero.png"]);
  });
});
