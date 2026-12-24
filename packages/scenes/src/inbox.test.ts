import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { INBOX, inboxPage, INBOX_OTHERS as ENGINE_OTHERS, type Subject } from "@climbos/engine";
import { emailOf, type Email } from "@climbos/email";
import { fillers, INBOX_OTHERS, scene, type Scene } from "./index.ts";
import { isUnsubscribe } from "./inbox.ts";
import POOL from "./fillers.json" with { type: "json" };
import { gif, jpeg as jpegOf, png as pngOf, webp } from "./pictures.fixture.ts";

const subject = (over: Partial<Subject> = {}): Subject => ({ type: "newsletter", title: "Our winter sale starts now", files: [], fields: {}, ...over });
const email = (over: Partial<Email> = {}): Email => ({
  subject: "Our winter sale starts now", preview: "Thirty percent off every coat this week", fromName: "Pinecone Outfitters", fromAddress: "hello@pinecone.example", replyTo: null,
  html: `<style>.hero{color:#123}</style><p class="hero">Hello there</p><p><a href="https://shop.example/coats">See the coats</a> or <a href="mailto:help@pinecone.example">write to us</a>.</p>`,
  text: null, source: "html", parts: { html: true, text: false }, dkim: [], listUnsubscribe: null, listUnsubscribePost: null, authResults: [], inline: [], size: 100, droppedInline: 0, htmlCut: false,
  ...over,
});
const page = (s: Scene, path: string) => {
  const f = s.files.get(path);
  if (!f) throw new Error(`no page at ${path}`);
  expect(f.mime).toBe("text/html");
  return new TextDecoder().decode(f.bytes);
};
const rows = (html: string) => [...html.matchAll(/<a class="row[^"]*" href="([^"]+)"/g)].map((m) => m[1]!);
const BRANDS = /gmail|google|outlook|microsoft|apple|amazon|netflix|paypal|facebook|linkedin/i;
// Real companies that already sell under these names; a filler must never borrow one.
const TAKEN = /signdesk|talent ?bridge|quill ?forms|lumen energy|reportly|leadwise/i;

describe("the inbox scene", () => {
  it("lists the tested email among 8 others, once", () => {
    for (const device of ["desktop", "phone"] as const) {
      const s = scene(subject(), [], device, email());
      expect(rows(s.html)).toHaveLength(9);
      expect(rows(s.html).filter((r) => r === INBOX.email)).toHaveLength(1);
      expect(s.html.split("Our winter sale starts now").length - 1).toBe(1);
      expect(s.html.split("Thirty percent off every coat this week").length - 1).toBe(1);
      expect(s.read).toBe("/email");
      expect(s.email?.subject).toBe("Our winter sale starts now");
    }
  });
  it("the filler count is the engine's, one number for both", () => {
    expect(INBOX_OTHERS).toBe(8);
    expect(INBOX_OTHERS).toBe(ENGINE_OTHERS);
  });
  it("draws the same seed byte for byte, and another seed differently", () => {
    const a = scene(subject(), [], "desktop", email()), b = scene(subject(), [], "desktop", email());
    expect(a.html).toBe(b.html);
    expect([...a.files.keys()]).toEqual([...b.files.keys()]);
    for (const [k, f] of a.files) expect(Buffer.from(f.bytes).equals(Buffer.from(b.files.get(k)!.bytes))).toBe(true);
    const other = scene(subject({ fields: { seed: "another" } }), [], "desktop", email());
    const at = (s: Scene) => rows(s.html).indexOf(INBOX.email);
    expect(at(other) !== at(a) || other.html !== a.html).toBe(true);
  });
  it("puts the tested email at row 2 to 6, unread", () => {
    const seen = new Set<number>();
    for (let i = 0; i < 60; i++) {
      const s = scene(subject({ fields: { seed: `s${i}` } }), [], "desktop", email());
      const at = rows(s.html).indexOf(INBOX.email);
      seen.add(at);
      expect(s.html).toMatch(/<a class="row unread" href="\/email">/);
    }
    expect([...seen].sort()).toEqual([1, 2, 3, 4, 5]);
  });
  it("shows the unread count beside Inbox on desktop", () => {
    const s = scene(subject(), [], "desktop", email());
    expect(s.html).toMatch(/Inbox<span class="count">6<\/span>/);
    for (const name of ["Starred", "Sent", "Drafts", "Spam", "Trash"]) expect(s.html).toContain(`>${name}<`);
    expect(s.html).toContain(">Mail<");
    expect(s.html).toMatch(/<input[^>]+placeholder="Search mail"/);
  });
  it("each filler opens on its own page with a Back link", () => {
    const s = scene(subject(), [], "desktop", email());
    const others = rows(s.html).filter((r) => r.startsWith(INBOX.other));
    expect(others).toEqual(Array.from({ length: 8 }, (_, i) => `/other/${i + 1}`));
    for (const o of others) expect(page(s, o)).toMatch(/<a class="back" href="\/">Back<\/a>/);
  });
});

describe("after someone has been there", () => {
  const first = (device: "desktop" | "phone" = "desktop") => scene(subject(), [], device, email()), after = (...paths: string[]) => first().after!(new Set(paths));
  it("what was opened is read, and the count says so", () => {
    expect(first().html).toMatch(/<a class="row unread" href="\/email">/);
    expect(after("/", INBOX.email).html).toMatch(/<a class="row" href="\/email">/);
    expect(after("/", INBOX.email).html).toMatch(/Inbox<span class="count">5<\/span>/);
    expect(page(after("/", INBOX.email), INBOX.email)).toMatch(/Inbox<span class="count">5<\/span>/);
    const other = /<a class="row unread" href="(\/other\/\d)">/.exec(first().html)![1]!;
    expect(after("/", other).html).toContain(`<a class="row" href="${other}">`);
    expect(after("/").html).toBe(first().html);
  });
  it("what was deleted or reported is gone from the list and in its folder", () => {
    for (const [path, folder] of [[INBOX.deleted, "trash"], [INBOX.spam, "spam"]] as const) {
      const s = after("/", INBOX.email, path);
      expect(rows(s.html)).toHaveLength(8); expect(rows(s.html)).not.toContain(INBOX.email);
      expect(rows(page(s, `/folder/${folder}`))).toEqual([INBOX.email]);
      expect(page(s, `/folder/${folder === "trash" ? "spam" : "trash"}`)).toContain("Nothing in");
    }
    expect(rows(first("phone").after!(new Set([INBOX.email, INBOX.deleted])).html)).toHaveLength(8);
  });
});

describe("the day of the test", () => {
  const on = (day: string, type: "newsletter" | "coldEmail" | "pressRelease" = "newsletter", seed = "s1") => scene(subject({ type, fields: { seed } }), [], "desktop", email(), undefined, { day });
  const all = (s: Scene) => [s.html, ...[...s.files.values()].filter((f) => f.mime === "text/html").map((f) => new TextDecoder().decode(f.bytes))].join("\n");
  it("dates the inbox, and is the same each time it is drawn", () => {
    expect(on("2027-07-14").html).toBe(on("2027-07-14").html);
    expect(on("2027-07-14").html).toMatch(/>Mon<[\s\S]*>Sun<[\s\S]*>Sat</); expect(on("2027-07-14").html).not.toMatch(/>Fri<|>Thu</);
  });
  it("leaves no date open, and nothing of the winter holidays in July", () => {
    for (const type of ["newsletter", "coldEmail", "pressRelease"] as const) for (let k = 0; k < 40; k++) {
      const said = all(on("2027-07-14", type, `s${k}`)).replace(/<style>[\s\S]*?<\/style>/g, "");
      expect(said).not.toMatch(/\{[a-z+]/); expect(said).not.toMatch(/December|holiday|New Year\b|carol/i);
    }
    expect(Array.from({ length: 40 }, (_, k) => all(on("2027-12-15", "newsletter", `s${k}`))).join()).toMatch(/holiday/i);
  });
  it("names a day that the calendar has", () => {
    const f = Array.from({ length: 60 }, (_, k) => fillers(`d${k}`, "personal", 8, "", [], "2027-07-14")).flat().find((x) => x.subject.includes("birthday drinks"))!;
    expect(f.subject).toBe("Invitation: Jo's birthday drinks, Fri Jul 23, 8 PM"); expect(f.body).toContain("Friday July 23");
  });
  it("has nothing sent to a workplace at the weekend", () => {
    // A Monday: what would have come yesterday came on Friday.
    expect(fillers("a", "work", 8, "", [], "2027-03-08").map((x) => x.time)).not.toContain("Yesterday");
  });
});

describe("fillers", () => {
  it("are 8 from 8 different senders, never the tested subject", () => {
    for (const inbox of ["personal", "work"] as const) {
      for (let i = 0; i < 40; i++) {
        const tested = POOL[inbox][i % POOL[inbox].length]!.subject;
        const f = fillers(`seed ${i}`, inbox, 8, tested);
        expect(f).toHaveLength(8);
        expect(new Set(f.map((x) => x.address)).size).toBe(8);
        expect(new Set(f.map((x) => x.from)).size).toBe(8);
        expect(f.map((x) => x.subject)).not.toContain(tested);
        expect(f.filter((x) => x.unread)).toHaveLength(5);
      }
    }
  });
  it("are picked the same way for the same seed", () => {
    expect(fillers("a", "work")).toEqual(fillers("a", "work"));
    expect(fillers("a", "work")).not.toEqual(fillers("b", "work"));
  });
  it("fill a journalist's inbox too", () => {
    const f = fillers("a", "press");
    expect(f).toHaveLength(8);
    expect(f.every((x) => x.time && x.subject)).toBe(true);
  });
  it("come from a pool of about 40 each, made up, with no real brand, gender or income", () => {
    for (const inbox of ["personal", "work"] as const) {
      expect(POOL[inbox].length).toBeGreaterThanOrEqual(38);
      expect(new Set(POOL[inbox].map((f) => f.address)).size).toBe(POOL[inbox].length);
      for (const f of POOL[inbox]) {
        const all = Object.values(f).join(" ");
        expect(all).not.toMatch(BRANDS);
        expect(all).not.toMatch(TAKEN);
        expect(all).not.toMatch(/\b(he|she|his|her|hers|him|himself|herself|man|woman|men|women|male|female|gender|income|salary|wage|wages|payroll)\b/i);
        const paragraphs = f.body.split(/\n\n/);
        expect(paragraphs.length).toBeGreaterThanOrEqual(2);
        expect(paragraphs.length).toBeLessThanOrEqual(4);
        expect(f.preview.length).toBeGreaterThan(10);
      }
    }
  });
});

describe("the tested email's page", () => {
  it("has the bar, the sender and the cleaned body inside .mail, and no script", () => {
    const s = scene(subject(), [], "desktop", email());
    const html = page(s, INBOX.email);
    expect(html).toMatch(/<a class="back" href="\/">‹ Inbox<\/a>/);
    expect(html).toContain(`<a href="${INBOX.reply}">Reply</a>`);
    expect(html).toContain(`<a href="${INBOX.spam}">Report spam</a>`);
    expect(html).toContain(`<a href="${INBOX.deleted}">Delete</a>`);
    expect(html).toContain("Pinecone Outfitters");
    expect(html).toContain("hello@pinecone.example");
    expect(html).toContain("to me");
    expect(html).toMatch(/<div class="box"><div class="mail"><p class="m-hero">Hello there<\/p>/);
    expect(html).toContain(".mail .m-hero{color:#123}");
    expect(html).toContain(`href="/email/link/1"`);
    for (const p of s.files.values()) if (p.mime === "text/html") expect(new TextDecoder().decode(p.bytes)).not.toMatch(/<script/i);
    expect(s.html).not.toMatch(/<script/i);
  });
  it("keeps the message in a box the email's CSS can't select, clipped and contained", () => {
    const html = page(scene(subject(), [], "desktop", email()), INBOX.email);
    const box = /\.box\{([^}]*)\}/.exec(html)?.[1] ?? "";
    expect(box).toContain("position:relative");
    expect(box).toContain("contain:strict");
    expect(box).toMatch(/overflow:(auto|clip)/);
  });
  it("each link has a page that names where it would go", () => {
    const s = scene(subject(), [], "desktop", email());
    expect(page(s, "/email/link/1")).toContain("This link opens shop.example in your browser.");
    expect(page(s, "/email/link/1")).toMatch(/<a class="back" href="\/email">Back<\/a>/);
    expect(page(s, "/email/link/2")).toContain("help@pinecone.example");
    expect(s.files.has("/email/link/3")).toBe(false);
  });
  it("serves a cid: picture at /f/cid/1", () => {
    const png = pngOf(64, 32);
    const s = scene(subject(), [], "desktop", email({ html: `<img src="cid:logo@x" alt="Logo"><img src="cid:gone@x" alt="Gone">`, inline: [{ cid: "logo@x", mime: "image/png", bytes: png }] }));
    expect(page(s, INBOX.email)).toContain(`<img src="/f/cid/1" alt="Logo" />`);
    expect(page(s, INBOX.email)).toContain("Image not shown: Gone");
    expect(s.files.get("/f/cid/1")?.bytes).toEqual(png);
    expect(s.files.get("/f/cid/1")?.mime).toBe("image/png");
  });
  it("serves a fetched remote picture at /f/r/1 and boxes one that wasn't fetched", () => {
    const jpg = jpegOf(600, 300);
    const s = scene(
      subject({ files: [{ name: "remote-1.jpg", mime: "image/jpeg", size: 3, asset: "a", source: "https://cdn.example/hero.jpg" }] }),
      [{ name: "remote-1.jpg", mime: "image/jpeg", bytes: jpg }],
      "desktop",
      email({ html: `<img src="https://cdn.example/hero.jpg" alt="Hero"><img src="https://cdn.example/other.jpg" alt="Other">` }),
    );
    expect(page(s, INBOX.email)).toContain(`<img src="/f/r/1" alt="Hero" />`);
    expect(page(s, INBOX.email)).toMatch(/<span class="blocked"[^>]*>Image not shown: Other<\/span>/);
    expect(s.files.get("/f/r/1")?.bytes).toEqual(jpg);
  });
  it("never shows a picture that isn't PNG, JPEG, GIF or WebP", () => {
    const s = scene(subject(), [], "desktop", email({ html: `<img src="cid:a" alt="Vector">`, inline: [{ cid: "a", mime: "image/svg+xml", bytes: new Uint8Array([60]) }] }));
    expect(page(s, INBOX.email)).toContain("Image not shown: Vector");
    expect([...s.files.keys()].some((k) => k.startsWith("/f/"))).toBe(false);
  });
  it("a web version's relative pictures are matched to the ones fetched from its link", () => {
    const jpg = jpegOf(600, 300);
    const s = scene(
      subject({ link: "https://news.example/issues/5.html", files: [{ name: "remote-1.jpg", mime: "image/jpeg", size: 3, asset: "a", source: "https://news.example/issues/img/hero.jpg" }] }),
      [{ name: "remote-1.jpg", mime: "image/jpeg", bytes: jpg }],
      "desktop",
      email({ html: `<img src="img/hero.jpg" alt="Hero"><img src="/img/other.jpg" alt="Other">` }),
    );
    expect(page(s, INBOX.email)).toContain(`<img src="/f/r/1" alt="Hero" />`);
    expect(page(s, INBOX.email)).toContain("Image not shown: Other");
  });
  it("serves one picture once, however its address is spelled", () => {
    const jpg = jpegOf(600, 300);
    const s = scene(
      subject({ link: "https://news.example/issues/5.html", files: [{ name: "remote-1.jpg", mime: "image/jpeg", size: 3, asset: "a", source: "https://news.example/issues/img/hero.jpg" }] }),
      [{ name: "remote-1.jpg", mime: "image/jpeg", bytes: jpg }],
      "desktop",
      email({ html: `<img src="img/hero.jpg" alt="One"><img src="https://news.example/issues/img/hero.jpg" alt="Two"><img src="/issues/img/hero.jpg" alt="Three">` }),
    );
    for (const alt of ["One", "Two", "Three"]) expect(page(s, INBOX.email)).toContain(`<img src="/f/r/1" alt="${alt}" />`);
    expect([...s.files.keys()].filter((k) => k.startsWith("/f/"))).toEqual(["/f/r/1"]);
  });
  it("serves a picture as what its bytes are, and never one that is no picture or far too big", () => {
    const svg = new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`);
    const html = new TextEncoder().encode("<!doctype html><script>alert(1)</script>");
    const inline = [
      { cid: "svg", mime: "image/png", bytes: svg }, { cid: "page", mime: "image/gif", bytes: html }, { cid: "huge", mime: "image/png", bytes: pngOf(9000, 100) }, { cid: "phone", mime: "image/png", bytes: pngOf(8064, 6048) },
      { cid: "lie", mime: "image/jpeg", bytes: pngOf(10, 10) }, { cid: "ok", mime: "image/webp", bytes: webp(40, 40) },
    ];
    const fetched = { name: "remote-1.gif", mime: "image/gif", bytes: html };
    const s = scene(
      subject({ files: [{ name: "remote-1.gif", mime: "image/gif", size: 3, asset: "a", source: "https://cdn.example/a.gif" }, { name: "remote-2.gif", mime: "image/gif", size: 3, asset: "b", source: "https://cdn.example/b.gif" }] }),
      [fetched, { name: "remote-2.gif", mime: "image/gif", bytes: gif(7000, 7000) }],
      "desktop",
      email({ html: `${inline.map((i) => `<img src="cid:${i.cid}" alt="${i.cid}">`).join("")}<img src="https://cdn.example/a.gif" alt="fetched"><img src="https://cdn.example/b.gif" alt="big">`, inline }),
    );
    for (const alt of ["svg", "page", "huge", "phone", "fetched", "big"]) expect(page(s, INBOX.email)).toContain(`Image not shown: ${alt}`);
    expect([...s.files.keys()].filter((k) => k.startsWith("/f/"))).toEqual(["/f/cid/1", "/f/cid/2"]);
    expect(["/f/cid/1", "/f/cid/2"].map((p) => s.files.get(p)?.mime)).toEqual(["image/png", "image/webp"]);
  });
  it("Review focus 4: cid.eml read through emailOf shows its inline picture", async () => {
    const bytes = new Uint8Array(await readFile(new URL("../../email/test/fixtures/cid.eml", import.meta.url)));
    const e = await emailOf(subject({ title: "" }), [{ name: "cid.eml", mime: "message/rfc822", bytes }]);
    const s = scene(subject({ title: "" }), [], "phone", e);
    expect(page(s, INBOX.email)).toContain(`<img src="/f/cid/1" alt="Logo"`);
    expect(s.files.get("/f/cid/1")?.mime).toBe("image/png");
    expect(s.html).toContain("Inline picture");
  });
  it("a plain-text email reads as paragraphs", () => {
    const s = scene(subject(), [], "desktop", email({ html: null, text: "Hi there\n\nSee https://shop.example/x today", source: "text" }));
    expect(page(s, INBOX.email)).toContain("Hi there");
    expect(page(s, INBOX.email)).toContain(`href="/email/link/1"`);
  });
});

describe("reply, spam and delete", () => {
  it("reply is a form posting to /email/sent with a Send button and a Discard link", () => {
    const html = page(scene(subject(), [], "desktop", email()), INBOX.reply);
    expect(html).toMatch(/<form[^>]+method="post"[^>]+action="\/email\/sent"/);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Send<\/button>/);
    expect(html).toMatch(/<a href="\/email">Discard<\/a>/);
    expect(html).toContain("Re: Our winter sale starts now");
    expect(html).toContain("hello@pinecone.example");
    expect(html).toMatch(/<textarea/);
  });
  it("sent, spam and deleted say what happened and lead back to the inbox", () => {
    const s = scene(subject(), [], "phone", email());
    // Readers are never told of a study in the middle of their own inbox.
    expect(page(s, INBOX.sent)).toContain("Your reply is on its way.");
    for (const f of s.files.values()) if (f.mime === "text/html") expect(new TextDecoder().decode(f.bytes)).not.toMatch(/\bstudy\b/i);
    expect(page(s, INBOX.spam)).toContain("Moved to spam.");
    expect(page(s, INBOX.deleted)).toContain("Deleted.");
    for (const p of [INBOX.sent, INBOX.spam, INBOX.deleted]) expect(page(s, p)).toContain(`href="/"`);
  });
});

describe("look", () => {
  it("wraps the bar on a phone's screen that zoom makes narrower than 320 px", () => {
    const css = (d: "phone" | "desktop") => /<style>(.*?)<\/style>/s.exec(scene(subject(), [], d, email()).html)![1]!, rule = /@media\(max-width:320px\)\{\.bar\{[^}]*flex-wrap:wrap[^}]*\}/;
    expect(css("phone")).toMatch(rule); expect(css("phone").search(rule)).toBeGreaterThan(css("phone").indexOf(".bar{padding:0 6px}"));
    expect(css("desktop")).not.toMatch(rule);
  });
  it("phone rows: a round initial, sender and time, subject on one line, preview on two", () => {
    const s = scene(subject(), [], "phone", email());
    expect(s.html).toMatch(/<span class="face" aria-hidden="true">P<\/span>/);
    expect(s.html).toMatch(/-webkit-line-clamp:2/);
  });
  it("Review focus 5: a 200-character subject with emoji and Hebrew stays on one line on a phone", () => {
    const long = `🎉 ${"שלום עולם ".repeat(8)}${"Big news for everyone ".repeat(6)}`.slice(0, 200);
    const s = scene(subject({ title: long }), [], "phone", email({ subject: long }));
    const rule = (sel: string) => new RegExp(`(?:^|[}\\s])${sel.replace(".", "\\.")}\\{([^}]*)\\}`).exec(s.html)?.[1] ?? "";
    for (const sel of [".sub", ".who"]) {
      for (const d of ["white-space:nowrap", "overflow:hidden", "text-overflow:ellipsis", "min-width:0"]) expect(rule(sel)).toContain(d);
    }
    expect(rule(".txt")).toContain("min-width:0");
    expect(s.html).toContain(`<span class="sub" dir="auto">${long.replace(/&/g, "&amp;")}</span>`);
    const widths = [...s.html.matchAll(/(?<![-\w])(?:min-)?width:\s*(\d+)px/g)].map((m) => Number(m[1]));
    expect(widths.every((w) => w <= 390)).toBe(true);
  });
  it("dark mode darkens the app, never the message box", () => {
    const html = page(scene(subject(), [], "desktop", email()), INBOX.email);
    const dark = /@media \(prefers-color-scheme: ?dark\)\{(.*?\})\}/s.exec(html)?.[1] ?? "";
    expect(dark).toContain("body{");
    expect(dark).not.toMatch(/\.box|\.mail/);
    expect(/\.box\{([^}]*)\}/.exec(html)?.[1]).toContain("background:#fff");
  });
  it("radius at most 12px, system fonts, no logo or brand", () => {
    for (const device of ["desktop", "phone"] as const) {
      const s = scene(subject(), [], device, email());
      for (const [path, f] of [["/", { bytes: new TextEncoder().encode(s.html), mime: "text/html" }] as const, ...s.files]) {
        if (f.mime !== "text/html") continue;
        const html = new TextDecoder().decode(f.bytes);
        const own = html.replace(/<div class="box">[\s\S]*$/, "");
        const radii = [...own.matchAll(/border-radius:\s*(\d+)px/g)].map((m) => Number(m[1]));
        expect(radii.every((r) => r <= 12), path).toBe(true);
        expect(own, path).toContain("-apple-system");
        expect(own.replace(/-apple-system/g, ""), path).not.toMatch(BRANDS);
        expect(own, path).not.toMatch(/<img|<svg|@font-face|url\(/i);
      }
    }
  });
  it("a page test still draws the page scene", () => {
    const s = scene({ type: "page", title: "A page", files: [], fields: {} }, [], "desktop");
    expect(s.html).toContain("<h1>A page</h1>");
    expect(s.read).toBeUndefined();
  });
});

describe("the scene's own styles stay out of the email", () => {
  it("links and box sizing inside the message are left as the email has them", () => {
    const html = page(scene(subject(), [], "desktop", email()), INBOX.email);
    const own = /<style>([^<]*)<\/style>/.exec(html)?.[1] ?? "";
    expect(own).not.toMatch(/(?:^|[}\s,])a\{/);
    expect(own).toContain(".mail,.mail *{box-sizing:content-box}");
  });
});

describe("fix round 1", () => {
  it("the scene's padding sits on its own box, and the email fills the pane", () => {
    const html = page(scene(subject(), [], "desktop", email()), INBOX.email);
    const rule = (sel: string) => new RegExp(`(?:^|[}\\s])${sel.replace(/\./g, "\\.")}\\{([^}]*)\\}`).exec(html)?.[1] ?? "";
    expect(rule(".box")).toMatch(/padding:\d+px/);
    expect(rule(".mail")).toContain("min-height:100%");
    expect(rule(".mail")).toContain("box-sizing:border-box");
    expect(rule(".mail")).not.toContain("padding");
  });
  it("every folder opens, and says when it is empty", () => {
    const s = scene(subject(), [], "desktop", email());
    for (const name of ["Starred", "Sent", "Drafts", "Spam", "Trash"]) {
      const path = `/folder/${name.toLowerCase()}`, html = page(s, path);
      expect(s.html).toContain(`<a href="${path}">${name}</a>`);
      expect(html).toContain(`<a class="on" href="${path}">${name}</a>`); expect(html).toContain(`Nothing in ${name}.`);
      expect(inboxPage(path)).toBe("Another folder");
    }
    expect(s.html).not.toContain("aria-disabled");
    expect([...scene(subject(), [], "phone", email()).files.keys()].some((k) => k.startsWith("/folder/"))).toBe(false);
  });
  it("unsubscribe links go to their own page, never to a link page", () => {
    const s = scene(subject(), [], "desktop", email({
      html: `<a href="https://shop.example/coats">Coats</a> <a href="https://pinecone.example/prefs?u=1&amp;unsubscribe=1">here</a> <a href="https://pinecone.example/x">Opt out</a> <a href="https://list.example/u/abc">click</a> <a href="https://pinecone.example/y">Unsubscribe</a>`,
      listUnsubscribe: "<https://list.example/u/abc>, <mailto:u@list.example>",
    }));
    const body = page(s, INBOX.email);
    expect([...body.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!).filter((h) => h.startsWith("/email/"))).toEqual(["/email/reply", "/email/spam", "/email/deleted", "/email/link/1", "/email/unsubscribe/2", "/email/unsubscribe/3", "/email/unsubscribe/4", "/email/unsubscribe/5"]);
    expect(s.files.has("/email/link/2")).toBe(false);
    expect(page(s, "/email/unsubscribe/2")).toContain("You’ve been unsubscribed from Pinecone Outfitters.");
    expect(page(s, "/email/unsubscribe/2")).toContain(`href="/"`);
  });
  it("an address counts only when a whole part of it says unsubscribe or opt out", () => {
    for (const href of ["https://a.example/unsubscribe", "https://a.example/list/unsubscribe.php?id=3", "https://a.example/p?unsubscribe=1", "https://a.example/p?action=unsubscribe",
      "https://a.example/opt-out/abc", "https://a.example/optout", "https://a.example/email/opt_out", "mailto:u@list.example?subject=unsubscribe"]) expect(isUnsubscribe(href, "here", null)).toBe(true);
    for (const href of ["https://shop.example/adopt-outdoor", "https://shop.example/unsubscribed-stories", "https://shop.example/p?q=unsubscribers", "https://shop.example/optouts-explained-blog", "https://shop.example/c?ref=adopt-out"])
      expect(isUnsubscribe(href, "Read more", null)).toBe(false);
  });
  it("words count only when they are about leaving the emails", () => {
    for (const text of ["Unsubscribe", "unsubscribe here", "Opt out", "Opt-out of these emails", "Click here to unsubscribe from this list", "Stop getting these emails? Opt out"]) expect(isUnsubscribe("https://a.example/x", text, null)).toBe(true);
    for (const text of ["Opt out of cookies", "Opt-out of tracking", "Adopt outdoor gear", "Our privacy policy explains how to opt out of data sharing"]) expect(isUnsubscribe("https://a.example/x", text, null)).toBe(false);
  });
  it("words for leaving in the languages people speak count, and an ordinary link with the same words doesn't", () => {
    const leaves = (text: string) => isUnsubscribe("https://track.example/c/8f2", text, "<https://climbos.invalid/unsubscribe>");
    for (const text of [
      "Stop receiving these emails", "Stop receiving emails from us", "Click here to stop receiving our newsletter.", "STOP RECEIVING THIS EMAIL",
      "Abmelden", "Hier abmelden", "Vom Newsletter abmelden", "Newsletter abbestellen", "Hier klicken, um sich abzumelden", "Se désinscrire", "Se de\u0301sinscrire", "Cliquez ici pour vous désabonner", "Désinscription", "SE DÉSABONNER",
      "Darse de baja", "Date de baja aquí", "Descadastre-se", "Disiscriviti", "Afmelden", "Uitschrijven voor deze nieuwsbrief",
      "Avregistrera dig", "Avprenumerera", "Afmeld nyhedsbrev", "Meld deg av", "Peruuta uutiskirjeen tilaus", "Wypisz się", "Odhlásit se", "Dezabonare", "Отписаться от рассылки", "Відписатися", "Κατάργηση εγγραφής", "Abonelikten çık", "ABONELİKTEN ÇIKIN",
      "להסרה מרשימת התפוצה", "ان سبسکرائب کریں", "अनसब्सक्राइब करें", "আনসাবস্ক্রাইব করুন", "குழுவிலகு", "અનસબ્સ્ક્રાઇબ કરો", "Jiondoe", "Dezabòne", "Mag-unsubscribe",
      "수신거부", "配信停止はこちら", "メルマガの配信停止", "ยกเลิกการรับข่าวสาร",
    ]) expect([text, leaves(text)]).toEqual([text, true]);
    for (const text of [
      "Stop receiving scam calls", "Stop receiving spam emails: our guide", "Nonstop receiving", "Auto abmelden leicht gemacht", "Abmeldenummer", "Jetzt anmelden", "Inscrivez-vous", "S’inscrire à la newsletter",
      "Cómo darse de baja del gimnasio", "Cancelar pedido", "Baja de precios", "Suscripción anual", "Peruuta tilaus", "Afmeldingen voor de marathon", "Annulla ordine", "Hier klicken", "Newsletter", "Here", "Отписанные истории", "Подписаться на рассылку",
      "الاشتراك", "Đăng ký", "구독하기", "購読する", "ライブ配信停止のお知らせ", "订阅", "取消订单", "สมัครสมาชิก", "", "→",
    ]) expect([text, leaves(text)]).toEqual([text, false]);
  });
  it("words that also cancel a paid plan count only beside a word for newsletter, email or list", () => {
    const leaves = (text: string) => isUnsubscribe("https://track.example/c/8f2", text, "<https://climbos.invalid/unsubscribe>");
    for (const [plan, list] of [
      ["Cancelar suscripción", "Cancelar suscripción al boletín"], ["Anular mi suscripción aquí", "Anular mi suscripción a esta lista"], ["Cancelar assinatura", "Cancelar assinatura da newsletter"], ["Cancelar inscrição", "Cancelar inscrição na lista de emails"],
      ["Annulla l’iscrizione", "Annulla l’iscrizione alla newsletter"], ["Avsluta prenumerationen", "Avsluta prenumerationen på nyhetsbrevet"], ["Anuluj subskrypcję", "Anuluj subskrypcję newslettera"], ["Zrezygnuj z subskrypcji", "Zrezygnuj z subskrypcji newslettera"], ["Zrušit odběr", "Zrušit odběr newsletteru"],
      ["Отменить подписку", "Отменить подписку на рассылку"], ["Скасувати підписку", "Скасувати підписку на розсилку"], ["Aboneliği İptal Et", "E-posta Aboneliği İptal Et"], ["إلغاء الاشتراك", "إلغاء الاشتراك في النشرة البريدية"],
      ["ביטול מינוי", "ביטול מינוי לניוזלטר"], ["ביטול הרשמה", "ביטול הרשמה לרשימת התפוצה"], ["सदस्यता समाप्त करें", "ईमेल सदस्यता समाप्त करें"], ["Berhenti berlangganan", "Berhenti berlangganan email ini"], ["Batalkan berlangganan", "Batalkan berlangganan newsletter"],
      ["Hủy đăng ký", "Hủy đăng ký nhận email"], ["구독 취소", "뉴스레터 구독 취소"], ["구독해지하기", "이메일 구독해지하기"], ["購読解除", "メルマガの購読解除"], ["登録解除はこちら", "ニュースレターの登録解除はこちら"], ["退订", "退订此邮件"], ["點此取消訂閱", "點此取消訂閱電子報"], ["取消订阅", "邮件取消订阅"],
    ] as const) expect([plan, leaves(plan), list, leaves(list)]).toEqual([plan, false, list, true]);
    // A word that is neither still makes it an ordinary link.
    for (const text of ["Cancelar suscripción anual por correo", "İptal Et", "Newsletter"]) expect([text, leaves(text)]).toEqual([text, false]);
  });
});

describe("an international address in a link", () => {
  const said = (href: string) => page(scene(subject(), [], "desktop", email({ html: `<a href="${href}">Go</a>` })), "/email/link/1");
  it("is named as it reads", () => {
    for (const host of ["münchen.de", "www.bücher.ch", "café.fr", "españa.es", "пример.рф", "почта.example", "ελλάδα.gr", "例え.jp", "テスト.example", "中国.cn", "한국.kr", "مثال.example", "דוגמה.example", "भारत.example"]) {
      expect(said(`https://${host}/a`)).toContain(`This link opens ${host} in your browser.`);
    }
    expect(said("mailto:a@münchen.de")).toContain("a new email to a@münchen.de.");
  });
  it("keeps its punycode name when it could pass for another", () => {
    // Mixed scripts, a Cyrillic or Greek word that reads as Latin, accents where the country has none, dotless i, and unknown scripts.
    for (const host of ["gооgle.com", "gοogle.com", "аррӏе.com", "аррӏе.рф", "οο.gr", "gmaíl.com", "gmaıl.com", "münchen.com", "ｇｏｏｇｌｅ日本.jp", "shop日本.jp", "օօ.am"]) {
      const ascii = new URL(`https://${host}/`).hostname;
      expect([host, ascii.includes("xn--")]).toEqual([host, true]);
      expect(said(`https://${host}/a`)).toContain(`This link opens ${ascii} in your browser.`);
      expect(said(`https://${ascii}/a`)).toContain(`This link opens ${ascii} in your browser.`);
    }
    expect(said("mailto:a@gооgle.com")).toContain(`a new email to a@${new URL("https://gооgle.com").hostname}.`);
  });
});

describe("a List-Unsubscribe header with no link in the email", () => {
  const header = "<mailto:leave@pinecone.example?subject=unsubscribe>, <https://pinecone.example/u/8f2>";
  it("puts Unsubscribe beside the sender, to a page of its own that goes no further", () => {
    for (const device of ["desktop", "phone"] as const) {
      const s = scene(subject(), [], device, email({ listUnsubscribe: header }));
      const body = page(s, "/email");
      expect(body).toMatch(/<div class="id">.*<a class="unsub" href="\/email\/unsubscribe\/0">Unsubscribe<\/a>/);
      expect(page(s, "/email/unsubscribe/0")).toContain("You’ve been unsubscribed from Pinecone Outfitters.");
      for (const f of s.files.values()) expect(new TextDecoder().decode(f.bytes)).not.toMatch(/8f2|leave@/);
    }
  });
  it("adds nothing without a usable header, or when the email has its own unsubscribe link", () => {
    for (const over of [{}, { listUnsubscribe: "nonsense" }, { listUnsubscribe: header, html: `<a href="https://pinecone.example/unsubscribe">Unsubscribe</a>` }]) {
      const s = scene(subject(), [], "desktop", email(over));
      expect(page(s, "/email")).not.toContain("unsub\"");
      expect(s.files.has("/email/unsubscribe/0")).toBe(false);
      expect(page(s, "/email")).not.toContain(".unsub");
    }
  });
});
