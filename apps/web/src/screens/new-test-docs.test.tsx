// The New test forms for decks, proposals, one-pagers, job posts and press releases: what each asks for, why Start waits, what is sent,
// and what a Mac app must say before it plays them. Nothing here reaches the cloud.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DOCX, personas, PPTX, type Persona, type Setup } from "@climbos/engine";
import { templatesFor } from "@/lib/templates";
import { refuseFile, TYPE_GROUPS } from "@/lib/test-types";
import { blank, draft, type Draft, type DraftFile, type DraftSubject } from "./app";
import { DeckForm, docWhy, JobForm, PaperForm } from "./new-test-docs";
import { EmailForm, subjectWhy } from "./new-test-email";
import { againOf, macPlays, macSays, macUnheard, pickType, subjectStart } from "./new-test-types";
import { retestArgs } from "./problems";

vi.mock("server-only", () => ({}));
const { startInput } = await import("@/server/tests");

type Full = Draft & { subject: DraftSubject };
type Four = "deck" | "proposal" | "onePager" | "jobPost";
const PDF = "application/pdf", ALL = ["deck", "proposal", "onePager", "pressRelease", "jobPost"] as const;
const file = (over: Partial<DraftFile> = {}): DraftFile => ({ key: "f1", name: "larkfield.pdf", mime: PDF, size: 2048, progress: 1, id: "asset1", ...over });
const slides = file({ name: "larkfield.pptx", mime: PPTX }), word = file({ name: "larkfield.docx", mime: DOCX });
const make = (type: Four | "pressRelease", part: Partial<DraftSubject> = {}, more: Partial<Draft> = {}): Full => ({ ...pickType(blank(), type), address: "larkfield.example", subject: { type, title: "", text: "", files: [], fields: {}, ...part }, ...more }) as Full;
const job = (part: Partial<DraftSubject> = {}, fields: Record<string, string> = {}) => make("jobPost", { title: "Baker", text: "Bake bread.", ...part, fields: { company: "Larkfield Bakery", ...fields } });
const FORMS = { deck: DeckForm, proposal: PaperForm, onePager: PaperForm, jobPost: JobForm };
const nothing = { set: () => {}, add: () => {}, remove: () => {} };
const form = (d: Full, more: object = {}) => { const Form = FORMS[d.type as Four]; return renderToStaticMarkup(<Form d={d} {...nothing} {...more} />); };
const labels = (out: string, ...all: string[]) => { for (const l of all) expect(out, l).toContain(`aria-label="${l}"`); };
const NO_DESIGN = "People will see its words and pictures without the design. For the real look, export a PDF.";
const LONG = "people see only the first 30.";
beforeEach(() => { draft.now = blank(); });

describe("the type picker", () => {
  test("offers all five under Documents", () => {
    expect(TYPE_GROUPS.find((g) => g.title === "Documents")?.types.map((t) => t.id)).toEqual([...ALL]);
  });
});

describe("the deck form", () => {
  test("asks for one file, its name, who sends it and the website", () => {
    const out = form(make("deck"));
    labels(out, "Start from a template", "The deck", "Name of this deck", "Who sends it", "Which website is this for?", "Quick check");
    expect(out).toContain("one-page answer, for a few dollars");
    expect(out).toContain("One PDF or PowerPoint file, up to 25 MB. People see the first 30 slides.");
    expect(form(make("proposal"))).toContain("One PDF or Word file, up to 25 MB. People see the first 30 pages.");
    expect(out).toContain("As the reader would know them, such as your company’s name.");
    expect(out).toContain("Choose a file");
    expect(out).not.toContain(NO_DESIGN);
  });
  test("a PowerPoint file, and only that, says its design is left out", () => {
    expect(form(make("deck", { files: [slides] }))).toContain(NO_DESIGN);
    expect(form(make("deck", { files: [file()] }))).not.toContain(NO_DESIGN);
    expect(form(make("deck", { files: [{ ...slides, refused: true, error: "No" }] }))).not.toContain(NO_DESIGN);
  });
  test("says before the start that only the first 30 slides are shown", () => {
    expect(form(make("deck", { files: [file()] }))).toContain(`If it has more than 30 slides, ${LONG}`);
    expect(form(make("deck"))).not.toContain(LONG);
  });
  test("why Start waits, one thing at a time", () => {
    const steps: [Partial<DraftSubject>, Partial<Draft>, string | null][] = [
      [{}, {}, "Upload the deck as a PDF or a PowerPoint file."],
      [{ files: [file({ refused: true, error: "No" })] }, {}, "Remove the files that can’t be used."],
      [{ files: [file({ error: "Lost", id: undefined })] }, {}, "Try the failed uploads again, or remove them."],
      [{ files: [file(), file({ key: "f2" })] }, {}, "A document test takes one file."],
      [{ files: [word] }, {}, "A Deck test can show one PDF or PowerPoint file (.pptx). Upload one of those instead."],
      [{ files: [file({ id: undefined })] }, { address: "" }, "Type a name for this deck."],
      [{ files: [file({ id: undefined })], title: "Larkfield" }, { address: "" }, "Type the website this is for."],
      [{ files: [file({ id: undefined })], title: "Larkfield" }, {}, "Wait for the files to finish uploading."],
      [{ files: [file()], title: "Larkfield" }, {}, null],
    ];
    for (const [part, more, why] of steps) { const d = make("deck", part, more); expect(docWhy(d)).toBe(why); expect(subjectWhy(d)).toBe(why); }
    expect(docWhy({ ...blank(), type: "website" })).toBeNull();
  });
});

describe("files refused before they upload", () => {
  const refuse = (name: string, type: Four, count = 0, mime = "") => refuseFile({ name, size: 9, type: mime }, count, type);
  test("older formats and those with macros say what to save instead", () => {
    for (const end of ["ppt", "doc", "pptm", "docm", "key", "pages", "odp", "KEY"]) for (const type of ["deck", "proposal", "onePager"] as const) expect(refuse(`Plan.${end}`, type)).toBe(`Plan.${end} can’t be read here. Save it as a PDF, or as .pptx or .docx.`);
  });
  test("a second file is refused", () => {
    for (const type of ["deck", "proposal", "onePager"] as const) expect(refuse("b.pdf", type, 1, PDF)).toBe("A document test takes one file. Remove the other one first.");
  });
  test("each takes only what it can show, up to 25 MB", () => {
    expect([refuse("a.pptx", "deck"), refuse("a.pdf", "deck", 0, PDF), refuse("a.docx", "proposal"), refuse("a.docx", "onePager"), refuse("a.png", "onePager", 0, "image/png")]).toEqual([null, null, null, null, null]);
    expect(refuse("a.docx", "deck")).toBe("A Deck test can show one PDF or PowerPoint file (.pptx). Upload one of those instead.");
    expect(refuse("a.pptx", "proposal")).toContain("A Proposal test can show");
    expect(refuse("a.png", "proposal", 0, "image/png")).toContain("A Proposal test can show");
    expect(refuseFile({ name: "a.pdf", size: 26 * 1024 * 1024, type: PDF }, 0, "deck")).toBe("a.pdf is over 25 MB. Files can be 25 MB at most.");
    expect(refuseFile({ name: "Plan.key", size: 9, type: "" }, 0, "page")).not.toContain("can’t be read here");
  });
});

describe("the proposal and one-pager forms", () => {
  test("a proposal takes a file or text, and has no kind, points or half minute", () => {
    const out = form(make("proposal"));
    labels(out, "Start from a template", "How you add it", "File", "Name", "Who sends it", "Which website is this for?", "Quick check");
    expect(out).toContain(">Upload a file<");
    expect(out).toContain(">Paste the text<");
    for (const not of ["What should people remember?", "half a minute", "What kind of document"]) expect(out).not.toContain(not);
  });
  test("a one-pager asks what kind it is first, and what should stick", () => {
    const out = form(make("onePager"));
    labels(out, "What kind of document it is", "How you add it", "Name", "Who sends it", "What should people remember?", "Which website is this for?", "Quick check");
    expect(out).toContain("one-page answer, for a dollar or two");
    for (const t of ["One-pager", "Case study", "Lead magnet"]) expect(out).toContain(`>${t}</button>`);
    expect(out).toContain("Each reader gets about half a minute.");
    // A case study and a lead magnet have no clock.
    for (const kind of ["caseStudy", "leadMagnet"]) { const long = form(make("onePager", { fields: { form: kind } })); expect(long).toContain("Readers take as long as it holds them."); expect(long).not.toContain("half a minute"); }
    expect(out).toContain("Readers are never told. The report shows who remembered what.");
    expect(out.indexOf("What kind of document it is")).toBeLessThan(out.indexOf("How you add it"));
    expect(form(make("onePager", { fields: { points: "One\n- Two" } }))).toContain("2 of 3");
  });
  test("pasting shows the text box; only a Word file says its design is left out", () => {
    const text = form(make("proposal", { fields: { from: "text" }, text: "# Offer\nWords" }));
    labels(text, "The text");
    expect(text).toContain("Start a line with # for a heading.");
    expect(text).not.toContain('aria-label="File"');
    expect(form(make("proposal", { files: [word] }))).toContain(NO_DESIGN);
    expect(form(make("proposal", { files: [file()] }))).not.toContain(NO_DESIGN);
  });
  test("says before the start that only the first 30 pages are shown, with the count for pasted text", () => {
    expect(form(make("proposal", { files: [word] }))).toContain(`If it has more than 30 pages, ${LONG}`);
    const pages = Array.from({ length: 34 }, (_, n) => `# Part ${n}\n${"word ".repeat(400)}`).join("\n\n"), out = form(make("proposal", { fields: { from: "text" }, text: pages }));
    expect(out).toMatch(/It has \d+ pages\. People see only the first 30\./);
    expect(form(make("proposal", { fields: { from: "text" }, text: "Short" }))).not.toContain("first 30");
    expect(form(make("onePager", { files: [file({ name: "a.png", mime: "image/png" })] }))).not.toContain("first 30");
  });
  test("why Start waits", () => {
    expect(docWhy(make("proposal"))).toBe("Add a file or paste the text.");
    expect(docWhy(make("proposal", { fields: { from: "text" }, text: " \u200b " }))).toBe("Add a file or paste the text.");
    // The one put aside is kept in the form and doesn't count.
    const both = make("proposal", { title: "Offer", files: [file()], text: "Words", fields: { from: "text" } });
    expect(docWhy(both)).toBeNull();
    expect(subjectStart(both).subject).toMatchObject({ text: "Words", files: [] });
    const other = make("proposal", { ...both.subject, fields: { from: "file" } });
    expect(subjectStart(other).subject.files).toEqual(["asset1"]);
    expect(subjectStart(other).subject).not.toHaveProperty("text");
    expect(docWhy(make("onePager", { title: "A", files: [file()], fields: { points: "1\n2\n3\n4" } }))).toBe("Give up to three things to remember, each in one line.");
    expect(docWhy(make("onePager", { files: [file()] }))).toBe("Type a name for this one-pager.");
  });
});

describe("the job post form", () => {
  test("asks what a job site shows, and who should apply", () => {
    const out = form(job({}, { wanted: "Bakers" }));
    labels(out, "Start from a template", "Job title", "Company", "Place", "Pay", "Where the work is", "Hours", "The post", "What people search for", "Who should apply?", "Which website is this for?", "Quick check");
    for (const t of ["On site", "Hybrid", "Remote", "Full-time", "Part-time", "Contract"]) expect(out).toContain(`>${t}</button>`);
    // Neither row says anything for the person before they choose.
    expect(out.match(/>Not said<\/button>/g)).toHaveLength(2);
    expect(out).toContain("As the post shows it. Leave it empty if the post shows none.");
    expect(out).toContain("Job seekers are never told. The report’s writer uses it to say whether the right people would apply.");
    expect(out).toContain("climbOS writes seven other posts for the same search so yours sits among them. That is one small charge when the test starts.");
    expect(out).toContain("in English only");
  });
  test("tested again, it says the earlier test's posts are used again, and what happens if they can't be", () => {
    const d = job({}, { boardOf: "r1" });
    expect(form(d)).toContain("The earlier test’s other posts are used again, at no charge.");
    expect(form(d)).toContain("If they can’t be, such as after a new search, climbOS writes seven others for one small charge.");
    expect(form(d)).not.toContain("so yours sits among them");
    const chat = form(d, { chat: true });
    expect(chat).toContain("The earlier test’s other posts are used again, at no charge.");
    expect(chat).toContain("If they can’t be, built-in ones stand around yours, in English only.");
    expect(chat).not.toContain("small charge");
  });
  test("with a chat app nothing is charged for the other posts, and they are in English only", () => {
    const out = form(job(), { chat: true });
    expect(out).not.toContain("small charge");
    expect(out).toContain("in English only");
  });
  test("the search follows the title until someone types their own", () => {
    const term = (d: Full) => form(d).match(/<input[^>]*aria-label="What people search for"[^>]*>/)![0];
    expect(term(job())).toContain('value="Baker"');
    expect(subjectStart(job()).subject.fields).toMatchObject({ term: "Baker" });
    expect(term(job({ title: "Night baker" }))).toContain('value="Night baker"');
    expect(term(job({ title: "Night baker" }, { term: "bakery jobs" }))).toContain('value="bakery jobs"');
    expect(term(job({}, { term: "" }))).toContain('value=""');
    expect(subjectStart(job({}, { term: " " })).subject.fields).not.toHaveProperty("term");
  });
  test("why Start waits", () => {
    const steps: [Full, string | null][] = [
      [make("jobPost"), "Type the job’s title."],
      [make("jobPost", { title: "Baker" }), "Paste the job post’s text."],
      [make("jobPost", { title: "Baker", text: "x".repeat(20_001) }), "The text is over 20,000 characters."],
      [make("jobPost", { title: "Baker", text: "Bake" }), "Type the company’s name."],
      [job({}, { wanted: "x".repeat(301) }), "Describe who should apply in 300 characters or fewer."],
      [{ ...job(), address: "" }, "Type the website this is for."],
      [job(), null],
    ];
    for (const [d, why] of steps) expect(docWhy(d)).toBe(why);
  });
});

describe("what is sent", () => {
  test("the server takes each of them as it is sent", () => {
    for (const d of [make("deck", { title: "Larkfield", files: [slides], fields: { sender: "Larkfield" } }), make("onePager", { title: "A", files: [file()], fields: { points: "Dry feet" } }), job({}, { place: "Leeds", pay: "£12", wanted: "Bakers" })]) {
      const sent = startInput.safeParse({ ...subjectStart(d), mode: "motivation" });
      expect(sent.success && sent.data.subject?.type).toBe(d.type);
    }
    expect(subjectStart(make("onePager", { title: "A", files: [file()] })).subject.fields).toEqual({ form: "onePager" });
    expect(subjectStart(make("deck", { title: "A", files: [file()], fields: { sender: " Larkfield ", points: "left over", from: "file" } })).subject.fields).toEqual({ sender: "Larkfield" });
    expect(subjectStart(job()).subject.fields).toEqual({ company: "Larkfield Bakery", term: "Baker" });
    expect(subjectStart(job({}, { where: "remote", hours: "part" })).subject.fields).toMatchObject({ where: "remote", hours: "part" });
  });
  test("what people should remember and who should apply go nowhere but the subject's fields", () => {
    for (const [d, name] of [[make("onePager", { title: "A", files: [file()], fields: { points: "SECRET" } }), "points"], [job({}, { wanted: "SECRET" }), "wanted"]] as const) {
      const { subject: { fields, ...subject }, ...rest } = subjectStart(d);
      expect(fields![name]).toBe("SECRET");
      expect(JSON.stringify([rest, subject, { ...fields, [name]: "" }])).not.toContain("SECRET");
    }
  });
});

describe("test again", () => {
  const setup = (subject: object) => ({ url: "https://scene.climbos.invalid/", mode: "motivation", task: "", subject }) as unknown as Setup;
  test("keeps what was typed and the file, and drops what climbOS added", () => {
    const again = againOf(setup({ type: "onePager", title: "A", files: [{ name: "a.pdf", mime: PDF, size: 9, asset: "as1" }], fields: { sender: "Larkfield", form: "caseStudy", points: "Dry feet", seed: "0a1b2c3d", brand: "larkfield.example" } }), "larkfield.example", "run-1");
    expect(again).toEqual({ address: "https://larkfield.example", type: "onePager", subject: { type: "onePager", title: "A", text: "", files: [{ key: "as1", id: "as1", name: "a.pdf", mime: PDF, size: 9, progress: 1 }], fields: { sender: "Larkfield", form: "caseStudy", points: "Dry feet", seed: "0a1b2c3d" } } });
  });
  test("a job post is met among the same other posts", () => {
    const fields = { company: "Larkfield Bakery", term: "baker", seed: "0a1b2c3d" }, s = setup({ type: "jobPost", title: "Baker", text: "Bake", files: [], fields: { ...fields, brand: "x.example", board: "[]", boardBy: "written" } });
    expect(againOf(s, "larkfield.example").subject!.fields).toEqual(fields);
    const again = againOf(s, "larkfield.example", "run-1");
    expect(again.subject!.fields).toEqual({ ...fields, boardOf: "run-1" });
    expect(subjectStart({ ...blank(), ...again } as Full).subject.fields).toMatchObject({ boardOf: "run-1", seed: "0a1b2c3d" });
  });
  test("a pasted proposal comes back as text", () => {
    const again = againOf(setup({ type: "proposal", title: "A", text: "Words", files: [], fields: {} }), "larkfield.example");
    expect(form({ ...blank(), ...again } as Full)).toContain('aria-label="The text"');
  });
});

describe("a press release", () => {
  const press = (part: Partial<DraftSubject> = {}) => make("pressRelease", part), out = () => renderToStaticMarkup(<EmailForm d={press()} {...nothing} />);
  test("uses the email form with its own words", () => {
    for (const t of ["Subject line", "The release", "Sent from"]) expect(out()).toContain(`>${t}<`);
    expect(out()).toContain("The email as you would send it to a journalist: an .eml or .html file, or pasted text.");
    expect(out()).toContain("Press release to journalists");
    expect(out()).not.toContain(">The email<");
    const news = renderToStaticMarkup(<EmailForm d={{ ...press(), type: "newsletter", subject: { ...press().subject, type: "newsletter" } }} {...nothing} />);
    expect(news).toContain(">The email<");
    expect(news).toContain("DKIM and List-Unsubscribe");
  });
  test("says why it waits as other emails do", () => { expect(subjectWhy(press())).toBe("Add the subject line."); });
});

describe("what the Mac app must say", () => {
  const deaf: Persona = { ...personas[0]!, id: "b1", need: "screenReader" }, LINE = "Update the climbOS app to play people who use a screen reader here.";
  test("documents need its word for documents, whatever else it plays", () => {
    const old = { version: "1.7.4", pages: true, emails: true, ads: true, social: true, confirm: true, panels: true };
    for (const type of ALL) { expect(macPlays(type, old), type).toBe(false); expect(macPlays(type, { docs: true }), type).toBe(true); expect(macPlays(type, null), type).toBe(false); }
    for (const type of ["website", "page", "newsletter", "searchAd", "socialAd"] as const) expect(macPlays(type, old), type).toBe(true);
    expect(macPlays("socialAd", { docs: true })).toBe(false);
  });
  test("people who use a screen reader need its word too, and nobody else does", () => {
    expect(macUnheard({ version: "1.7.4" }, [personas[0]!, deaf])).toBe(LINE);
    expect(macUnheard(null, [deaf])).toBe(LINE);
    expect(macUnheard({ screenReader: true }, [deaf])).toBeNull();
    expect(macUnheard({ version: "1.7.4" }, personas.filter((p) => p.need !== "screenReader"))).toBeNull();
  });
  test("a start and a retest pass on what it said", () => {
    expect(macSays({ docs: true, screenReader: true, social: true })).toEqual({ macPages: false, macEmails: false, macAds: false, macSocial: true, macDocs: true, macScreenReader: true });
    expect(macSays({ version: "1.7.4", pages: true })).toMatchObject({ macPages: true, macDocs: false, macScreenReader: false });
    expect(retestArgs({ team: "t1" as never, uuid: "r1", finding: "F1", chat: null, info: { docs: true, screenReader: true } })).toMatchObject({ macDocs: true, macScreenReader: true });
  });
});

test("templates are offered in each form, and no form uses the browser's own controls or names the Mac app", () => {
  const all = { deck: ["Sales deck to a buyer", "Pitch deck", "Quick deck check"], proposal: ["Proposal to a buying committee", "Quote to a small business"], onePager: ["One-pager skim", "Case study", "Lead magnet"], jobPost: ["Job post"] };
  for (const [type, titles] of Object.entries(all) as [Four, string[]][]) {
    expect(templatesFor(type).map((t) => t.title)).toEqual(titles);
    const out = form(make(type, type === "jobPost" ? {} : { files: [file()] }));
    for (const t of titles) expect(out).toContain(t);
    expect(out, type).not.toMatch(/<select|\stitle="|\bMac\b/);
  }
});
