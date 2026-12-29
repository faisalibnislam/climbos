import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contentChecks, parseEml, spamWords, textOf, type Email } from "../src/index.ts";

const fx = (n: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${n}`, import.meta.url)));
const BODY = "<p>" + "A useful sentence about your week. ".repeat(12) + "</p>";
const mk = (o: Partial<Email> = {}): Email => ({
  subject: "Your weekly digest", preview: "", fromName: "Ada", fromAddress: "ada@news.example.com", replyTo: null,
  html: `<html><head><meta name="viewport" content="width=device-width"></head><body>${BODY}</body></html>`, text: null, source: "eml",
  parts: { html: true, text: true }, dkim: [], listUnsubscribe: null, listUnsubscribePost: null, authResults: [], inline: [],
  size: 1000, droppedInline: 0, htmlCut: false, ...o,
});
const withBody = (b: string, o: Partial<Email> = {}) => mk({ html: `<html><body>${b}</body></html>`, ...o });
const run = (e: Email, type: "newsletter" | "coldEmail" | "pressRelease" = "newsletter") => contentChecks(e, { type, brand: "example.com" });
const get = (e: Email, id: string, type: "newsletter" | "coldEmail" | "pressRelease" = "newsletter") => run(e, type).find((c) => c.id === id);

describe("spamWords", () => {
  it("finds whole phrases, ignoring case", () => {
    expect(spamWords("FREE money, act now!")).toEqual(expect.arrayContaining(["act now"]));
    expect(spamWords("Winner! 100% FREE")).toEqual(expect.arrayContaining(["winner", "100% free"]));
  });
  it("doesn't flag part of a word", () => {
    expect(spamWords("freedom and urgently")).toEqual([]);
    expect(spamWords("a guaranteed? no: unguaranteed")).toEqual(["guaranteed"]);
  });
});

describe("what the sending tool adds later isn't missing (E12, E13, E19, E22)", () => {
  const typed = { source: "text", html: null, text: "Hello there. ".repeat(40), parts: { html: false, text: true } } as const;
  it("a pasted newsletter isn't failed for the unsubscribe link and the address", () => {
    for (const id of ["unsubscribe", "address"]) {
      expect([id, get(mk(typed), id)!.result]).toEqual([id, "notChecked"]);
      expect(get(mk(typed), id)!.detail).toContain("Sending tools usually add");
    }
    // One that was sent has everything it will ever have.
    expect(get(mk(), "unsubscribe")!.result).toBe("fail");
    // A cold email is typed whole, so the line is the writer's to add.
    expect(get(mk(typed), "unsubscribe", "coldEmail")!.result).toBe("warning");
  });
  it("an .eml that was saved before it was sent isn't failed for its headers", () => {
    expect(get(mk({ unsent: true }), "listUnsubscribe")!.result).toBe("notChecked");
    expect(get(mk(), "listUnsubscribe")!.result).toBe("fail");
  });
  it("a click-tracking address behind a plain one isn't phishing", () => {
    expect(get(withBody('<a href="https://click.mailer.example/ls/click?u=1">www.lark.example</a>'), "linkText")!.result).toBe("pass");
    expect(get(withBody('<a href="https://evil.example/login">www.lark.example</a>'), "linkText")!.result).toBe("fail");
  });
  it("a box left empty in the form isn't a fault of the email", () => {
    expect(get(mk({ ...typed, preview: "" }), "preview")!.result).toBe("notChecked");
    expect(get(mk({ ...typed, fromName: "" }), "fromAddress")!.result).toBe("notChecked");
    expect(get(mk({ fromName: "" }), "fromAddress")!.result).toBe("warning");
    expect(get(mk({ ...typed, preview: "Hi" }), "preview")!.result).toBe("warning");
  });
  it("ordinary words of a job ad aren't spam", () => { expect(spamWords("Apply now to work from home as a nurse")).toEqual([]); });
});

describe("which checks show", () => {
  it("newsletter has no freeMailbox; cold has no darkMode or phoneLayout", () => {
    const n = run(mk()).map((c) => c.id);
    const c = run(mk(), "coldEmail").map((c) => c.id);
    expect(n).not.toContain("freeMailbox");
    expect(n).toEqual(expect.arrayContaining(["darkMode", "phoneLayout"]));
    expect(c).toContain("freeMailbox");
    expect(c).not.toContain("darkMode");
    expect(c).not.toContain("phoneLayout");
  });
  it("weights follow the table", () => {
    const w = (t: "newsletter" | "coldEmail") => Object.fromEntries(run(mk(), t).map((c) => [c.id, c.weight]));
    expect(w("newsletter")).toMatchObject({ spamWords: 2, subjectLine: 2, preview: 1, imageText: 2, plainText: 1, size: 1, darkMode: 0, phoneLayout: 0, linkCount: 1, shorteners: 2, linkText: 3, tracking: 0, unsubscribe: 3, fromAddress: 1, address: 2, listUnsubscribe: 3 });
    expect(w("coldEmail")).toMatchObject({ spamWords: 3, subjectLine: 2, preview: 1, imageText: 1, plainText: 2, size: 1, linkCount: 2, shorteners: 3, linkText: 3, tracking: 2, unsubscribe: 1, fromAddress: 2, freeMailbox: 2, address: 1, listUnsubscribe: 0 });
  });
  it("every check has the engine's shape and at most 5 examples", () => {
    for (const c of run(mk({ subject: "FREE!! act now urgent winner guaranteed" }))) {
      expect(["content", "links", "privacy", "rules", "sending"]).toContain(c.area);
      expect(c.examples.length).toBeLessThanOrEqual(5);
      expect(c.title && c.detail).toBeTruthy();
    }
  });
});

describe("spamWords check", () => {
  it("passes, warns and fails", () => {
    expect(get(mk(), "spamWords")!.result).toBe("pass");
    expect(get(withBody("<p>Act now, it is risk-free.</p>"), "spamWords")!.result).toBe("warning");
    expect(get(withBody("<p>Act now. Risk-free. Guaranteed winner.</p>"), "spamWords")!.result).toBe("fail");
    const s = get(mk({ subject: "Urgent news" }), "spamWords")!;
    expect(s.result).toBe("fail");
    expect(s.examples).toContain("urgent");
  });
});

describe("ordinary retail words", () => {
  it("don't fail", () => {
    expect(get(withBody("<p>Our discount code and a cheap, free trial. Money back, no cost.</p>"), "spamWords")!.result).toBe("pass");
    expect(get(mk({ subject: "Start your free trial" }), "spamWords")!.result).toBe("pass");
  });
});

describe("subjectLine", () => {
  it("passes a normal subject", () => expect(get(mk(), "subjectLine")!.result).toBe("pass"));
  it("warns on long, shouting or pushy", () => {
    expect(get(mk({ subject: "x".repeat(61) }), "subjectLine")!.result).toBe("warning");
    expect(get(mk({ subject: "x".repeat(60) }), "subjectLine")!.result).toBe("pass");
    expect(get(mk({ subject: "BIG NEWS FOR YOU" }), "subjectLine")!.result).toBe("warning");
    expect(get(mk({ subject: "Wow! Really?" }), "subjectLine")!.result).toBe("warning");
    expect(get(mk({ subject: "One thing?" }), "subjectLine")!.result).toBe("pass");
  });
  it("fails on empty", () => {
    expect(get(mk({ subject: "" }), "subjectLine")!.result).toBe("fail");
  });
  it("warns, in plain words, on Re:/Fwd: for a cold email that isn't a reply, and lets a real reply or a newsletter be", () => {
    for (const subject of ["Re: your site", "Fwd: intro"]) {
      const c = get(mk({ subject }), "subjectLine", "coldEmail")!;
      expect(c.result).toBe("warning");
      expect(c.detail).toBe("The subject starts with Re: or Fwd:, but this email isn't a reply. Readers who notice may feel tricked.");
    }
    expect(get(mk({ subject: "Re: your site", isReply: true }), "subjectLine", "coldEmail")!.result).toBe("pass");
    expect(get(mk({ subject: "Re: your site" }), "subjectLine")!.result).toBe("pass");
  });
  it("an .eml with In-Reply-To or References is a reply; one without isn't", async () => {
    const eml = (extra: string) => new TextEncoder().encode(`From: Ana <ana@shop.example.com>\r\nTo: sam@example.com\r\nSubject: Re: your site\r\n${extra}MIME-Version: 1.0\r\nContent-Type: text/plain\r\n\r\nHi Sam\r\n`);
    expect((await parseEml(eml("In-Reply-To: <a1@example.com>\r\n"))).isReply).toBe(true);
    expect((await parseEml(eml("References: <a1@example.com>\r\n"))).isReply).toBe(true);
    expect((await parseEml(eml(""))).isReply).toBe(false);
  });
});

describe("preview", () => {
  const pre = (t: string) => withBody(`<div style="display:none">${t}</div>${BODY}`);
  it("passes 30 to 140 characters", () => expect(get(pre("Three things that shipped this week for you"), "preview")!.result).toBe("pass"));
  it("warns when missing, short, or a view-in-browser line", () => {
    expect(get(withBody(BODY), "preview")!.result).toBe("warning");
    expect(get(pre("Too short"), "preview")!.result).toBe("warning");
    expect(get(pre("View in browser if this email looks odd to you"), "preview")!.result).toBe("warning");
    expect(get(pre("View this email in your browser, thanks a lot"), "preview")!.result).toBe("warning");
  });
  it("counts a preview the person typed", () => {
    expect(get(withBody(BODY, { preview: "A hand-written preview line that is long enough" }), "preview")!.result).toBe("pass");
  });
});

describe("imageText", () => {
  const img = '<img src="https://cdn.example.com/a.png" width="600" height="300" alt="">';
  it("passes with enough text or no images", () => {
    expect(get(withBody(BODY + img), "imageText")!.result).toBe("pass");
    expect(get(withBody("<p>Hi</p>"), "imageText")!.result).toBe("pass");
  });
  it("warns under 300 and fails under 50 with an image", () => {
    expect(get(withBody("<p>" + "word ".repeat(40) + "</p>" + img), "imageText")!.result).toBe("warning");
    expect(get(withBody("<p>Hi</p>" + img), "imageText")!.result).toBe("fail");
  });
  it("ignores tracking pixels", () => {
    expect(get(withBody('<p>Hi</p><img src="https://t.example.com/open/1.gif" width="1" height="1">'), "imageText")!.result).toBe("pass");
  });
});

describe("plainText", () => {
  it("passes with a text part or pasted text, warns on HTML-only eml", () => {
    expect(get(mk(), "plainText")!.result).toBe("pass");
    expect(get(mk({ text: "hi", html: null, source: "text", parts: { html: false, text: true } }), "plainText")!.result).toBe("pass");
    expect(get(mk({ parts: { html: true, text: false } }), "plainText")!.result).toBe("warning");
  });
  it("can't check pasted HTML or .html", () => {
    const c = get(mk({ source: "html", parts: { html: true, text: false } }), "plainText")!;
    expect(c.result).toBe("notChecked");
    expect(c.detail).toBe("Upload the .eml to check this.");
  });
  it("reads real fixtures", async () => {
    expect(get(await parseEml(fx("html-only.eml")), "plainText")!.result).toBe("warning");
    expect(get(await parseEml(fx("plain.eml")), "plainText")!.result).toBe("pass");
  });
});

describe("size", () => {
  it("passes to 102 KB and warns over", () => {
    expect(get(withBody("x".repeat(102 * 1024 - 40)), "size")!.result).toBe("pass");
    const c = get(withBody("x".repeat(103 * 1024)), "size")!;
    expect(c.result).toBe("warning");
    expect(c.detail).toMatch(/Gmail cuts emails over 102 KB/);
  });
});

describe("darkMode and phoneLayout", () => {
  it("darkMode", () => {
    expect(get(mk({ html: "<style>@media (prefers-color-scheme: dark){p{color:#fff}}</style><p>x</p>" }), "darkMode")!.result).toBe("pass");
    expect(get(mk({ html: '<meta name="color-scheme" content="light dark"><p>x</p>' }), "darkMode")!.result).toBe("pass");
    expect(get(withBody("<p>x</p>"), "darkMode")!.result).toBe("warning");
  });
  it("phoneLayout", () => {
    const wide = '<table width="700"><tr><td>x</td></tr></table>';
    expect(get(mk(), "phoneLayout")!.result).toBe("pass");
    expect(get(withBody(wide + "<style>@media (max-width:600px){td{display:block}}</style>"), "phoneLayout")!.result).toBe("pass");
    expect(get(withBody('<table style="width: 600px"></table>'), "phoneLayout")!.result).toBe("pass");
    expect(get(withBody('<div style="max-width:700px">x</div>'), "phoneLayout")!.result).toBe("pass");
    expect(get(withBody(wide), "phoneLayout")!.result).toBe("warning");
    expect(get(withBody('<div style="width:800px">x</div>'), "phoneLayout")!.result).toBe("warning");
  });
});

const links = (n: number) => Array.from({ length: n }, (_, i) => `<a href="https://example.com/p${i}">Read ${i}</a>`).join(" ");
describe("linkCount", () => {
  it("newsletter: up to 40 passes, 41 warns", () => {
    expect(get(withBody(links(40)), "linkCount")!.result).toBe("pass");
    expect(get(withBody(links(41)), "linkCount")!.result).toBe("warning");
  });
  it("cold: 2 pass, 3 and 4 warn, 5 fail", () => {
    expect(get(withBody(links(2)), "linkCount", "coldEmail")!.result).toBe("pass");
    expect(get(withBody(links(3)), "linkCount", "coldEmail")!.result).toBe("warning");
    expect(get(withBody(links(4)), "linkCount", "coldEmail")!.result).toBe("warning");
    expect(get(withBody(links(5)), "linkCount", "coldEmail")!.result).toBe("fail");
  });
  it("counts web addresses in a text email", () => {
    const e = mk({ html: null, text: "See https://a.example.com/x and https://b.example.com/y", source: "text" });
    expect(get(e, "linkCount", "coldEmail")!.result).toBe("pass");
    expect(get({ ...e, text: "https://a.com/1 https://a.com/2 https://a.com/3" }, "linkCount", "coldEmail")!.result).toBe("warning");
  });
});

describe("shorteners", () => {
  const s = '<a href="https://bit.ly/abc">go</a>';
  it("passes with none, warns for newsletter, fails for cold", () => {
    expect(get(withBody(links(2)), "shorteners")!.result).toBe("pass");
    const n = get(withBody(s), "shorteners")!;
    expect(n.result).toBe("warning");
    expect(n.examples).toEqual(["bit.ly"]);
    expect(get(withBody(s), "shorteners", "coldEmail")!.result).toBe("fail");
  });
  it("knows the whole list and www", () => {
    for (const h of ["tinyurl.com", "t.co", "ow.ly", "goo.gl", "rebrand.ly", "buff.ly", "is.gd", "cutt.ly", "shorturl.at", "lnkd.in", "www.bit.ly"])
      expect(get(withBody(`<a href="http://${h}/x">x</a>`), "shorteners")!.result).toBe("warning");
    expect(get(withBody('<a href="https://notbit.ly.example.com/x">x</a><a href="https://habit.ly/">y</a>'), "shorteners")!.result).toBe("pass");
  });
});

describe("linkText", () => {
  it("fails when the text is another address than the target", () => {
    const c = get(withBody('<a href="https://evil.test/login">https://bank.example.org</a>'), "linkText")!;
    expect(c.result).toBe("fail");
    expect(c.examples[0]).toMatch(/bank\.example\.org/);
  });
  it("passes matching hosts, www, subdomains and plain words", () => {
    expect(get(withBody('<a href="https://example.com/x">example.com</a><a href="https://www.example.com/">https://example.com/pricing</a><a href="https://links.example.com/c">www.example.com</a><a href="https://other.test">Our site</a>'), "linkText")!.result).toBe("pass");
  });
});

describe("tracking", () => {
  it("passes clean emails", () => expect(get(mk(), "tracking")!.result).toBe("pass"));
  it("warns on pixels and click redirects, with the cold email wording", () => {
    const px = withBody(BODY + '<img src="https://t.example.com/open/1.gif" width="1" height="1">');
    expect(get(px, "tracking")!.result).toBe("warning");
    const c = get(withBody('<a href="https://click.mailer.test/track/abc?u=1">Read</a>'), "tracking", "coldEmail")!;
    expect(c.result).toBe("warning");
    expect(c.detail).toMatch(/tracking pixels and redirects make cold email more likely to land in spam/i);
  });
});

describe("tracking on own host", () => {
  it("a /r/ or /click/ path on the brand's host isn't tracking", () => {
    expect(get(withBody('<a href="https://www.example.com/r/42">x</a><a href="https://shop.example.com/click/9">y</a>'), "tracking")!.result).toBe("pass");
  });
});

describe("unsubscribe", () => {
  it("passes on a link or a line", () => {
    expect(get(withBody('<a href="https://example.com/u">Unsubscribe</a>'), "unsubscribe")!.result).toBe("pass");
    expect(get(withBody("<p>You can opt out any time.</p>"), "unsubscribe")!.result).toBe("pass");
    expect(get(withBody('<a href="https://example.com/prefs">Manage preferences</a>'), "unsubscribe")!.result).toBe("pass");
    expect(get(withBody('<a href="https://example.com/unsubscribe?x=1">here</a>'), "unsubscribe")!.result).toBe("pass");
  });
  it("newsletter without one fails; cold warns", () => {
    expect(get(withBody(BODY), "unsubscribe")!.result).toBe("fail");
    expect(get(withBody(BODY), "unsubscribe", "coldEmail")!.result).toBe("warning");
  });
  it("a reply-no line counts for cold email", () => {
    expect(get(withBody("<p>Not for you? Just reply no and I'll stop.</p>"), "unsubscribe", "coldEmail")!.result).toBe("pass");
    expect(get(withBody("<p>Not for you? Just reply no and I'll stop.</p>"), "unsubscribe")!.result).toBe("fail");
  });
});

describe("fromAddress", () => {
  it("passes a named sender on the brand domain or a subdomain", () => {
    expect(get(mk({ fromAddress: "ada@example.com" }), "fromAddress")!.result).toBe("pass");
    expect(get(mk(), "fromAddress")!.result).toBe("pass");
  });
  it("warns on no name, no-reply or another domain", () => {
    expect(get(mk({ fromName: "" }), "fromAddress")!.result).toBe("warning");
    expect(get(mk({ fromAddress: "no-reply@example.com" }), "fromAddress")!.result).toBe("warning");
    expect(get(mk({ fromAddress: "ada@other.test" }), "fromAddress")!.result).toBe("warning");
    expect(get(mk({ fromAddress: "ada@notexample.com" }), "fromAddress")!.result).toBe("warning");
  });
  it("treats a brand subdomain and its parent as the same", () => {
    const r = (from: string, brand: string) => contentChecks(mk({ fromAddress: from }), { type: "newsletter", brand }).find((c) => c.id === "fromAddress")!.result;
    expect(r("a@example.com", "shop.example.com")).toBe("pass");
    expect(r("a@shop.example.co.uk", "example.co.uk")).toBe("pass");
    expect(r("a@other.co.uk", "example.co.uk")).toBe("warning");
    expect(r("a@evil.co.uk", "example.co.uk")).toBe("warning");
  });
  it("is notChecked without an address", () => {
    expect(get(mk({ fromAddress: "", fromName: "" }), "fromAddress")!.result).toBe("notChecked");
  });
});

describe("freeMailbox", () => {
  it("warns on a free mailbox, passes otherwise", () => {
    expect(get(mk({ fromAddress: "ada@gmail.com" }), "freeMailbox", "coldEmail")!.result).toBe("warning");
    expect(get(mk({ fromAddress: "ada@Proton.me" }), "freeMailbox", "coldEmail")!.result).toBe("warning");
    expect(get(mk(), "freeMailbox", "coldEmail")!.result).toBe("pass");
    expect(get(mk({ fromAddress: "" }), "freeMailbox", "coldEmail")!.result).toBe("notChecked");
  });
});

describe("address", () => {
  const has = (t: string) => get(withBody(`<p>${t}</p>`), "address")!.result;
  it("finds common postal address patterns", () => {
    for (const t of ["12 Main Street, Springfield", "PO Box 4821", "P.O. Box 77", "Austin, TX 78701", "London SW1A 1AA", "Toronto ON M5V 3L9", "Hauptstraße 5, 10115 Berlin", "Sydney NSW 2000"])
      expect(has(t)).toBe("pass");
  });
  it("doesn't count look-alikes", () => {
    for (const t of ["10000 Subscribers", "12345 Hello", "ACT 2020", "ZZ 12345", "We had 10115 Berlin readers"]) expect(has(t)).toBe("warning");
  });
  it("warns when none is found and says it can miss one", () => {
    const c = get(withBody("<p>Thanks for reading.</p>"), "address")!;
    expect(c.result).toBe("warning");
    expect(c.detail).toMatch(/can miss one/);
  });
});

describe("listUnsubscribe", () => {
  const h = "<https://example.com/u/1>, <mailto:u@example.com>";
  it("passes with an address and one-click", () => {
    expect(get(mk({ listUnsubscribe: h, listUnsubscribePost: "List-Unsubscribe=One-Click" }), "listUnsubscribe")!.result).toBe("pass");
  });
  it("warns without one-click, fails for a newsletter with no header", () => {
    expect(get(mk({ listUnsubscribe: h }), "listUnsubscribe")!.result).toBe("warning");
    expect(get(mk(), "listUnsubscribe")!.result).toBe("fail");
  });
  it("cold email without the header is fine; without an .eml it isn't checked", () => {
    expect(get(mk(), "listUnsubscribe", "coldEmail")!.result).toBe("pass");
    expect(get(mk({ source: "html" }), "listUnsubscribe")!.result).toBe("notChecked");
  });
});

describe("a press release", () => {
  const NOT_FOR_PRESS = ["spamWords", "unsubscribe", "address", "listUnsubscribe"], ids = (t: "coldEmail" | "pressRelease", e = mk()) => run(e, t).map((c) => c.id);
  it("gets a cold email's checks without spam words, unsubscribe and a postal address", () => {
    expect(ids("pressRelease")).toEqual(ids("coldEmail").filter((id) => !NOT_FOR_PRESS.includes(id)));
    expect(ids("pressRelease")).toEqual(expect.arrayContaining(["subjectLine", "linkCount", "shorteners", "linkText", "tracking"]));
    expect(ids("pressRelease", mk({ subject: "Free swimming for every child in Leeds" }))).not.toContain("spamWords");
  });
  it("warns where a cold email would fail", () => {
    const links = withBody(`${BODY}${'<a href="https://example.com/a">Photo</a>'.repeat(5)}<a href="https://bit.ly/x">Kit</a>`, { subject: "" });
    for (const id of ["subjectLine", "linkCount", "shorteners"]) expect([id, get(links, id, "coldEmail")!.result, get(links, id, "pressRelease")!.result]).toEqual([id, "fail", "warning"]);
    expect(get(links, "linkCount", "pressRelease")!.detail).not.toMatch(/cold email/);
    expect(run(mk(), "pressRelease").filter((c) => c.result !== "pass").map((c) => c.id)).toEqual(["preview"]);
  });
});

describe("big input", () => {
  it("stays quick on 2 MB of hostile text", () => {
    const t = Date.now();
    run(mk({ html: "<p>" + "1 a a a a a a a a ".repeat(100000) + "</p>" + "9".repeat(200000) }));
    expect(Date.now() - t).toBeLessThan(5000);
  });
});

describe("fixtures", () => {
  it("runs on a parsed newsletter without throwing", async () => {
    const e = await parseEml(fx("signed.eml"));
    expect(run(e).length).toBeGreaterThan(10);
  });
});

describe("a sequence and a product email", () => {
  const of = (e: Email, type: "sequence" | "productEmail", inbox?: "personal" | "work") => contentChecks(e, { type, brand: "example.com", ...(inbox ? { inbox } : {}) });
  it("a sequence email gets a newsletter's checks in a personal inbox and a cold email's at work", () => {
    const mail = mk({ subject: "Act now, winner" });
    expect(of(mail, "sequence")).toEqual(run(mail));
    expect(of(mail, "sequence", "personal")).toEqual(run(mail));
    expect(of(mail, "sequence", "work")).toEqual(run(mail, "coldEmail"));
  });
  it("a product email gets the subject line, links and tracking, and nothing meant for bulk mail", () => {
    const receipt = mk({ subject: "Your receipt and a free gift, act now" }), all = of(receipt, "productEmail");
    expect(all.map((c) => c.id)).toEqual(["subjectLine", "linkCount", "shorteners", "linkText", "tracking"]);
    expect(all.map((c) => c.result)).toEqual(["pass", "pass", "pass", "pass", "pass"]);
    expect(all).toEqual(run(receipt).filter((c) => all.some((x) => x.id === c.id)));
  });
});

describe("opacity that isn't zero", () => {
  it.each(["inherit", "var(--o)", "var(--o, 0)", "initial"])("%s stays visible", (v) => {
    expect(textOf(`<div style="opacity:${v}">Seen</div>`)).toBe("Seen");
  });
  it.each(["0", "0.0", ".0", "0%"])("%s hides", (v) => {
    expect(textOf(`<div style="opacity:${v}">Seen</div>`)).toBe("");
  });
});

describe("an address in a long email", () => {
  const filler = "A useful sentence about your week. ".repeat(300);
  it("is found in the middle", () => {
    expect(get(withBody(`<p>${filler}</p><p>12 Main Street, Springfield</p><p>${filler}</p>`), "address")!.result).toBe("pass");
  });
  it("stays quick on 2 MB of near-misses", () => {
    for (const bit of ["1 a a a a a ", "99999 ", "weg 1 a, ", "Sydney ", "P O ", "a".repeat(5000) + " 1 "]) {
      const t = Date.now();
      get(mk({ html: null, source: "text", text: bit.repeat(Math.ceil(2_100_000 / bit.length)) }), "address");
      expect(Date.now() - t, bit.slice(0, 20)).toBeLessThan(3000);
    }
  });
});
it("a list of English spam words clears no email in another language", () => {
  const of = (subject: string, body: string) => get(withBody(`<p>${body}</p>`, { subject }), "spamWords");
  expect(of("Neues aus der Werkstatt", "Wir haben die Jacken fertig und ihr könnt sie ab heute bei uns sehen.")).toMatchObject({ result: "notChecked", detail: "climbOS knows these words in English only." });
  expect(of("Neues aus der Werkstatt", "Wir haben die Jacken fertig und ihr könnt sie sehen. 100% free, act now!")?.result).toBe("warning"); expect(of("News", "We have the jackets for you.")?.result).toBe("pass");
});
