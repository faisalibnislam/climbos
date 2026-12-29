// New test without a website: where the test is saved, what fills the blanks of a mass email, how thorough it is, and exactly what a start is given.
import { costsOf } from "@/lib/costs";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { personas } from "@climbos/engine";

const KEY = "~k3f9a2m7q1xz";
const TEAM = vi.hoisted(() => ({ defaults: { spendLimit: 20_000_000, visitorCount: 10, parallel: 2 }, use: Object.fromEntries(["people", "visitors", "report", "prepare", "situations", "check"].map((k) => [k, "claude-haiku-5-5"])), models: false, pays: "credit" }));
Object.defineProperty(TEAM, "costs", { enumerable: true, get: () => costsOf(TEAM.use as never) });
const at = vi.hoisted(() => ({ q: "", names: undefined as unknown, unread: false, clicks: new Map<string, () => void>(), call: vi.fn(async (_fn: string, _args: unknown): Promise<unknown> => ({ uuid: "r1", status: "queued" })) }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), useSearchParams: () => new URLSearchParams(at.q), usePathname: () => "/app" }));
vi.mock("@/lib/call", async (original) => ({
  ...(await original<object>()), call: at.call, refresh: () => {},
  useData: (fn: string, args: unknown) => ({ data: args ? ({ "teams.get": TEAM, "credits.balance": { balance: 5_000_000 }, "projects.names": at.names } as Record<string, unknown>)[fn] : undefined, error: at.unread && fn === "projects.names" ? new Error("no") : undefined }),
  useAct: () => ({ busy: false, error: null, setError: () => {}, act: async (work: () => Promise<void>) => { try { await work(); } catch (e) { if (!/startTransition/.test(String(e))) throw e; } return true; } }),
}));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: "owner", me: { staff: false } }) }));
vi.mock("@/ui/kit", async (original) => {
  const kit = await original<typeof import("@/ui/kit")>();
  return { ...kit, Button: (p: React.ComponentProps<typeof kit.Button>) => { if (p.onClick && !p.disabled) at.clicks.set([p.children].flat().join(""), p.onClick as never); return <kit.Button {...p} />; } };
});
const { blank, draft } = await import("./app"), { opened, pickType } = await import("./new-test-types"), { NewTest } = await import("./new-test"), { BlanksCard, blanksOf, codesOf, fillsOf, pieces } = await import("./blanks-card"), { macFillsFiles } = await import("@/lib/mac-says");
type Draft = import("./app").Draft;
type DraftFile = import("./app").DraftFile;
type Subject = import("./app").DraftSubject;

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "’").replace(/&quot;/g, '"').replace(/\s+/g, " ");
const page = (step: 1 | 2 | 3, d: Draft) => { at.q = step === 1 ? "" : `step=${step}`; at.clicks.clear(); draft.now = d; try { return renderToStaticMarkup(<NewTest />); } finally { at.q = ""; } };
const LETTER = "Dear [Full Name],\n\nI would like to work at [Company Name] as a [Position].\n\nSam";
const cold = (part: Partial<Subject> = {}, more: Partial<Draft> = {}) => { const d = pickType(blank(), "coldEmail"); return { ...d, ...more, subject: { ...d.subject!, title: "Applying for a role", text: LETTER, fields: { fromAddress: "sam@mail.com" }, ...part } } as Draft; };
const started = async (d: Draft) => { page(3, d); at.call.mockClear(); at.clicks.get("Start test")?.(); await new Promise((r) => setTimeout(r, 0)); return at.call.mock.calls.find(([fn]) => fn === "tests.start")?.[1] as Record<string, unknown> | undefined; };
beforeEach(() => { Object.assign(at, { q: "", unread: false, names: { names: [{ host: KEY, name: "Job search" }], last: { any: "shop.com", types: [{ type: "coldEmail", host: KEY }] } } }); });

describe("where it is saved", () => {
  test("an email asks for no website, says its project by name and never shows the key", () => {
    const all = [1, 2, 3].map((n) => page(n as 1, cold())).join("");
    expect(text(page(1, cold()))).toContain("Saved in Job search");
    expect(all).not.toContain("Which website is this for?");
    expect(all).not.toContain("Type the website");
    expect(all).not.toContain(KEY);
    expect(text(page(3, cold()))).toMatch(/Saved in ?\s*Job search/);
  });
  test("starts with the project and no address", async () => {
    expect(await started(cold())).toMatchObject({ url: "", project: KEY });
    expect(await started(cold({}, { project: "Wedding", address: "https://shop.com" }))).toMatchObject({ url: "", project: "Wedding" });
  });
  test("waits while the projects load, and starts all the same when they can't be read", async () => {
    at.names = undefined;
    expect(text(page(1, cold()))).toContain("Loading your projects");
    expect(await started(cold())).toBeUndefined();
    at.unread = true;
    expect(await started(cold())).toMatchObject({ project: "My tests" });
  });
  test("a website test has no such line: its address is its project", async () => {
    const d = { ...blank(), address: "larkfield.example" };
    expect(text(page(1, d))).not.toContain("Saved in");
    const sent = await started(d);
    expect(sent).toMatchObject({ url: "larkfield.example" });
    expect(sent).not.toHaveProperty("project");
  });
});
describe("the blanks of a mass email", () => {
  const people = personas.slice(0, 2);
  test("each is shown with what fills it, and the person's own has a box", () => {
    const out = text(page(1, cold()));
    expect(out).toContain("3 blanks found");
    for (const x of ["each reader’s full name", "a made-up company each reader works for"]) expect(out).toContain(x);
    expect(page(1, cold())).toContain('aria-label="What to put for [Position]"');
    expect(text(page(1, cold({ text: "Hello there" })))).not.toContain("found");
  });
  test("off, readers see them as they are", async () => {
    const d = cold({}, { blanks: { off: true, all: { "[Position]": "designer" } } });
    expect(text(page(1, d))).toContain("Readers see the blanks as they are");
    expect(await started(d)).toMatchObject({ fills: { off: true } });
  });
  test("a text of one's own goes along; nothing does when nothing was said", async () => {
    expect((await started(cold({}, { blanks: { all: { "[Position]": " designer ", "[Gone]": "x" } } })))!.fills).toEqual({ all: { "[Position]": "designer" } });
    expect(await started(cold())).not.toHaveProperty("fills");
  });
  test("a type that nobody sends to one person has none", () => {
    const d = pickType(blank(), "socialPost");
    expect(blanksOf({ ...d.subject!, text: "Hello {{first_name}}" })).toEqual([]);
    expect(fillsOf(d)).toBeUndefined();
  });
  test("the preview marks what was filled in, and what is still to be written", () => {
    const got = pieces(LETTER, "coldEmail", people[0]!, {});
    expect(got.filter((x) => x.mark).map((x) => x.mark)).toEqual(["filled", "filled", "later"]);
    expect(got.find((x) => x.mark === "filled")!.text).toBe(people[0]!.name);
    expect(got.map((x) => x.text).join("")).not.toMatch(/\[/);
    expect(pieces(LETTER, "coldEmail", people[1]!, { "[Position]": "designer" }).filter((x) => x.mark === "filled").map((x) => x.text)).toContain("designer");
  });
  test("an HTML email is read as people see it", () => {
    const s = { ...cold().subject!, text: "<style>.a{color:red}</style><p>Hi {{first_name}},</p><p>Bye</p>" };
    expect(blanksOf(s).map((b) => b.raw)).toEqual(["{{first_name}}"]);
    expect(text(page(1, cold({ text: s.text })))).toContain("1 blank found");
  });
});
describe("blanks that are the writer's", () => {
  const card = (d: Draft) => renderToStaticMarkup(<BlanksCard d={d} set={() => {}} people={personas.slice(0, 2)} />), of = (type: "cv" | "application", t: string, fields: Record<string, string> = {}) => { const d = pickType(blank(), type); return { ...d, subject: { ...d.subject!, text: t, fields: { ...d.subject!.fields, ...fields } } } as Draft; };
  test("a CV's are asked for, and no reader's name or company is offered", () => {
    const got = card(of("cv", "Curriculum vitae of [Name]\nBaker at [Company Name], 2015 to 2020", { from: "text" }));
    expect(text(got)).toContain("2 blanks found");
    expect(text(got)).toContain("These are about you, so type them.");
    expect(got.match(/Type yours, or it is made up/g)).toHaveLength(2);
    expect(text(got)).not.toMatch(/each reader’s full name|a made-up company/);
  });
  test("one mark that means the reader and the writer has a line for each", () => {
    const got = card(of("application", "Dear [Name],\n\nMy name is [Name].\n\nKind regards,\n[Name]", { form: "email", fromName: "" }));
    expect(text(got)).toContain("1 blank found");
    expect(text(got)).toContain("each reader’s full name");
    expect(got).toContain("Where it isn’t the reader’s: type the sender’s name");
  });
});
describe("the codes of an ad", () => {
  const ad = (type: "searchAd" | "socialAd", part: Partial<Subject>, more: Partial<Draft> = {}) => { const d = pickType(blank(), type); return { ...d, ...more, subject: { ...d.subject!, ...part } } as Draft; };
  const boots = (more: Partial<Draft> = {}) => ad("searchAd", { title: "boots", fields: { headlines: "{KeyWord:Walking Boots}\nFrom {CUSTOMIZER.price}\nDry feet", descriptions: "One.\nTwo.", finalUrl: "https://larkfield.example/" } }, more);
  test("each says what people see there, and only one nobody knows has to be typed", () => {
    const out = page(1, boots());
    expect(text(out)).toContain("2 codes found");
    expect(out).toMatch(/aria-label="What people see for \{KeyWord:Walking Boots\}"[^>]*placeholder="Walking Boots"|placeholder="Walking Boots"[^>]*aria-label="What people see for \{KeyWord:Walking Boots\}"/);
    expect(out).toContain('placeholder="Type what people see there"');
    expect(text(out)).not.toContain("Leave them blank");
  });
  test("what was typed goes along, also when an email's blanks were left as they are", () => {
    const blanks = { off: true, all: { "{CUSTOMIZER.price}": " £49 " } };
    expect(fillsOf(boots({ blanks }))).toEqual({ all: { "{CUSTOMIZER.price}": "£49" } });
    expect(fillsOf(boots())).toBeUndefined();
  });
  test("a social ad's other versions count too", () => {
    const d = ad("socialAd", { text: "Get {{product.name}}" });
    expect(codesOf({ ...d, versions: [{ ...d.subject!, text: "{{product.price}}" }] }).map((c) => c.shown)).toEqual(["this product", "the listed price"]);
  });
});
describe("templates", () => {
  const drawn = (d: Draft, open: boolean) => { opened.templates = open; try { return page(1, d); } finally { opened.templates = false; } };
  test("wait in one closed row under what is tested, so the box comes first", () => {
    const out = drawn(cold(), false);
    expect(out.indexOf('aria-label="Subject line"')).toBeLessThan(out.indexOf("Start from a template"));
    expect(out.indexOf("Start from a template")).toBeLessThan(out.indexOf("Saved in"));
    expect(out).not.toContain(">First cold email<");
  });
  test("open, they are those of the type, and the picked one is marked", () => {
    const news = pickType(blank(), "newsletter"), ad = pickType(blank(), "searchAd");
    for (const t of ["First cold email", "Follow-up email", "To small-business owners"]) expect(drawn(cold(), true)).toContain(`>${t}<`);
    for (const t of ["Monthly newsletter", "Sale or promotion", "Product update"]) { expect(drawn(news, true)).toContain(`>${t}<`); expect(drawn(cold(), true)).not.toContain(`>${t}<`); }
    for (const t of ["Local service", "Online shop", "Software for business", "Quick headline check"]) expect(drawn(ad, true)).toContain(`>${t}<`);
    expect(drawn({ ...news, template: "sale-newsletter" }, true)).toMatch(/aria-checked="true"[^>]*>(?:(?!<button).)*Sale or promotion/s);
    expect(text(drawn({ ...news, template: "sale-newsletter" }, false))).toContain("Chosen: Sale or promotion");
  });
  test("a website has none", () => { expect(drawn({ ...blank(), address: "shop.com" }, true)).not.toContain("Start from a template"); });
});
describe("how thorough, on the last step", () => {
  test("a full test or a quick check, but not where three people are too few", () => {
    expect(page(1, cold())).not.toContain("How thorough?");
    expect(page(3, cold())).toContain("How thorough?");
    for (const type of ["aiAnswer", "support"] as const) expect(page(3, pickType(blank(), type)), type).not.toContain("How thorough?");
    expect(page(3, { ...blank(), address: "shop.com" })).not.toContain("How thorough?");
  });
});
test("the second step is named after what people do, and says why these people", () => {
  expect(text(page(2, cold()))).toContain("Who reads it");
  expect(text(page(2, cold()))).toContain("Because they get emails with offers like this one.");
  expect(text(page(2, { ...cold(), set: "built-in" }))).not.toContain("Because they get emails");
  expect(text(page(2, { ...blank(), address: "shop.com" }))).toContain("Who goes");
});
describe("the blanks of a file", () => {
  const people = personas.slice(0, 2), DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const offer = (file: Partial<DraftFile>, more: Partial<Draft> = {}, part: Partial<Subject> = {}) => { const d = pickType(blank(), "proposal"); return { ...d, ...more, subject: { ...d.subject!, title: "Offer for [Client Name]", files: [{ key: "f", id: "a1", name: "a.docx", mime: DOCX, size: 9, progress: 1, ...file }], ...part } } as Draft; };
  const lines = ["Dear [Full Name], for {{company}}", "Led by our [Project] team"];
  test("those of a Word file are listed, filled in and previewed like pasted ones", async () => {
    const d = offer({ lines }), out = page(1, d);
    expect(text(out)).toContain("3 blanks found");
    expect(text(out)).toContain("Your file isn’t changed.");
    expect(out).toContain('aria-label="What to put for [Project]"');
    expect(blanksOf(d.subject).map((b) => b.raw)).toEqual(["[Full Name]", "{{company}}", "[Project]"]);
    expect(await started({ ...d, blanks: { all: { "[Project]": "harbour" } } })).toMatchObject({ fills: { all: { "[Project]": "harbour" } } });
    expect(await started({ ...d, blanks: { off: true, all: {} } })).toMatchObject({ fills: { off: true } });
    expect(JSON.stringify(await started(d))).not.toContain("Dear [Full");
    expect(pieces(lines[0]!, d.subject!.type, people[1]!, {}).map((x) => x.text).join("")).toContain(`Dear ${people[1]!.name}, for `);
  });
  test("a file that is still being read says so, and one without blanks says nothing", () => {
    expect(page(1, offer({ reading: true }))).toContain("Looking for blanks in the file");
    expect(text(page(1, offer({ lines: [] })))).not.toMatch(/blank/i);
  });
  test("a file only the test server can read says when they are found, and can still be left as it is", async () => {
    const d = offer({});
    expect(text(page(1, d))).toContain("Any blanks, such as [Name], are found when the test starts.");
    expect(await started({ ...d, blanks: { off: true, all: {} } })).toMatchObject({ fills: { off: true } });
    expect(await started(d)).not.toHaveProperty("fills");
  });
  test("a PDF's are listed and stay, also when some were said to be filled in", async () => {
    const pdf = { name: "a.pdf", mime: "application/pdf" }, d = offer({ ...pdf, lines }, { blanks: { all: { "[Project]": "harbour" } } }), out = page(1, d);
    expect(text(out)).toContain("3 blanks found");
    expect(text(out)).toContain("A PDF keeps these as they are. Add the Word file to fill them in.");
    expect(out).not.toContain("What to put for");
    expect(await started(d)).not.toHaveProperty("fills");
    expect(text(page(1, offer({ ...pdf, lines: null })))).toContain("A PDF keeps blanks such as [Name].");
    expect(text(page(1, offer({ ...pdf, lines: [] })))).not.toMatch(/blank/i);
  });
  test("a text that was put aside for the file doesn't count, and the other way round", () => {
    expect(blanksOf(offer({ lines: [] }, {}, { text: "Hi {{first_name}}" }).subject)).toEqual([]);
    expect(blanksOf(offer({ lines }, {}, { text: "Hi {{first_name}}", fields: { from: "text" } }).subject).map((b) => b.raw)).toEqual(["{{first_name}}"]);
  });
  test("an older climbOS app doesn't fill files in, and nothing says it does", () => {
    const card = (d: Draft, old: boolean) => text(renderToStaticMarkup(<BlanksCard d={d} set={() => {}} people={people} old={old} />));
    expect(card(offer({ lines }), true)).toContain("This climbOS app keeps these as they are.");
    expect(card(offer({ lines }), true)).not.toMatch(/Filled in/);
    expect(card(offer({}), true)).toContain("This climbOS app keeps blanks such as [Name].");
    expect(card(offer({ lines: [] }), true)).toBe("");
    // Pasted text was always filled in there.
    expect(card(offer({}, {}, { files: [], text: "Hi {{first_name}}" }), true)).toContain("Filled in for each reader");
    expect([macFillsFiles({ docs: true }), macFillsFiles({ docs: true, fileBlanks: true }), macFillsFiles(null)]).toEqual([false, true, false]);
  });
});
