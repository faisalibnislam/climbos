// The job site: a results list with the tested post among made-up ones, each post in full, and where the buttons end.
import { describe, expect, it } from "vitest";
import { BOARD, BOARD_OTHERS, jobRow, readJob, words, type OtherJob, type Subject } from "@climbos/engine";
import BANK from "./board-bank.json" with { type: "json" };
import { bankBoard, boardOf, fitBoard, namesBrand, scene, type Scene } from "./index.ts";
import { page, pages, sound, titleOf } from "./sheet.fixture.ts";

const BODY = "We are looking for someone to run the front desk of our clinic.\n\n# What you will do\n- Welcome patients and answer the phone\n- Plan appointments for four dentists\n- Send out reminders and keep the files in order\n\n# What we ask\n- Two years at a busy front desk\n- Good spoken English\n- Calm on a Monday morning\n\n# What you get\nA four-day week, 27 days off and a team that has worked together for years. Send your CV and tell us when you could start. We answer within a week, and there is one interview with the people you would work with every day.";
const subject = (over: Partial<Subject> = {}, fields: Record<string, string> = {}): Subject => ({
  type: "jobPost", title: "Dental receptionist", files: [], text: BODY, ...over,
  fields: { company: "Larkfield Dental", place: "Leeds", pay: "£27,000 a year", where: "site", hours: "full", term: "receptionist", wanted: "Someone who has run a front desk alone", seed: "ab12cd34", ...fields },
});
const board = (s: Subject, place = 1, device: "desktop" | "phone" = "desktop"): Scene => scene(s, [], device, undefined, undefined, { place });
const rows = (html: string) => [...html.matchAll(/<li><div class="row">(<h2 dir="auto"><a class="job" href="([^"]+)">.*?)<\/div><\/li>/g)].map((m) => ({ to: m[2]!, html: m[1]!.replace(/ href="[^"]*"/, "") }));
/** A row's elements, without its words and the two parts a post may lack. */
const shape = (html: string) => html.replace(/<p class="(?:place|pay)"[^>]*>.*?<\/p>/g, "").replace(/>[^<]+</g, "><");
const said = (html: string, name: string) => new RegExp(`<p class="${name}"[^>]*>(.*?)</p>`).exec(html)?.[1] ?? "";
const long = (n: number, say = "People here plan their own work and help each other out when it gets busy.") => Array.from({ length: n }, () => say).join(" ");
const other = (n: number, over: Partial<OtherJob> = {}): OtherJob => ({ title: `Front desk assistant ${n}`, company: `Pellowick Rooms ${n}`, place: n % 2 ? "Leeds" : "", pay: n % 3 ? "" : "£26,500 a year", where: "", summary: "", body: `${long(8)} We are number ${n}.`, ...over });
const seven = (edit: (n: number) => Partial<OtherJob> = () => ({})) => [1, 2, 3, 4, 5, 6, 7].map((n) => other(n, edit(n)));
const own = { company: "Larkfield Dental", host: "larkfield.example" };
const job = (over: Partial<Subject> = {}, fields: Record<string, string> = {}) => readJob(subject(over, fields));

describe("the job site", () => {
  it("lists 8 posts under the search, with the tested one at its place", () => {
    for (const device of ["desktop", "phone"] as const) for (const place of [1, 2, 3, 4, 5]) {
      const s = board(subject(), place, device), list = rows(s.html);
      expect(s.html).toContain("<h1 dir=\"auto\">Jobs for “receptionist”</h1>");
      expect(list).toHaveLength(BOARD_OTHERS + 1);
      expect(list.findIndex((r) => r.to === BOARD.own)).toBe(place - 1);
      expect(list.filter((r) => r.to !== BOARD.own).map((r) => r.to)).toEqual([1, 2, 3, 4, 5, 6, 7].map((n) => `/job/${n}`));
      sound(s);
    }
  });
  it("shows the same others in the same order wherever the tested post stands", () => {
    const others = (place: number) => rows(board(subject(), place).html).filter((r) => r.to !== BOARD.own);
    expect(others(1)).toEqual(others(4));
  });
  it("shows the same row for two versions exactly when the engine says they look the same", () => {
    const row = (s: Subject) => rows(board(s, 3).html)[2]!.html, was = subject();
    const cases: Subject[] = [
      subject({ text: `${BODY}\n\nThere is free parking.` }), subject({}, { hours: "part" }), subject({}, { seed: "zz" }), subject({ title: "Dental  receptionist" }), subject({ text: BODY.replace("four dentists", "five dentists") }), subject({ text: BODY.replace("front desk", "desk") }),
      subject({ title: "Receptionist" }), subject({ title: "" }), subject({}, { company: "" }), subject({}, { company: "Larkfield" }), subject({}, { place: "York" }), subject({}, { place: "" }), subject({}, { where: "hybrid" }), subject({}, { where: "remote" }), subject({}, { pay: "" }), subject({}, { pay: "£27,000" }),
    ];
    const seen = cases.map((s) => row(s).replace(/\s+/g, " ") === row(was).replace(/\s+/g, " "));
    expect(cases.map((s) => JSON.stringify(jobRow(s)) === JSON.stringify(jobRow(was)))).toEqual(seen);
    expect(new Set(seen).size).toBe(2);
  });
  it("shows a phone the whole summary, which is what two versions are compared by", () => {
    for (const device of ["desktop", "phone"] as const) expect(/@media\(max-width:480px\)\{.*\.row \.sum\{display:block\}\}/.test(board(subject(), 1, device).html)).toBe(true);
  });
  it("gives every row the same parts and no mark, so nothing says which is tested", () => {
    for (const board8 of [subject(), subject({}, { board: JSON.stringify(seven()) }), subject({}, { pay: "", place: "", where: "" })]) {
      const list = rows(board(board8, 3).html);
      expect(new Set(list.map((r) => shape(r.html))).size).toBe(1);
      const mine = said(list[2]!.html, "sum"), rest = list.filter((_, i) => i !== 2).map((r) => said(r.html, "sum"));
      expect(mine.length).toBeGreaterThan(40);
      expect(mine.length).toBeLessThanOrEqual(Math.max(...rest.map((t) => t.length)));
    }
    const s = board(subject());
    for (const p of pages(s)) {
      const html = page(s, p).replaceAll(/ href="[^"]*"/g, "");
      expect(html, p).not.toMatch(/tested|under test|front desk alone/i);
      for (const [tag] of html.matchAll(/<[a-z][^>]*>/g)) expect(tag, p).not.toMatch(/own/i);
    }
  });
  it("shows pay on some of the others and not on others, whatever the tested post shows", () => {
    for (const s of [subject(), subject({}, { pay: "" }), subject({}, { pay: "", place: "", where: "remote" })]) {
      const others = rows(board(s).html).slice(1), paid = others.filter((r) => said(r.html, "pay")).length, placed = others.filter((r) => said(r.html, "place")).length;
      expect(paid).toBeGreaterThanOrEqual(3); expect(paid).toBeLessThanOrEqual(4);
      expect(placed).toBeGreaterThanOrEqual(3); expect(placed).toBeLessThan(7);
    }
    expect(said(rows(board(subject({}, { pay: "" })).html)[0]!.html, "pay")).toBe("");
    expect(said(rows(board(subject({}, { place: "", where: "remote" })).html)[0]!.html, "place")).toBe("Remote");
  });
  it("shows each post in full, all in one layout, with its links", () => {
    const s = board(subject()), mine = page(s, BOARD.own), theirs = page(s, "/job/1");
    expect(titleOf(s.html)).toBe("Jobs for “receptionist”");
    expect(titleOf(mine)).toBe("Dental receptionist, Larkfield Dental");
    for (const t of ["Welcome patients and answer the phone", "What we ask", "£27,000 a year", "Leeds", "Full-time"]) expect(mine).toContain(t);
    for (const [html, at] of [[mine, "/job/own"], [theirs, "/job/1"]] as const) {
      expect(html).toMatch(/<h1 dir="auto">[^<]+<\/h1>/);
      expect(html).toContain(`<a href="/">Back to results</a>`);
      for (const [to, words] of [["apply", "Apply"], ["save", "Save"]]) expect(html).toMatch(new RegExp(`<a class="[^"]+" href="${at}/${to}">${words}</a>`));
      expect(html).toContain(`href="${at}/company"`);
      expect(html).toMatch(/<h2 dir="auto">/);
      expect(html).toMatch(/<ul dir="auto"><li>/);
      expect(html).toMatch(/Full-time|Part-time|Contract/);
    }
  });
  it("gives a row's link and heading the job's title and nothing else, and says a post's buttons once", () => {
    const s = board(subject(), 1);
    expect(s.html).toContain(`<h2 dir="auto"><a class="job" href="/job/own">Dental receptionist</a></h2><p class="co" dir="auto">Larkfield Dental</p>`);
    // The whole row still takes the click.
    expect(s.html).toMatch(/\.row\{position:relative;/);
    expect(s.html).toMatch(/\.job::after\{content:"";position:absolute;inset:0;/);
    const goes = [...page(s, BOARD.own).matchAll(/<p class="go"[^>]*>.*?<\/p>/g)].map((m) => m[0]);
    expect(goes).toHaveLength(2);
    expect(goes[0]).not.toMatch(/aria-hidden|tabindex/);
    expect(goes[1]).toContain('<p class="go" aria-hidden="true">');
    expect(goes[1]!.match(/<a [^>]*tabindex="-1"/g)).toHaveLength(2);
    expect(goes[1]!.replace(/ aria-hidden="true"| tabindex="-1"/g, "")).toBe(goes[0]);
  });
  it("ends its buttons on one plain sentence and a way back", () => {
    const s = board(subject());
    for (const at of ["/job/own", "/job/3"]) {
      expect(page(s, `${at}/apply`)).toContain("The study stops here. Count your application as started.");
      expect(page(s, `${at}/save`)).toContain("Saved.");
      for (const p of ["apply", "save", "company"]) expect(page(s, `${at}/${p}`)).toContain(`<a class="btn" href="/">Back to results</a>`);
    }
  });
  it("shows typed words as words", () => {
    const bad = `"><img src=x onerror=alert(1)>`, s = board(subject({ title: bad, text: `${bad}\n${BODY}` }, { company: bad, place: bad, pay: bad, term: bad }), 2);
    for (const p of pages(s)) expect(page(s, p), p).not.toContain("<img");
    for (const p of ["/", BOARD.own]) expect(page(s, p), p).toContain("&lt;img");
    sound(s);
  });
  it("keeps a long word and right-to-left text whole, and never plays a post with nothing to read", () => {
    const rtl = "نبحث عن موظف استقبال يرحب بالمرضى ويجيب على الهاتف. ".repeat(12), s = board(subject({ title: "موظف استقبال", text: `${rtl}\n${"x".repeat(900)}` }));
    expect(page(s, BOARD.own)).toContain("x".repeat(900));
    expect(page(s, BOARD.own)).toContain('<p dir="auto">نبحث');
    expect(s.html).toContain("overflow-wrap:anywhere");
    expect(() => board(subject({ text: "\u200b \u2060\n" }))).toThrow("unread");
    expect(() => board(subject({ text: undefined }))).toThrow("unread");
  });
  it("says so when a post is too long to show whole", () => {
    const s = board(subject({ text: long(1200) }));
    expect(page(s, BOARD.own)).toContain("The rest of this post isn’t shown.");
    expect(page(board(subject()), BOARD.own)).not.toContain("isn’t shown");
  });
});

describe("the written posts", () => {
  it("lose only the bad ones, and the built-in posts fill up the list", () => {
    const raw = seven((n) => (n === 2 ? { company: "Amazon" } : n === 5 ? { title: "<b>Host</b>" } : {})), kept = fitBoard(raw, job(), own)!;
    expect(kept.map((k) => k.title)).toEqual([1, 3, 4, 6, 7].map((n) => `Front desk assistant ${n}`));
    const all = boardOf(subject({}, { board: JSON.stringify(raw) }));
    expect(all.written).toBe(true);
    expect(all.jobs).toHaveLength(BOARD_OTHERS);
    expect(all.jobs.slice(0, 5)).toEqual(kept);
    expect(all.jobs.slice(5).every((j) => BANK.companies.some((c) => c.name === j.company))).toBe(true);
    expect(fitBoard(seven((n) => (n < 5 ? { title: "" } : {})), job(), own)).toBeNull();
  });
  it("are dropped for each rule", () => {
    const bad: Partial<OtherJob>[] = [
      { title: " " }, { company: "\u200b" }, { company: "larkfield dental" }, { company: "Amazon Fresh" }, { place: "<i>Leeds" }, { body: `${long(8)} <br>` }, { summary: "a < b" },
      { title: "a".repeat(81) }, { company: "a".repeat(61) }, { place: "a".repeat(61) }, { pay: "a".repeat(61) }, { summary: "a".repeat(201) }, { body: long(40) }, { body: long(3) },
      { body: undefined }, { pay: 12 as never }, { body: `${long(8)} See larkfield.example.` },
    ];
    for (const over of bad) expect(fitBoard(seven((n) => (n === 4 ? over : {})), job(), own), JSON.stringify(over)).toHaveLength(6);
    for (const raw of [null, undefined, "[]", {}, [], [null, 1, "a", []]]) expect(fitBoard(raw, job(), own)).toBeNull();
  });
  const at4 = (over: Partial<OtherJob>, j = job()) => fitBoard(seven((n) => (n === 4 ? over : { body: `${long(8)} We are number ${n}.` })), j, own)!;
  const body = (say: string) => ({ body: `${long(8)} ${say}` });
  it("are dropped when they repeat another", () => {
    expect(at4({ company: "PELLOWICK  rooms 1", ...body("Other words.") })).toHaveLength(6);
    expect(at4(body("We are number 2."))).toHaveLength(6);
  });
  it("are dropped when they say who of an age, a sex or an origin is wanted", () => {
    for (const say of [
      "You are 25 to 35 years old.", "You are aged under 30.", "You must be under 40 years old.", "Applicants aged 18 to 30.", "We want a young, dynamic team.", "Ideal for young professionals.", "She will report to the manager.", "He or she must drive.", "He/she has a licence.", "Female applicants preferred.",
      "We want a man for this job.", "We are looking for women to join us.", "Men only.", "This would suit a lady with a car.", "Male candidates welcome.", "Only British citizens.", "You are a native speaker.", "English is your mother tongue.", "State your nationality.", "Tell us your country of birth.",
    ]) expect(at4(body(say)), say).toHaveLength(6);
    expect(at4({ title: "Female carer", ...body("x.") })).toHaveLength(6);
  });
  it("are kept when such words are about the work", () => {
    for (const say of [
      "You look after children aged 3 to 5.", "We have been here for 25 years.", "We are a national company with 30 people.", "You manage a handyman.", "You support women before and after birth.", "You sell men's suits.", "You fit ladies’ shoes.", "You must be 18 or over.", "Applicants must be at least 18 years old.", "You are over 21 years old.", "Minimum age 18.", "18+ only.",
      "You help older people at home.", "You run a group for young people.", "You advise citizens on housing.", "You ask how he or she slept.", "We hire out men's formal wear.", "You coach the women's team.", "You care for residents aged 70 to 95.", "Between 20 and 40 guests a night.",
    ]) expect(at4(body(say)), say).toHaveLength(7);
    expect(at4({ title: "Women's health nurse", ...body("x.") })).toHaveLength(7);
  });
  it("are kept in other languages, whose words can look like English ones", () => {
    for (const say of [
      "Vi er et lite firma, men vi har store planer. Her får du en trygg jobb og gode kolleger som hjelper deg. Du kan begynne når du vil, og vi gir deg opplæring.", "Wij zoeken een collega die van aanpakken weet. Her en der help je mee in de winkel. Je werkt in een klein team en krijgt een vast contract na een half jaar.",
      "Vi söker dig som vill arbeta med människor. Man lär sig mycket hos oss, men det tar tid. Du får en egen handledare och schema två veckor i förväg.", "Wir suchen Verstärkung für unser Team. Hier zählt, was man kann. Du bekommst 30 Tage Urlaub, feste Zeiten und einen Vertrag ohne Befristung. Wir freuen uns auf dich.",
    ]) expect(fitBoard(seven((n) => ({ body: `${say} ${say} Nummer ${n}.` })), job({ text: `${say} ${say}` }), own), say).toHaveLength(7);
    const german = fitBoard(seven((n) => ({ title: `Koch (m/w/d) ${n}`, body: `Wir suchen Koch (m/w/d) Nummer ${n}. ${"Du arbeitest in einem kleinen Team mit festen Zeiten. ".repeat(9)}` })), job(), own)!;
    expect(german.map((g) => g.title)).toEqual([1, 2, 3, 4, 5, 6, 7].map((n) => `Koch ${n}`));
    expect(JSON.stringify(german)).not.toMatch(/m\/w/);
  });
  it("may name a product the tested job or the search names, but no real company", () => {
    for (const [title, term, name] of [["Google Ads specialist", "ppc jobs", "Google Ads manager"], ["CRM administrator", "salesforce administrator", "Salesforce consultant"], ["Shopify developer", "", "Shopify theme developer"]] as const) {
      const j = job({ title }, { term });
      expect(at4({ title: name, ...body("x.") }, j), name).toHaveLength(7);
      expect(at4({ company: name.split(" ")[0]!, ...body("x.") }, j), name).toHaveLength(6);
      expect(at4({ title: "Netflix editor", ...body("x.") }, j)).toHaveLength(6);
      const bank = bankBoard(j, "a");
      expect(bank.filter((b) => b.title.toLowerCase().includes((term || title).toLowerCase().replace(/ jobs$/, ""))).length, title).toBeGreaterThanOrEqual(4);
      expect(bank.some((b) => b.title.includes(title)), title).toBe(true);
    }
  });
  it("are cut to within 30 percent of the tested post, at the end of a sentence, and stay put when read again", () => {
    const n = words(BODY);
    for (const j of [job(), job({ text: long(2) })]) {
      const kept = fitBoard(seven((n) => ({ body: `# The job at number ${n}\n${long(12)}\n\n# How to apply\n${long(12)}` })), j, own)!;
      expect(kept).toHaveLength(7);
      for (const k of kept) { expect(words(k.body)).toBeLessThanOrEqual(1.3 * words(j.text)); expect(k.body).toMatch(/\.$/); }
      expect(fitBoard(JSON.parse(JSON.stringify(kept)), j, own)).toEqual(kept);
    }
    for (const j of boardOf(subject()).jobs) expect(Math.abs(words(j.body) - n), j.title).toBeLessThanOrEqual(0.3 * n);
  });
  it("give way to the built-in ones when they can't be read", () => {
    for (const board of ["", "{", "null", "[]", JSON.stringify(seven().slice(0, 3))]) {
      const all = boardOf(subject({}, { board }));
      expect(all.written, board).toBe(false);
      expect(all.jobs, board).toEqual(bankBoard(job(), "ab12cd34"));
    }
  });
});

describe("the built-in posts", () => {
  it("are the same for the same seed, from different made-up companies, for any search", () => {
    expect(bankBoard(job(), "a")).toEqual(bankBoard(job(), "a"));
    expect(bankBoard(job(), "a")).not.toEqual(bankBoard(job(), "b"));
    for (const term of ["receptionist", "remote jobs", "senior accountant jobs in Leeds", "Amazon warehouse", "看護師", "x".repeat(300), "C++ developer", "jobs"]) for (let i = 0; i < 20; i++) {
      const jobs = bankBoard(job({}, { term }), `s${i}`);
      expect(jobs).toHaveLength(BOARD_OTHERS);
      expect(new Set(jobs.map((j) => j.company)).size).toBe(BOARD_OTHERS);
      expect(new Set(jobs.map((j) => j.title)).size).toBe(BOARD_OTHERS);
      for (const j of jobs) { expect(namesBrand(Object.values(j).join(" "), term), j.title).toBe(false); expect(namesBrand(`${j.company} ${j.place}`, ""), j.title).toBe(false); expect(j.title).not.toMatch(/\{|senior senior|jobs/i); expect(j.title.length).toBeLessThanOrEqual(80); }
      // Built-in posts keep the rules the written ones must.
      expect(fitBoard(jobs, job({}, { term }), own)).toHaveLength(BOARD_OTHERS);
    }
  });
  it("take their titles from the search", () => {
    const titles = bankBoard(job({ title: "Accountant" }, { term: "senior accountant jobs in Leeds" }), "a").map((j) => j.title);
    expect(titles.every((t) => t.includes("ccountant"))).toBe(true);
    expect(bankBoard(job({}, { term: "remote jobs" }), "a").every((j) => /dental receptionist/i.test(j.title))).toBe(true);
  });
  it("leave out a company of the tested one's name, and pay like the tested post's", () => {
    for (let i = 0; i < 10; i++) {
      expect(bankBoard(job({}, { company: "Velloway" }), `s${i}`).map((j) => j.company)).not.toContain("Velloway");
      for (const { pay } of bankBoard(job(), `s${i}`)) if (pay) expect(pay).toMatch(/^£\d\d,\d{3} a year$/);
      for (const { pay } of bankBoard(job({}, { pay: "12.50 € per hour" }), `s${i}`)) if (pay) expect(pay).toMatch(/^1\d\.\d\d € per hour$/);
          }
  });
  it("pay near what the tested post does, in its currency and for its period, whatever else it says", () => {
    const paid = (pay: string, fields: Record<string, string> = {}) => Array.from({ length: 12 }, (_, i) => bankBoard(job({}, { pay, ...fields }), `p${i}`)).flat().map((j) => j.pay).filter(Boolean);
    const amounts = (pay: string) => (pay.match(/\d[\d.,]*\d|\d/g) ?? []).map((t) => (/[.,]\d{3}$/.test(t) ? Number(t.replace(/[.,]/g, "")) : Number(t.replace(",", "."))));
    for (const [pay, like, from, to] of [
      ["£24,000 - £27,000 per annum DOE", /^£\d\d,\d{3} - £\d\d,\d{3} per annum$/, 24_000, 27_000],
      ["£12.50 per hour plus tips", /^£1\d\.\d\d per hour$/, 12.5, 12.5],
      ["€3.200 brutto/Monat", /^€[23]\.\d{3} brutto\/Monat$/, 3200, 3200],
      ["₹4,00,000 a year", /^₹\d,\d\d,\d{3} a year$/, 400_000, 400_000],
      ["Bonus of £500, then £28k–£32k a year", /^£\d\dk–£\d\dk a year$/, 28, 32],
      ["40 hours a week, 2 800 € par mois", /^[23] \d{3} € par mois$/, null, null],
    ] as const) {
      const all = paid(pay);
      expect(all.length, pay).toBeGreaterThan(30);
      for (const p of all) {
        expect(p, pay).toMatch(like);
        if (from) for (const n of amounts(p)) { expect(n, p).toBeGreaterThanOrEqual(from * 0.88); expect(n, p).toBeLessThanOrEqual(to * 1.14); }
      }
    }
    // No amount to go by: words, and never a figure or a currency.
    for (const [pay, like] of [["£24-27k DOE", /^£2\d-\d\dk$/], ["₹4-6 LPA", /^₹[45]-[567] LPA$/], ["$20-25", /^\$\d\d-\d\d$/], ["€3000-3500 brutto", /^€\d{4}-\d{4} brutto$/], ["£480 pw", /^£\d\d[05] pw$/], ["1.2-1.5 lakh per month", /^1\.[1-3]-1\.[4-7] lakh per month$/], ["R25,000", /^R\d\d,\d{3}$/], ["€2.400,- per maand", /^€2\.\d{3},- per maand$/], ["OTE £60,000 (basic £30,000)", /^£[23]\d,\d{3}$/]] as const) for (const p of paid(pay)) expect(p, pay).toMatch(like);
    for (const pay of ["£250 joining bonus, competitive salary", "", "Competitive", "Bonus from Larkfield Dental, call 0113 496 0000", "37.5 hours per week"]) for (const p of paid(pay, { place: "Leeds" })) expect(p, pay).toMatch(/^Pay [a-z ]+$/);
  });
  it("carry the tested post's job in two or three titles, so it isn't the only one of its kind", () => {
    const with_ = (title: string, term: string, want: string) => Array.from({ length: 12 }, (_, i) => bankBoard(job({ title }, { term }), `t${i}`).filter((j) => j.title.toLowerCase().includes(want.toLowerCase())).length);
    for (const [title, term, want] of [
      ["Dental receptionist", "receptionist", "Dental receptionist"], ["🦷 Senior dental receptionist, part-time (m/w/d) – £27,000 a year | Larkfield Dental", "receptionist", "Senior dental receptionist, part-time"],
      ["Larkfield Dental | Practice manager £30k", "receptionist", "Practice manager"],
    ] as const) for (const n of with_(title, term, want)) { expect(n, title).toBeGreaterThanOrEqual(2); expect(n, title).toBeLessThanOrEqual(3); }
    for (const j of bankBoard(job({ title: "🦷 Dental receptionist (m/w/d) – £27,000 | Larkfield Dental" }), "a")) expect(j.title).not.toMatch(/🦷|m\/w|£|\||Larkfield/);
    // The job is the search: every title is about it already.
    expect(with_("Receptionist", "receptionist", "receptionist").every((n) => n === 7)).toBe(true);
  });
  it("go by the cleaned job when nothing was searched for, on the list too", () => {
    const s = subject({ title: "Senior accountant (hybrid) – £50,000 🚀" }, { term: "" }), jobs = bankBoard(readJob(s), "a");
    expect(board(s).html).toContain("<h1 dir=\"auto\">Jobs for “Senior accountant”</h1>");
    expect(jobs.every((j) => j.title.includes("Senior accountant") && !/senior senior|lead senior|experienced senior/i.test(j.title))).toBe(true);
    expect(new Set(jobs.map((j) => j.title)).size).toBe(7);
  });
  it("say nothing of gender or income, and hold no markup", () => {
    const all = JSON.stringify(BANK);
    expect(all).not.toMatch(/\b(he|she|his|her|hers|him|man|woman|men|women|male|female|gender|income|salary|wages?)\b/i);
    expect(all).not.toMatch(/[<>]/);
  });
});
