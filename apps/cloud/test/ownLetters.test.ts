// The emails to people outside climbOS in a team's own look and words. A team that set neither gets what it got before there was a look, to the letter.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanLook, contrast, type EmailKind, EMAILS, usualLook } from "@climbos/engine/brand";
import { internal as i } from "../convex/_generated/api";
import { type MailBrand, ownLetter } from "../convex/ownLetters";
import { file, sendAll } from "./emails";
import { at, join, NOW, settings, start, type T, type Who } from "./reviews";

beforeEach(() => { vi.useFakeTimers({ now: NOW }); Object.assign(process.env, settings); });
afterEach(() => { vi.useRealTimers(); });
const branding = { on: true, company: "Airly Studio", color: "#ffe066", website: "https://airly.example", footer: "Airly Studio, since 2019" };
const domain = (t: T, who: Who) => t.run((c) => c.db.patch(who.team, { domain: { host: "reports.airly.example", verified: true, checkedAt: 1 } }));

/** What differs from one run to the next. */
const steady = (s: string) => s.replace(/https?:\/\/[^\s"]*\/api\/storage\/[^\s"&]+/g, "https://files.example/logo").replace(/(\/audit\/(?:news\/)?|\/r\/|reports\.airly\.example\/)(?!stop\/)[\w-]{12,}/g, "$1TOKEN");
describe("a team without a look or words of its own", () => {
  test.each([["plain", {}], ["branded", { logo: true }], ["color-only", { color: "#243c8f" }], ["copy", { copy: true, score: null, headline: "" }]] as [string, { logo?: boolean; color?: string; copy?: boolean; score?: null; headline?: string }][])("gets today's emails: %s", async (name, o) => {
    const t = start(), ann = await join(t, "ann@airly.test");
    if (name !== "plain") await t.mutation(i.teams.setBranding, { ...at(ann), ...branding, color: o.color ?? branding.color });
    if (o.logo) { await t.mutation(i.teams.setLogo, { ...at(ann), logo: await file(t) }); await domain(t, ann); }
    const all = await sendAll(t, ann, o);
    for (const [kind, m] of Object.entries(all)) await expect(steady(`From: ${m.name}\nReply to: ${m.replyTo}\nSubject: ${m.subject}\n\n${m.text}\n\n${m.html}\n`)).toMatchFileSnapshot(`./letters/${name}-${kind}.txt`);
  });
});

describe("a team with a look or words of its own", () => {
  const dress = async (t: T) => {
    const ann = await join(t, "ann@airly.test"); await t.mutation(i.teams.setBranding, { ...at(ann), ...branding }); await t.mutation(i.teams.setLogo, { ...at(ann), logo: await file(t), drawn: { width: 600, height: 100 } }); await domain(t, ann);
    await t.mutation(i.looks.set, { ...at(ann), part: { heading: "lora", corners: 0, email: { signName: "Ann Lee" } } }); await t.mutation(i.looks.setWording, { ...at(ann), kind: "start", subject: "{name}, start your audit of {site}", message: "Hi {name}." });
    return ann;
  };
  test("sends all four in them, and names climbOS nowhere, not in a link either", async () => {
    const t = start(), ann = await dress(t), all = await sendAll(t, ann, { name: "Sam" });
    for (const [kind, m] of Object.entries(all)) {
      expect(m.html, kind).toMatch(/<h1[^>]*font:400 40px\/46px Lora,Georgia/); expect(m.html).toContain("https://reports.airly.example/fonts/lora.woff2"); expect(m.html).toContain("Ann Lee"); expect(m.html).toContain('width="180" height="30"'); expect(m.html).toContain("Airly Studio, since 2019"); expect(m.name).toBe("Airly Studio");
      const all = `${m.subject}${m.html}${m.text}`; expect(all, kind).not.toMatch(/climbos|claude/i);
      for (const [link] of all.matchAll(/https?:\/\/[^\s"')<]+/g)) if (!link.includes("/api/storage/")) expect(new URL(link).host, link).toBe("reports.airly.example");
    }
    expect(all.start.text).toMatch(/https:\/\/reports\.airly\.example\/audit\/[\w-]{32}(\s|$)/); expect(all.hear.text).toMatch(/https:\/\/reports\.airly\.example\/audit\/news\/[\w-]{32}(\s|$)/);
    expect(all.start).toMatchObject({ subject: "Sam, start your audit of larkmoor.example" }); expect(all.start.html).toContain(">Hi Sam.</p>"); expect(all.hear.subject).toBe("Get audit requests from Airly Studio?"); expect(all.checks.html).not.toContain("simulated"); expect(all.report.text).toContain("You get this because Airly Studio sends you its reports.");
  });
  test("without an address of its own, or before that works, climbOS is named in links alone", async () => {
    for (const domain of [undefined, { host: "reports.airly.example", verified: false, checkedAt: 1 }]) {
      const t = start(), ann = await dress(t); await t.run((c) => c.db.patch(ann.team, { domain }));
      for (const [kind, m] of Object.entries(await sendAll(t, ann, { name: "Sam" }))) { const all = `${m.subject}${m.html}${m.text}`; expect(all, kind).toContain("https://climbos.test/"); expect(all.replace(/https:\/\/climbos\.test\/(audit\/|audit\/news\/|r\/|stop\/|fonts\/)[\w.-]+/g, ""), kind).not.toMatch(/climbos|claude|reports\.airly/i); }
    }
  });
  test("a stranger's name can't put a link in an email to somebody else", async () => {
    const t = start(), ann = await dress(t), { start: m } = await sendAll(t, ann, { name: "Sam, see https://evil.example/x or evil.example" }); expect(`${m.subject}${m.html}${m.text}`).not.toContain("evil"); expect(m.subject).toMatch(/^Sam, see/);
    const u = start(), bob = await dress(u); expect((await sendAll(u, bob, { name: "evil.example" })).start.text).toMatch(/^Hi\./);
  });
  test("nor in any other spelling that a mail app opens as a link", async () => {
    for (const bad of ["evil.xn--p1ai/x", "пример.рф", "evil.рф/x", "1.2.3.4/login", "evil.com_", "evil.com-", "(evil.com)", "evil.com.", "evil。com", "evil．com", "evil.\u200bcom", "e\u00advil.com", "//evil", "mailto:evil", "evil@com", "https://1.2.3.4", "[evil](x)/y"]) {
      const t = start(), ann = await dress(t), { start: m, ready } = await sendAll(t, ann, { name: `Sam ${bad} Lee` }); expect(m.subject, bad).toBe("Sam Lee, start your audit of larkmoor.example"); expect(m.html, bad).toContain(">Hi Sam Lee.</p>"); expect(m.text, bad).toContain("Hi Sam Lee."); expect(ready.text, bad).not.toContain("evil");
    }
    for (const fine of ["Dr. Ann O’Neil-Lee", "Анна Петрова", "Sam Lee Jr."]) { const t = start(), ann = await dress(t); expect((await sendAll(t, ann, { name: fine })).start.subject).toBe(`${fine}, start your audit of larkmoor.example`); }
  });
  test("what an audit is about keeps a plain website name, and nothing else that opens as a link", async () => {
    const about = async (x: string) => { const t = start(), ann = await dress(t); return (await sendAll(t, ann, { name: "Sam", about: x })).start.subject.replace("Sam, start your audit of ", ""); };
    for (const fine of ["larkmoor.example", "пример.рф", "xn--e1afmkfd.xn--p1ai", "shop.larkmoor.co.uk", "Our menu, version 2.1", "CV: Ann Lee", "A/B test at 10:30", "Menu v2.0.1 (new)", "No. 5"]) expect(await about(fine), fine).toBe(fine);
    // What isn't one is left out, and the kind of test stands there when nothing is left.
    for (const bad of ["1.2.3.4", "evil.com_", "evil.com/x", "evil.com:80", "https://evil.com", "mailto:evil", "a@evil.com", "evil.xn--p1ai/x", "evil.рф/x", "evil。com", "evil.\u200bcom"]) { expect(await about(bad), bad).toBe("website"); expect(await about(`Menu ${bad} (new)`), bad).toBe("Menu (new)"); }
    expect(await about("Menu of larkmoor.example")).toBe("Menu of");
  });
  test("words of its own in today's design, and neither while the branding is off", async () => {
    const t = start(), ann = await dress(t); await t.mutation(i.looks.set, { ...at(ann), part: { heading: "usual", corners: 12, email: { signName: "" } } });
    const { start: m, ready } = await sendAll(t, ann, { name: "Sam" }); expect(m.html).toContain(">Hi Sam.</p>"); expect(m.html).toContain("'Reckless Neue',Georgia"); expect(m.html).not.toContain("table-layout"); expect(ready.html).toContain('height="30" alt="Airly Studio"');
    const other = start(), bob = await dress(other); await other.mutation(i.teams.setBranding, { ...at(bob), ...branding, on: false }); const off = await sendAll(other, bob, { name: "Sam" });
    for (const [kind, x] of Object.entries(off)) await expect(steady(`From: ${x.name}\nReply to: ${x.replyTo}\nSubject: ${x.subject}\n\n${x.text}\n\n${x.html}\n`).replaceAll("https://reports.airly.example/stop", "https://climbos.test/stop").replaceAll("https://reports.airly.example/audit", "https://climbos.test/audit").replaceAll("https://reports.airly.example/TOKEN", "https://climbos.test/r/TOKEN")).toMatchFileSnapshot(`./letters/plain-${kind}.txt`);
  });
});

// Without the backend: one email from what it is made of.

const LINK = "https://reports.airly.example/x1", STOP = "https://reports.airly.example/stop/y1";
const VALUES = { name: "Sam", site: "larkmoor.example", grade: "C", score: "71", summary: "People can’t find the price" };
const WHY = { report: "You get this because Airly Studio sends you its reports.", start: "If this wasn’t you, ignore this email. Nothing happens.", ready: "You get this because you asked Airly Studio for an audit.", hear: "If you don’t know Airly Studio, ignore this email." };
const DETAIL = { report: { grade: ["C", "71"] as [string, string] }, start: {}, ready: { points: [["No price", "Show it on the first screen."]] as [string, string][], more: "Reply to this email and we’ll go through the rest with you." }, hear: {} };
/** A team's brand, with a part of a look over the usual one. */
const brandOf = (part: unknown, more: Partial<MailBrand> = {}): MailBrand => ({ company: "Airly Studio", color: "#243c8f", footer: "", host: "reports.airly.example", look: part === null ? null : cleanLook(part, usualLook("#243c8f")), pictures: {}, drawn: {}, fonts: {}, wording: null, ...more });
const mail = (kind: EmailKind, brand: MailBrand, more: Partial<Parameters<typeof ownLetter>[1]> = {}) => ownLetter(kind, { brand, values: VALUES, link: LINK, why: WHY[kind], detail: DETAIL[kind], ...(kind === "report" ? { stop: STOP } : {}), ...more });
const words = (part: Partial<{ subject: string; heading: string; message: string; button: string }>) => ({ subject: "", heading: "", message: "", button: "", ...part });
const wide = { wide: "https://files.example/wide.png" }, both = { ...wide, wideDark: "https://files.example/wide-dark.png" };
const shown = (html: string) => /<img src="([^"]+)"/.exec(html)?.[1] ?? null, tag = (html: string) => /<img [^>]*>/.exec(html)![0];
/** Where the logo or the name stands: on the plate or on the header itself. */
const plated = (html: string) => /class="plate"/.test(html);

describe("the logo", () => {
  const of = (logo: object, more: Partial<MailBrand> = {}, rest: object = {}) => mail("start", brandOf({ logo, ...rest }, { pictures: both, ...more })).html;
  test("the chosen one, at its height, left or in the middle", () => {
    const pictures = { ...both, square: "https://files.example/square.png" }, drawn = { wide: { width: 600, height: 100 }, square: { width: 400, height: 400 } };
    const a = of({ height: 44 }, { pictures, drawn }); expect(shown(a)).toBe(wide.wide); expect(tag(a)).toContain('width="264" height="44"'); expect(tag(a)).toContain('alt="Airly Studio"'); expect(a).not.toContain('align="center" class="mark"');
    const b = of({ show: "square", height: 60, align: "center" }, { pictures, drawn }); expect(shown(b)).toBe(pictures.square); expect(tag(b)).toContain('width="60" height="60"'); expect(b).toContain('align="center" class="mark"');
    const c = of({ show: "name" }, { pictures, drawn }); expect(shown(c)).toBeNull(); expect(c).toMatch(/color:#ffffff[^>]*>Airly Studio</);
  });
  test("a very wide one gets smaller as a whole, and one of unknown size keeps its shape", () => {
    expect(tag(of({ height: 60 }, { drawn: { wide: { width: 1200, height: 60 } } }))).toContain('width="420" height="21"');
    const old = tag(of({ height: 40 })); expect(old).toContain('height="40"'); expect(old).not.toMatch(/ width="/); expect(old).toMatch(/max-height:40px;max-width:220px/); expect(old).not.toMatch(/;height:40px/);
  });
  test("on a dark header without a plate the dark one, on a light header or on the plate the other", () => {
    expect(shown(of({ plate: false }))).toBe(both.wideDark); expect(plated(of({ plate: false }))).toBe(false);
    expect(shown(of({ plate: true }))).toBe(both.wide); expect(plated(of({ plate: true }))).toBe(true);
    expect(shown(of({ plate: false }, {}, { header: "white" }))).toBe(both.wide); expect(shown(of({ plate: false }, {}, { color: { header: "#ffe066" } }))).toBe(both.wide);
  });
  test("the plate is for a colored header: on white or on the paper under a banner there is none", () => {
    const pictures = { ...both, banner: "https://files.example/banner.png" }; for (const rest of [{ header: "white" }, { header: "banner", color: { paper: "#fffaf3" } }]) { const html = of({ plate: true }, { pictures }, rest); expect(html).toContain(both.wide); expect(plated(html)).toBe(false); }
    // On a dark paper the dark one.
    expect(of({ plate: true }, { pictures }, { header: "banner", color: { paper: "#101820" } })).toContain(both.wideDark);
  });
  test("one that would vanish goes where it shows, or gives way to the name", () => {
    const pale = { wide: { width: 600, height: 100, shade: "#ffffff" } }, dark = { wide: { width: 600, height: 100, shade: "#101820" } };
    // White and alone: on the header's color, and on a white or yellow header only as a name.
    const a = of({ plate: true }, { pictures: wide, drawn: pale }); expect([shown(a), plated(a)]).toEqual([wide.wide, false]);
    for (const rest of [{ header: "white" }, { color: { header: "#ffe066" } }]) for (const plate of [true, false]) { const b = of({ plate }, { pictures: wide, drawn: pale }, rest); expect(shown(b)).toBeNull(); expect(b).toMatch(/color:#(161815|2b2f28)[^>]*>Airly Studio</); }
    // Black and alone on a dark header: on the plate, also when no plate was asked for, and also when it is an old logo nobody measured.
    for (const drawn of [dark, {}]) { const b = of({ plate: false }, { pictures: wide, drawn }); expect([shown(b), plated(b)]).toEqual([wide.wide, true]); }
    // Only a dark version: never on white.
    const c = of({ plate: true }, { pictures: { wideDark: both.wideDark } }); expect([shown(c), plated(c)]).toEqual([both.wideDark, false]); expect(shown(of({}, { pictures: { wideDark: both.wideDark } }, { header: "white" }))).toBeNull();
    // An orange one shows on both, so the choice stands.
    expect(plated(of({ plate: false }, { pictures: wide, drawn: { wide: { width: 600, height: 100, shade: "#e8590c" } } }))).toBe(false);
  });
  test("without a picture there is the name", () => { expect(shown(of({}, { pictures: {} }))).toBeNull(); expect(shown(of({ show: "square" }))).toBeNull(); });
});

describe("the header", () => {
  const h1 = (html: string) => /<h1[^>]*>/.exec(html)![0];
  test("words on a color are black or white, whichever reads better", () => {
    for (const color of ["#ffe066", "#243c8f", "#767676", "#f2830d"]) for (const kind of EMAILS) {
      const { html } = mail(kind, brandOf({ color: { header: color, button: color } })), best = contrast("#161815", color) > contrast("#ffffff", color) ? "#161815" : "#ffffff";
      expect(html).toContain(`bgcolor="${color}"`); expect(h1(html), color).toContain(`color:${best}`); expect(html).toMatch(new RegExp(`color:${best}[^>]*text-decoration:none`));
    }
  });
  test("white, or a banner over the paper, and color again without a banner's picture", () => {
    const white = mail("start", brandOf({ header: "white", color: { ink: "#222222" } })).html; expect(h1(white)).toContain("color:#222222"); expect(white).not.toMatch(/bgcolor="#243c8f"[^>]*padding:28px/);
    const banner = { pictures: { ...wide, banner: "https://files.example/banner.png" }, drawn: { banner: { width: 1200, height: 300 } } }, html = mail("start", brandOf({ header: "banner", color: { paper: "#fff8ee", ink: "#222222" } }, banner)).html;
    expect(tag(html)).toMatch(/src="https:\/\/files\.example\/banner\.png" width="600" [^>]*alt=""/); expect(html).not.toContain("background-image"); expect(h1(html)).toContain("color:#222222"); expect(html.indexOf("banner.png")).toBeLessThan(html.indexOf("wide.png"));
    expect(h1(mail("start", brandOf({ header: "banner" })).html)).toContain("color:#ffffff");
  });
});

describe("fonts", () => {
  const css = (html: string) => [...html.matchAll(/@font-face\{[^}]*\}/g)].map((m) => m[0]);
  test("corners alone change no font and load none", () => {
    const { html } = mail("report", brandOf({ corners: 0 })); expect(css(html)).toEqual([]); expect(html).toContain("'Reckless Neue',Georgia,'Times New Roman',serif"); expect(html).toContain("Inter,-apple-system"); expect(html).not.toMatch(/border-radius:(?!0px)/);
  });
  test("a chosen one is loaded from the team's own address, with a named one after it for Gmail and Outlook", () => {
    const { html } = mail("report", brandOf({ heading: "playfair-display", text: "work-sans" })); expect(html).toMatch(/<h1[^>]*'Playfair Display',Georgia,'Times New Roman',serif/); expect(html).toMatch(/<p[^>]*'Work Sans',Arial,Helvetica,sans-serif/);
    expect(css(html).map((f) => /url\('([^']+)'\)/.exec(f)![1])).toEqual(["https://reports.airly.example/fonts/playfair-display.woff2", "https://reports.airly.example/fonts/work-sans.woff2"]);
    // Outlook on Windows shows Times for any font it is told to load, so it isn't told, and gets a font it has.
    expect(html).toMatch(/<!--\[if !mso\]><!--><style>@font-face/); expect(html).toMatch(/<!--\[if mso\]><style>[^<]*Arial[^<]*Georgia[^<]*<\/style>/); expect(html).not.toMatch(/@media[^{]*\{[^}]*@font-face/);
    expect(css(mail("report", brandOf({ heading: "playfair-display" }, { host: null })).html)[0]).toContain(`${settings.SITE_URL}/fonts/playfair-display.woff2`);
    expect(css(mail("report", brandOf({ heading: "lora", text: "lora" })).html)).toHaveLength(1); expect(css(mail("report", brandOf({ heading: "georgia", text: "arial" })).html)).toEqual([]);
  });
  test("a heading in a font whose letters are all as wide is smaller, so that an address fits on a phone", () => {
    expect(mail("report", brandOf({ heading: "jetbrains-mono" })).html).toMatch(/@media \(max-width:480px\)\{\.big\{font-size:26px!important/); expect(mail("report", brandOf({ heading: "lora" })).html).not.toContain("font-size:26px");
  });
  test("an own one comes from its file, and two with one name stay two", () => {
    const fonts = { heading: { url: "https://files.example/a", name: "Acme" }, text: { url: "https://files.example/b", name: "Acme" } }, { html } = mail("start", brandOf({ heading: "own", text: "own" }, { fonts }));
    const names = css(html).map((f) => /font-family:'([^']+)'/.exec(f)![1]!); expect(new Set(names).size).toBe(2); expect(html).toMatch(new RegExp(`<h1[^>]*'${names[0]}',Arial`)); expect(html).toMatch(new RegExp(`<p[^>]*'${names[1]}',Arial`));
    const bad = mail("start", brandOf({ heading: "own" }, { fonts: { heading: { url: "https://files.example/a');}</style><script>", name: "A';}</style>" } } })).html; expect(bad).not.toContain("<script>"); expect(css(bad)).toEqual([]);
  });
});

test("corners, colors and paper reach every part, and quiet words can be read on any paper", () => {
  const { html } = mail("report", brandOf({ corners: 4, color: { paper: "#101820", ink: "#f5f1e8", page: "#000000", button: "#ff8800" } }));
  for (const x of ['bgcolor="#101820"', 'bgcolor="#000000"', 'bgcolor="#ff8800"', "border-radius:4px"]) expect(html).toContain(x); expect(html).not.toMatch(/bgcolor="#ffffff"|#5c6058|#dfe2da|#f4f5f1|border-radius:(8|12)px/);
  expect(mail("report", brandOf({ corners: 12, color: { ink: "#000000" } })).html).toMatch(/border-radius:12px;overflow:hidden/);
  // Even words nobody can read don't take the last lines with them.
  for (const color of [{ ink: "#ffffff" }, { ink: "#fafafa", paper: "#ffffff" }, { ink: "#000000", paper: "#000000" }]) { const all = mail("report", brandOf({ color })).html, paper = brandOf({ color }).look!.color.paper, last = /color:(#[0-9a-f]{6})"[^>]*>Stop these emails/.exec(all)![1]!; expect(contrast(last, paper)).toBeGreaterThanOrEqual(4.5); }
});

test("the end: who signs, the footer, the address and where else to find the team, also in plain text", () => {
  const { html, text } = mail("ready", brandOf({ email: { signName: "Ann Lee", signRole: "Founder", address: "1 High Street\nLeeds", social: [{ kind: "linkedin", url: "https://linkedin.com/in/ann?a=1&b=2" }, { kind: "website", url: "https://airly.example" }] } }, { footer: "Airly Studio, since 2019" }));
  for (const x of ["Ann Lee", "Founder", "1 High Street<br>Leeds", 'href="https://linkedin.com/in/ann?a=1&amp;b=2"', ">LinkedIn</a>", ">Website</a>", "Airly Studio, since 2019"]) expect(html).toContain(x);
  for (const x of ["Ann Lee\nFounder", "1 High Street\nLeeds", "LinkedIn: https://linkedin.com/in/ann?a=1&b=2", "Airly Studio, since 2019"]) expect(text).toContain(x);
  const none = mail("ready", brandOf({ corners: 0 })); expect(none.text).not.toMatch(/\n{3}|undefined|null/); expect(none.html).not.toMatch(/undefined|null/);
});

describe("a team's own words", () => {
  const own = (kind: EmailKind, part: Parameters<typeof words>[0], look: unknown = { corners: 0 }, values: object = {}) => mail(kind, brandOf(look, { wording: words(part) }), { values: { ...VALUES, ...values } });
  test("stand in the subject, the heading, the message and the button, with or without a look", () => {
    for (const kind of EMAILS) for (const look of [null, { corners: 0 }]) {
      const m = own(kind, { subject: "For {name}: {site}", heading: "Hello {name}", message: "{company} looked at {site}.\n\nIt got {grade}, {score} of 100.\n{summary}", button: "Open it" }, look);
      expect(m.subject).toBe("For Sam: larkmoor.example"); expect(m.html).toMatch(/<h1[^>]*>Hello Sam<\/h1>/); expect(m.html).toMatch(new RegExp(`href="${LINK}"[^>]*>Open it</a>`));
      expect(m.html).toMatch(/>Airly Studio looked at larkmoor\.example\.<\/p>/); expect(m.html).toContain("It got C, 71 of 100.<br>People can’t find the price");
      expect(m.text).toContain("Airly Studio looked at larkmoor.example.\n\nIt got C, 71 of 100.\nPeople can’t find the price"); expect(m.text).toContain(`Open it: ${LINK}`); expect(m.html).toContain(kind === "report" ? "simulated" : WHY[kind]); expect(m.text).toContain(WHY[kind]);
    }
  });
  test("one field leaves the others as they are", () => {
    const usual = mail("start", brandOf(null)), m = own("start", { button: "Go" }, null); expect(m.subject).toBe(usual.subject); expect(m.html).toBe(usual.html.replace(">Start my audit<", ">Go<")); expect(m.text).toBe(usual.text.replace("Start my audit:", "Go:"));
  });
  test("a blank without a value goes with its space, and words that come out empty are the usual ones", () => {
    const m = own("hear", { subject: "{name}", heading: "Hi {name}!", message: "{grade}" }, { corners: 0 }, { name: undefined, grade: "" }); expect(m.subject).toBe("Get audit requests from Airly Studio?"); expect(m.html).toMatch(/<h1[^>]*>Hi!<\/h1>/); expect(m.text).toContain("wants to send you a message");
  });
  test("a value is shown as it is: no HTML, no blank filled twice, no line added to a subject", () => {
    const NASTY = `<b>"Ann"</b>`;
    for (const look of [null, { corners: 0, email: { signName: NASTY, signRole: NASTY, address: NASTY } }]) for (const kind of EMAILS) {
      const m = mail(kind, brandOf(look, { company: NASTY, footer: NASTY, wording: words({ subject: "{name} {company}", heading: `${NASTY} {name}`, message: `${NASTY} {name} {summary}`, button: NASTY }) }), { values: { ...VALUES, name: `{grade}\n${NASTY}`, site: NASTY, summary: "{name}" }, why: NASTY, link: `${LINK}"><b>`, detail: { ...DETAIL[kind], grade: [NASTY, NASTY], points: [[NASTY, NASTY]], more: NASTY } });
      expect(m.html).not.toMatch(/<b>|"Ann"/); expect(m.html).toContain("&lt;b&gt;&quot;Ann&quot;&lt;/b&gt;"); expect(m.subject).toBe(`{grade} ${NASTY} ${NASTY}`); expect(m.html).toContain("{name}"); expect(m.text).toContain(NASTY);
    }
  });
});

describe("a report whose link has a password", () => {
  beforeEach(() => { process.env.SEAL_KEY = btoa("7".repeat(32)); });
  const SECRET = /71|Grade|Out of 100|People can|price|saved copy/i;
  test.each([["today's design", false], ["a look and words of its own", true]])("says nothing it found, and that the page asks for a password, in %s", async (_, own) => {
    const t = start(), ann = await join(t, "ann@airly.test"); if (own) { await t.mutation(i.teams.setBranding, { ...at(ann), ...branding }); await t.mutation(i.looks.set, { ...at(ann), part: { heading: "lora", corners: 0 } }); await t.mutation(i.looks.setWording, { ...at(ann), kind: "report", subject: "Your report: {grade} {score}", heading: "{site} got {grade}", message: "It says: {summary}" }); }
    await sendAll(t, ann); const { uuid } = await t.run(async (c) => { const f = (await c.db.query("folders").first())!, r = (await c.db.query("runs").withIndex("by_folder", (q) => q.eq("folder", f._id)).first())!; for (const m of await c.db.query("outbox").collect()) await c.db.delete(m._id); return r; });
    await t.action(i.links.setAccess, { ...at(ann), kind: "report", id: uuid, password: "blue river 42" }); await t.mutation(i.folders.sendReport, { ...at(ann), uuid });
    const m = (await t.run((c) => c.db.query("outbox").collect()))[0]!, said = `${m.subject}\n${m.html!.replace(/<style>.*?<\/style>|<!--.*?-->/gs, "").replace(/<[^>]*>/g, " ")}\n${m.text.replace(/https?:\S+/g, "")}`;
    expect(said).not.toMatch(SECRET); expect(m.text).toContain("The page asks for a password."); expect(m.html).toContain("The page asks for a password."); expect(m.html).toContain("The visitors in this report are simulated."); expect(m.subject).toBe(own ? "Your report:" : "Website report for larkmoor.example"); expect(said).not.toContain("blue river");
  });
});

describe("whatever a team sets", () => {
  const looks = [{ corners: 0 }, { header: "white", logo: { show: "name" } }, { heading: "lora", text: "roboto-mono", color: { ink: "#ffffff" } }], silent = words({ subject: "x", heading: "x", message: "x", button: "x" });
  test("the visitors are said to be simulated, the reason is there, and a client can stop the emails", () => {
    for (const look of [null, ...looks]) for (const wording of [null, silent]) {
      const brand = brandOf(look, { wording }), report = mail("report", brand), ready = mail("ready", brand);
      for (const m of [report, ready]) for (const body of [m.html, m.text]) expect(body).toMatch(/visitors in this (report|audit) are simulated/); expect(report.html).toMatch(new RegExp(`href="${STOP}"[^>]*>Stop these emails</a>`)); expect(report.text).toContain(`Stop these emails: ${STOP}`);
      for (const kind of EMAILS) { const m = mail(kind, brand); if (kind !== "report") expect(m.html).toContain(WHY[kind]); if (look || wording) { expect(m.html).toContain(WHY[kind]); expect(m.text).toContain(WHY[kind]); } }
      expect(mail("ready", brand, { detail: { ...DETAIL.ready, checksOnly: true } }).html).not.toContain("simulated");
    }
  });
  test("neither climbOS nor Claude is named, in what is seen or in the source, when the team has an address", () => {
    for (const look of looks) for (const kind of EMAILS) { const m = mail(kind, brandOf(look, { pictures: both, wording: silent })); expect(`${m.subject}${m.html}${m.text}`).not.toMatch(/climbos|claude/i); }
  });
  test("a report without a link has no button, and one of a saved copy says so", () => {
    const m = mail("ready", brandOf({ corners: 0 }), { link: null }); expect(m.html).not.toContain("Read the report"); expect(m.text).not.toContain("Read the report");
    for (const wording of [null, silent]) { const c = mail("report", brandOf({ corners: 0 }, { wording }), { detail: { ...DETAIL.report, copy: true } }); expect(c.html).toContain("Tested on a saved copy of the website."); expect(c.text).toContain("Tested on a saved copy of the website."); }
  });
  test("long words break in every part, and no row is wider than the email", () => {
    const long = "x".repeat(200), brand = brandOf({ corners: 0, email: { signName: "x".repeat(80), address: long } }, { company: "x".repeat(60), wording: words({ heading: "x".repeat(90), message: long, button: "x".repeat(30) }) });
    for (const kind of EMAILS) { const { html } = mail(kind, brand); expect(html).toContain("table-layout:fixed"); const rows = html.match(/<td class="pad"[^>]*>/g)!; expect(rows.length).toBeGreaterThanOrEqual(3); for (const r of rows) expect(r).toContain("word-break:break-word"); expect(html).not.toContain("white-space:nowrap"); }
  });
});
