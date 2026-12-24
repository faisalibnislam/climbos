// A sequence: the inbox of each day, with that day's email new and the earlier ones below it.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { INBOX, seriesNext, seriesSummary, type Run, type Setup, type Subject, type Visit } from "@climbos/engine";
import type { Email } from "@climbos/email";
import { inboxScene } from "./inbox.ts";
import { scene, seriesScene, type Scene, type SceneFile } from "./index.ts";
import { png } from "./pictures.fixture.ts";
import { page, pages, titleOf } from "./sheet.fixture.ts";

const email = (n: number, over: Partial<Email> = {}): Email => ({
  subject: `Letter number ${n}`, preview: `What letter ${n} is about`, fromName: "Pinecone Outfitters", fromAddress: "hello@pinecone.example", replyTo: null,
  html: `<style>.hero{color:#123}</style><p class="hero">Words of letter ${n}</p><p><a href="https://shop.example/${n}">See the coats</a></p><p><a href="https://shop.example/unsubscribe">Unsubscribe</a></p>`,
  text: null, source: "html", parts: { html: true, text: false }, dkim: [], listUnsubscribe: null, listUnsubscribePost: null, authResults: [], inline: [], size: 100, droppedInline: 0, htmlCut: false, ...over,
});
const three = [email(1), email(2), email(3)], files = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `${i + 1}.eml`, mime: "message/rfc822", size: 1, asset: `a${i}` }));
const subject = (over: Partial<Subject> = {}, fields: Record<string, string> = {}): Subject => ({ type: "sequence", title: "Welcome series, spring test", files: files(3), ...over, fields: { gaps: "0,2,9", inbox: "personal", seed: "ab12", ...fields } });
const draw = (emails = three, s = subject(), device: "desktop" | "phone" = "desktop") => seriesScene(s, [], device, emails);
const rows = (html: string) => [...html.matchAll(/<a class="(row[^"]*)" href="([^"]+)".*?<span class="when">([^<]*)<\/span>/g)].map((m) => ({ unread: m[1]!.includes("unread"), to: m[2]!, when: m[3]! }));
const mark = (s: Scene) => { const h = createHash("sha256").update(s.html); for (const [k, f] of s.files) h.update(k).update(f.name).update(f.mime).update(f.bytes); return h.update(`${s.read} ${s.message}`).digest("hex").slice(0, 16); };
/** Every address a page holds. */
const addresses = (html: string) => [...html.matchAll(/ (?:href|src|action)="([^"]*)"/g)].map((m) => m[1]!);

describe("one inbox", () => {
  const news: Subject = { type: "newsletter", title: "Our winter sale", files: [{ name: "p.png", mime: "image/png", size: 1, asset: "p", source: "https://shop.example/p.png" }], fields: { seed: "ab12" } };
  const pics: SceneFile[] = [{ name: "p.png", mime: "image/png", bytes: png(4, 4) }];
  const rich = email(1, { html: `<p>Hi</p><img src="cid:logo"><img src="https://shop.example/p.png"><a href="https://shop.example/unsubscribe">Unsubscribe</a><a href="https://shop.example">Shop</a>`, inline: [{ cid: "logo", mime: "image/png", bytes: png(2, 2) }] as never });
  it("is byte for byte what it was before a sequence could use it", () => {
    expect([mark(inboxScene(news, pics, "desktop", rich)), mark(inboxScene(news, pics, "phone", rich, "work")), mark(inboxScene({ ...news, fields: {} }, [], "desktop", email(2), "press"))]).toEqual(["b8c10130bca86143", "26d33db343d63411", "efa699508076fba7"]);
  });
  it("moves whole to an address of its own", () => {
    const s = inboxScene(news, pics, "desktop", rich, "personal", { under: "/d/2" });
    for (const k of s.files.keys()) expect(k).toMatch(/^\/d\/2\//);
    expect([...s.files.keys()]).toEqual(expect.arrayContaining(["/d/2/f/cid/1", "/d/2/f/r/1", "/d/2/email/unsubscribe/1", "/d/2/email/link/2"]));
    for (const html of [s.html, ...[...s.files].filter(([, f]) => f.mime === "text/html").map(([p]) => page(s, p))]) for (const to of addresses(html)) expect(to).toMatch(/^\/d\/2\//);
  });
});

describe("the days of a sequence", () => {
  const s = draw();
  it("start as a test of the first email does, then have an inbox each", () => {
    expect(rows(s.html)).toHaveLength(9);
    expect(rows(s.html).map((r) => r.to)).toContain(INBOX.email);
    for (const p of ["/email", "/d/2/", "/d/2/email", "/d/3/", "/d/3/email", "/d/3/earlier/1", "/d/3/earlier/2", "/d/2/earlier/1"]) expect(s.files.has(p), p).toBe(true);
    for (const p of ["/d/1/email", "/d/2/earlier/2", "/earlier/1", "/d/4/"]) expect(s.files.has(p), p).toBe(false);
    expect(s).toMatchObject({ read: INBOX.email, message: ".head, .box", email: three[0] });
    const one = inboxScene({ ...subject(), title: "" }, [], "desktop", three[0]!, "personal");
    expect(s.html).toBe(one.html);
    for (const [k, f] of one.files) if (k !== INBOX.email) expect(Buffer.from(s.files.get(k)!.bytes).equals(Buffer.from(f.bytes)), k).toBe(true);
  });
  it("are where the engine sends a reader next", () => {
    const at = (path: string) => seriesNext({ subject: subject(), personas: [] } as unknown as Setup, { steps: [{ url: `https://scene.climbos.invalid${path}` }] } as unknown as Visit)!.path;
    for (const p of [at("/"), at("/d/2/email")]) expect(s.files.get(p)?.mime, p).toBe("text/html");
  });
  it("show the earlier emails below the new one, read, the newest first", () => {
    for (const device of ["desktop", "phone"] as const) {
      const all = rows(page(draw(three, subject(), device), "/d/3/")), order = all.map((r) => r.to), of = (to: string) => all.find((r) => r.to === to)!;
      expect(all).toHaveLength(11);
      expect(order.indexOf("/d/3/email")).toBeLessThan(order.indexOf("/d/3/earlier/2")); expect(order.indexOf("/d/3/earlier/2")).toBeLessThan(order.indexOf("/d/3/earlier/1"));
      expect([of("/d/3/email").unread, of("/d/3/earlier/1").unread, of("/d/3/earlier/2").unread]).toEqual([true, false, false]);
      // Nine days ago is before anything else here.
      expect(of("/d/3/earlier/1").when).toMatch(/^Dec \d+$/); expect(order.at(-1)).toBe("/d/3/earlier/1");
    }
  });
  it("keep what someone did on an earlier day: a read email is read, one never opened isn't, and a deleted one is gone", () => {
    const now = draw().after!(new Set(["/", "/email", "/email/deleted", "/other/1", "/d/2/"])), day3 = rows(page(now, "/d/3/"));
    expect(day3.map((r) => r.to)).not.toContain("/d/3/earlier/1");
    expect(day3.find((r) => r.to === "/d/3/earlier/2")!.unread).toBe(true);
    expect(rows(now.html).map((r) => r.to)).not.toContain(INBOX.email);
    const read = draw().after!(new Set(["/", "/email", "/d/2/", "/d/3/", "/d/3/earlier/2"]));
    expect(rows(page(read, "/d/3/")).filter((r) => r.to.includes("earlier")).map((r) => r.unread)).toEqual([false, false]);
  });
  it("move on with the calendar from the day of the test", () => {
    const d = seriesScene(subject(), [], "desktop", three, "2027-07-14"), when = (html: string, to: string) => rows(html).find((r) => r.to === to)!.when;
    // The third email comes nine days on, on Friday July 23. The first is as old as the days between them.
    expect(when(page(d, "/d/3/"), "/d/3/earlier/1")).toMatch(/^Jul 1[34]$/);
    expect(rows(page(d, "/d/3/")).map((r) => r.when)).toEqual(expect.arrayContaining(["Wed", "Tue", "Mon"]));
  });
  it("date the earlier emails by the days between them, in order with the rest", () => {
    const AGE: Record<string, number> = { Yesterday: 1, Sat: 2, Fri: 3, Thu: 4 }, age = (when: string) => (/AM$/.test(when) ? 0 : AGE[when] ?? 22 - Number(/Dec (\d+)/.exec(when)?.[1]));
    for (let i = 0; i < 40; i++) {
      const d = draw(three, subject({}, { seed: `s${i}`, gaps: i % 2 ? "0,1,3" : "0,0,1" }));
      for (const p of ["/d/2/", "/d/3/"]) { const ages = rows(page(d, p)).map((r) => age(r.when)); expect(ages).toEqual([...ages].sort((a, b) => a - b)); }
      const all = rows(page(d, "/d/3/")), when = (to: string) => age(all.find((r) => r.to === to)!.when), now = when("/d/3/email");
      expect([when("/d/3/earlier/2") - now, when("/d/3/earlier/1") - now]).toEqual(i % 2 ? [2, 3] : [1, 1]);
    }
    const work = rows(page(draw(three, subject({}, { inbox: "work", gaps: "0,20,40" })), "/d/3/"));
    expect(work.slice(-2).map((r) => r.when)).toEqual(["Dec 4", "Nov 14"]);
  });
  it("have other emails around each day", () => {
    const others = (html: string) => [...html.matchAll(/href="[^"]*\/other\/\d".*?<span class="who"[^>]*>([^<]*)/g)].map((m) => m[1]);
    expect(others(page(s, "/d/2/"))).toHaveLength(8);
    expect(others(page(s, "/d/2/"))).not.toEqual(others(s.html)); expect(others(page(s, "/d/3/"))).not.toEqual(others(page(s, "/d/2/")));
  });
  it("leave out what the days before showed, while there are others", () => {
    const seven = Array.from({ length: 7 }, (_, i) => email(i + 1)), gaps = [0, 1, 3, 3, 8, 20, 21];
    const ages = (inbox: string, when: string) => {
      // Opened on Monday the 22nd, or at work on Wednesday the 24th.
      const today = inbox === "work" ? 24 : 22, week = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(when);
      return /AM$/.test(when) ? 0 : when === "Yesterday" ? 1 : week >= 0 ? (new Date(Date.UTC(2025, 11, today)).getUTCDay() - week + 7) % 7 : (Date.UTC(2025, 11, today) - Date.parse(`${when} 2025 UTC`)) / 864e5;
    };
    for (const inbox of ["personal", "work"]) for (let k = 0; k < 12; k++) {
      const d = draw(seven, subject({ files: files(7) }, { seed: `r${k}`, inbox, gaps: gaps.join(",") })), first = new Map<string, number>();
      for (let day = 1; day <= 7; day++) {
        const html = day === 1 ? d.html : page(d, `/d/${day}/`), others = [...html.matchAll(/href="([^"]*\/other\/\d)".*?class="sub"[^>]*>([^<]*).*?class="when">([^<]*)/g)].map((m) => ({ to: m[1]!, about: m[2]!, sent: gaps[day - 1]! - ages(inbox, m[3]!) }));
        expect(others).toHaveLength(8); expect(new Set(others.map((o) => o.about)).size).toBe(8);
        for (const o of others) {
          // The five days that 40 emails last for repeat none, and one that comes back later has the date it had.
          if (day <= 5) expect(first.has(o.about), `${inbox} ${k} day ${day}: ${o.about}`).toBe(false);
          expect(o.sent, o.about).toBe(first.get(o.about) ?? o.sent); first.set(o.about, o.sent);
          expect(page(d, o.to)).toContain(`<title>${o.about}</title>`);
        }
      }
    }
  });
  it("say which email it is in the title of its page, and nowhere on it", () => {
    expect([titleOf(page(s, "/email")), titleOf(page(s, "/d/2/email")), titleOf(page(s, "/d/3/email"))]).toEqual([1, 2, 3].map((n) => `Email ${n} of 3: Letter number ${n}`));
    for (const p of pages(s)) expect(page(s, p).replace(/<title>.*?<\/title>/, ""), p).not.toMatch(/Email \d of|Welcome series/);
    const visit = { status: { finished: "done" }, interview: {}, persona: { id: "p0" }, steps: ["/", "/email", "/d/2/", "/d/2/email"].map((p, index) => ({ index, url: `https://scene.climbos.invalid${p}`, pageTitle: titleOf(page(s, p)) })) } as unknown as Visit;
    expect(seriesSummary({ setup: { subject: subject(), personas: [] }, visits: [visit] } as unknown as Run)!.emails.slice(0, 2).map((e) => e.subject)).toEqual(["Letter number 1", "Letter number 2"]);
  });
  it("never fall back to the sequence's own name", () => {
    const d = draw([email(1, { subject: "" }), email(2, { subject: " " })]);
    expect(titleOf(page(d, "/d/2/email"))).toBe("Email 2 of 2: (no subject)");
    for (const p of pages(d)) expect(page(d, p)).not.toContain("Welcome series");
  });
  it("keep every address in its day, and each leads somewhere", () => {
    for (const p of pages(s)) {
      const day = /^\/d\/\d/.exec(p)?.[0] ?? "";
      for (const to of addresses(page(s, p))) { expect(to === "/" || s.files.has(to), `${p} -> ${to}`).toBe(true); expect(/^\/d\/\d/.exec(to)?.[0] ?? "").toBe(day); }
    }
    expect(page(s, "/d/2/email")).toContain(`href="/d/2/email/unsubscribe/2"`);
  });
  it("open an earlier email to read and nothing else", () => {
    const html = page(s, "/d/3/earlier/1");
    expect(html).toContain("Words of letter 1"); expect(html).toContain("See the coats");
    expect(html).toMatch(/<a class="back" href="\/d\/3\/">Back to the inbox<\/a>/);
    expect(html.split('<div class="box">')[1]).not.toMatch(/<a [^>]*href/);
    expect(html).not.toMatch(/Report spam|>Reply</);
  });
  it("show each email its own pictures", () => {
    const pic = (n: number) => email(n, { html: `<p>Hi</p><img src="cid:logo">`, inline: [{ cid: "logo", mime: "image/png", bytes: png(n, n) }] as never }), d = draw([pic(1), pic(2), pic(3)]);
    const wide = (p: string) => new DataView(d.files.get(/<img[^>]* src="([^"]+)"/.exec(page(d, p))![1]!)!.bytes.slice(16, 20).buffer).getUint32(0);
    expect(["/email", "/d/2/email", "/d/3/email", "/d/3/earlier/1", "/d/3/earlier/2", "/d/2/earlier/1"].map(wide)).toEqual([1, 2, 3, 1, 2, 1]);
  });
  it("can't be played without an email", () => {
    expect(() => draw([])).toThrow("unread");
    expect(() => scene(subject(), [], "desktop")).toThrow("unread");
  });
  it("are drawn through the package's one door, seven at most", () => {
    const d = scene(subject({ files: files(9) }), [], "phone", undefined, undefined, { emails: Array.from({ length: 9 }, (_, i) => email(i + 1)) });
    expect(d.files.has("/d/7/email")).toBe(true); expect(d.files.has("/d/8/email")).toBe(false);
    expect(titleOf(page(d, "/d/7/email"))).toMatch(/^Email 7 of 7:/);
  });
});
