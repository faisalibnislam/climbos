// The type of test on the New test page, the Page form, and the words a report uses for each type. Nothing here reaches the cloud.
import { describe, expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Setup } from "@climbos/engine";
import { reportTabs, rowLook, RunHost, useRunHost, wordsOf, TYPE_TABS } from "@/lib/test-types";
import { Icon } from "@/ui/kit";
import { FileDrop } from "@/ui/file-drop";
import type { Run } from "@climbos/engine";
import { blank, type Draft, type DraftSubject } from "./app";
import { afterStart, againOf, fromLink, PageForm, pageOf, pageWhy, pickType, refuseFile, subjectStart, opened, TypeChooser } from "./new-test-types";

const html = (node: React.ReactElement) => renderToStaticMarkup(node);
const page = (part: Partial<DraftSubject> = {}): Draft & { subject: DraftSubject } => ({ ...pickType(blank(), "page"), address: "https://shop.com", subject: { type: "page", title: "", text: "", files: [], ...part } });
const file = (over: Partial<DraftSubject["files"][number]> = {}) => ({ key: "k1", name: "brief.pdf", mime: "application/pdf", size: 2048, progress: 1, id: "asset1", ...over });
const setup = (over: Partial<Setup> = {}) => ({ url: "https://shop.com/", mode: "motivation", task: "", devices: "mixed", personas: [], signedIn: false, spendLimit: 5, ...over }) as unknown as Setup;

/** Every tab of the list, one after another. */
const everyTab = (value: Parameters<typeof TypeChooser>[0]["value"]) => { const out = TYPE_TABS.map((g) => { opened.tab = g.title; return html(<TypeChooser value={value} onChange={() => {}} />); }).join(""); opened.tab = null; return out; };
describe("the type picker", () => {
  test("lists Website and Page, with the one in use checked", () => {
    const out = everyTab("page");
    expect(out).toContain(">Website<");
    expect(out).toContain(">Page<");
    expect(out).toMatch(/aria-checked="true"[^>]*>(?:(?!<button).)*>Page</);
  });

  test("choosing Page starts an empty page; Website keeps it for coming back", () => {
    const d = pickType(blank(), "page");
    expect(d.type).toBe("page");
    expect(d.subject).toEqual({ type: "page", title: "", text: "", files: [] });
    expect(pageOf(d)).toBe(d.subject);
    const typed = { ...d, subject: { ...d.subject!, text: "Hi" } }, site = pickType(typed, "website");
    expect(site.type).toBe("website");
    expect(pageOf(site)).toBeUndefined();
    expect(site.subject?.text).toBe("Hi");
    expect(pickType(site, "page").subject?.text).toBe("Hi");
    // An old draft with no type is a website test.
    expect(pageOf({ ...blank(), subject: d.subject })).toBeUndefined();
  });

  test("each type keeps its own draft while the person looks at another", () => {
    const typed = page({ text: "Hi", files: [file()] }), news = pickType(typed, "newsletter");
    expect(news.subject).toEqual({ type: "newsletter", title: "", text: "", files: [] });
    const email = { ...news, subject: { ...news.subject!, title: "Sale" } }, ad = pickType(pickType(email, "website"), "searchAd");
    expect(pickType(ad, "newsletter").subject).toEqual(email.subject);
    expect(pickType(pickType(ad, "website"), "page").subject).toEqual(typed.subject);
    // Starting one clears that one only: the others wait with their text and files, uploaded or on their way.
    const after = afterStart(ad);
    expect(after).toMatchObject({ type: "website", others: { page: typed.subject, newsletter: { title: "Sale" } } });
    expect(after.subject).toBeUndefined();
    expect(pickType(after, "page").subject).toEqual(typed.subject);
    expect(pickType(after, "searchAd").subject).toEqual({ type: "searchAd", title: "", text: "", files: [] });
    expect(pickType(afterStart(pickType(after, "newsletter")), "page").subject).toEqual(typed.subject);
    // A link to compare versions clears them all.
    expect(fromLink(ad, "https://a.com", "https://b.com").others).toBeUndefined();
    // Looking at Website and starting one keeps what was put aside.
    expect(afterStart(pickType(ad, "website")).others).toMatchObject({ page: { text: "Hi" }, newsletter: { title: "Sale" } });
  });

  test("a link to compare two versions opens the Website form, without a page left over", () => {
    const d = fromLink({ ...page({ text: "Hi" }) }, "https://live.com", "https://preview.live.com");
    expect(d).toMatchObject({ type: "website", kind: "versions", address: "https://live.com", other: "https://preview.live.com", more: [] });
    expect(d.subject).toBeUndefined();
  });

  test("after a page test the form goes back to Website, with that project's website kept", () => {
    const after = afterStart(page({ text: "Hi" }));
    expect(after).toMatchObject({ type: "website", address: "https://shop.com", task: "", repeat: "once" });
    expect(after.subject).toBeUndefined();
    // After a website test the address empties as before, and a page put aside stays.
    const site = afterStart({ ...pickType(page({ text: "Kept" }), "website"), address: "https://a.com" });
    expect(site.address).toBe("");
    expect(site.subject?.text).toBe("Kept");
  });
});

test("an ad put aside keeps its landing page choice while another type is started, and its own start clears it", () => {
  const ad = { ...pickType(blank(), "searchAd"), landing: true };
  expect(afterStart(pickType(ad, "page")).landing).toBe(true);
  expect(afterStart(ad).landing).toBeUndefined();
});

describe("the Page form", () => {
  test("shows a paste box, a file drop with its limits, and no website or quick check: those come later", () => {
    const out = html(<PageForm d={page()} set={() => {}} add={() => {}} remove={() => {}} />);
    expect(out).toContain('aria-label="Paste the text"');
    expect(out).toContain("Choose files");
    expect(out).toContain("25 MB");
    for (const x of ["Which website is this for?", "Quick check"]) expect(out).not.toContain(x);
    // The file picker is the climbOS drop area: the browser's own file button never shows.
    expect(out).toMatch(/<input[^>]*type="file"[^>]*class="hidden"|<input[^>]*class="hidden"[^>]*type="file"/);
  });

  test("lists each file with its progress, and a way to remove it", () => {
    const out = html(<PageForm d={page({ files: [file({ key: "a", progress: 0.4, id: undefined }), file({ key: "b", name: "photo.png", mime: "image/png" })] })} set={() => {}} add={() => {}} remove={() => {}} />);
    expect(out).toContain("brief.pdf");
    expect(out).toContain('aria-label="Uploading brief.pdf"');
    expect(out).toContain('aria-label="Remove photo.png"');
  });

  test("can't start until there is text or a file, and waits for uploads", () => {
    expect(pageWhy(page())).toBe("Paste some text or add a file.");
    expect(pageWhy(page({ text: "   " }))).toBe("Paste some text or add a file.");
    expect(pageWhy(page({ text: "Our new prices" }))).toBeNull();
    expect(pageWhy(page({ files: [file()] }))).toBeNull();
    expect(pageWhy(page({ files: [file({ id: undefined, progress: 0.5 })] }))).toBe("Wait for the files to finish uploading.");
    expect(pageWhy(page({ text: "Hi", files: [file({ id: undefined, error: "Files can be 25 MB at most.", refused: true })] }))).toBe("Remove the files that can’t be used.");
    expect(pageWhy(page({ text: "Hi", files: [file({ id: undefined, error: "The upload didn’t finish. Try again." })] }))).toBe("Try the failed uploads again, or remove them.");
    expect(pageWhy({ ...page({ text: "Hi" }), address: "" })).toBeNull();
  });

  test("refuses a file before it uploads, in plain words", () => {
    expect(refuseFile({ name: "big.pdf", size: 26 * 1024 * 1024, type: "application/pdf" }, 0, "page")).toBe("big.pdf is over 25 MB. Files can be 25 MB at most.");
    expect(refuseFile({ name: "notes.docx", size: 10, type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }, 0, "page")).toBe("A Page test can show PDFs, pictures and pasted text. Upload one of those instead.");
    expect(refuseFile({ name: "eleventh.png", size: 10, type: "image/png" }, 10, "page")).toBe("A test can have at most 10 files.");
    expect(refuseFile({ name: "ok.png", size: 10, type: "image/png" }, 9, "page")).toBeNull();
  });

  test("starts with the brand's website, the subject and the quick check", () => {
    const d = { ...page({ text: "  Spring menu  ", files: [file()] }), kind: "quick" as const };
    expect(subjectStart(d)).toEqual({ url: "https://shop.com", quick: true, subject: { type: "page", title: "brief.pdf", text: "Spring menu", files: ["asset1"], fields: { named: "no" } } });
    // A title typed by the person wins; pasted text alone is named by its first line.
    expect(subjectStart({ ...page({ title: " Menu ", text: "x" }) }).subject).toEqual({ type: "page", title: "Menu", text: "x", files: [] });
    expect(subjectStart(page({ text: "Spring menu\nSoups" })).subject.title).toBe("Spring menu");
  });

  test("testing again keeps the subject and the brand's website", () => {
    const s = setup({ url: "https://scene.climbos.invalid/", subject: { type: "page", title: "Menu", text: "Soups", files: [{ name: "a.pdf", mime: "application/pdf", size: 9, asset: "as1" }], fields: {} } });
    expect(againOf(s, "shop.com")).toEqual({ address: "https://shop.com", project: "shop.com", type: "page", subject: { type: "page", title: "Menu", text: "Soups", files: [{ key: "as1", id: "as1", name: "a.pdf", mime: "application/pdf", size: 9, progress: 1 }] } });
    // A name climbOS gave stays out of the title box, or it would count as typed.
    expect(againOf(setup({ ...s, subject: { ...s.subject!, title: "a.pdf", fields: { named: "no" } } }), "shop.com").subject!.title).toBe("");
    // An old test without a subject is a website test, as before.
    expect(againOf(setup(), "shop.com")).toEqual({ address: "https://shop.com/", subject: undefined });
  });
});

describe("report words", () => {
  test("every report has the same tabs, and a quick check only two", () => {
    const pageRun = setup({ subject: { type: "page", title: "Menu", text: "Soups", files: [], fields: {} } });
    expect(reportTabs(pageRun).map((t) => t.title)).toEqual(["Summary", "Problems", "People", "Pages", "Grade", "Compare"]);
    expect(reportTabs(setup()).map((t) => t.title)).toEqual(["Summary", "Problems", "People", "Pages", "Grade", "Compare"]);
    expect(reportTabs({ ...pageRun, quick: true }).map((t) => t.title)).toEqual(["Summary", "People"]);
    // An email or an ad has one screen, which nobody calls pages.
    expect(reportTabs(setup({ subject: { type: "newsletter", title: "News", text: "x", files: [], fields: {} } })).map((t) => t.title)).toContain("Content");
  });

  test("report pages name the stored host, never the scene address a page plays on", () => {
    const Host = ({ run }: { run: Run }) => <>{useRunHost(run) ?? "none"}</>;
    const pageRun = { setup: setup({ url: "https://scene.climbos.invalid/", subject: { type: "page", title: "Menu", text: "Soups", files: [], fields: {} } }) } as Run;
    expect(html(<RunHost.Provider value="shop.com"><Host run={pageRun} /></RunHost.Provider>)).toBe("shop.com");
    expect(html(<Host run={pageRun} />)).toBe("none");
    expect(html(<Host run={{ setup: setup({ url: "https://www.shop.com/a" }) } as Run} />)).toBe("shop.com");
  });

  test("test rows show the type's icon, and a page's own title", () => {
    expect(rowLook({ subject: "page", title: "Spring menu" })).toEqual({ icon: "file-lines", type: "Page", title: "Spring menu" });
    expect(rowLook({ subject: null, title: null })).toEqual({ icon: "globe", type: null, title: null });
    // A type this version doesn't know yet still shows, under its own name.
    expect(rowLook({ subject: "deck", title: "Pitch" })).toMatchObject({ type: "Deck", title: "Pitch" });
  });

  test("report sentences use the type's own words: readers for a page, visitors for a website", () => {
    expect(wordsOf(setup())).toEqual({ one: "visitor", many: "visitors", One: "Visitor", Many: "Visitors" });
    expect(wordsOf(setup({ subject: { type: "page", title: "Menu", text: "x", files: [], fields: {} } }))).toEqual({ one: "reader", many: "readers", One: "Reader", Many: "Readers" });
  });
});

describe("the file list", () => {
  const row = { key: "a", size: 2048, progress: 1, done: true };
  test("pictures get the picture icon; a failed upload can be tried again", () => {
    const retried: string[] = [];
    const out = html(<FileDrop label="Files" accept={[]} limits="" onAdd={() => {}} onRemove={() => {}} onRetry={(k) => retried.push(k)}
      files={[{ ...row, name: "photo.png", mime: "image/png" }, { ...row, key: "b", name: "brief.pdf", mime: "application/pdf", done: false, error: "The upload didn’t finish. Try again.", retry: true }]} />);
    expect(out).toContain(html(<Icon name="image" size={14} className="shrink-0 text-fg-3" />));
    expect(out).toContain('aria-label="Try brief.pdf again"');
  });
});

describe("where a Page test may run", () => {
  test("this Mac and a chat app only when the Mac app says it plays pages, whatever its version", async () => {
    const { macPlaysPages, offersMac } = await import("./new-test-types");
    for (const no of [{ version: "1.7.1" }, { version: "9.0.0", pages: false }, {}, undefined, null]) expect(macPlaysPages(no)).toBe(false);
    expect(macPlaysPages({ version: "1.7.1", pages: true })).toBe(true);
    // A website test runs on any Mac app; a Page test only on one that plays pages. Still asking counts as no.
    expect(offersMac("website", { version: "1.6.0" })).toBe(true);
    expect(offersMac("page", { version: "1.7.1" })).toBe(false);
    expect(offersMac("page", undefined)).toBe(false);
    expect(offersMac("page", { version: "1.7.1", pages: true })).toBe(true);
  });
});

describe("Confirm findings on This Mac", () => {
  test("is offered only when the Mac app says it confirms findings; on climbOS servers always", async () => {
    const { macPlaysConfirm, offersConfirm } = await import("./new-test-types");
    for (const no of [{ version: "1.7.2", emails: true }, { confirm: false }, {}, undefined, null]) expect(macPlaysConfirm(no)).toBe(false);
    expect(macPlaysConfirm({ confirm: true })).toBe(true);
    expect(offersConfirm(true, { version: "1.7.2", emails: true })).toBe(false);
    expect(offersConfirm(true, undefined)).toBe(false);
    expect(offersConfirm(true, { confirm: true })).toBe(true);
    expect(offersConfirm(false, { version: "1.7.2" })).toBe(true);
    expect(offersConfirm(false, null)).toBe(true);
  });
});

describe("a Page test in the Mac app", () => {
  test("waits to start until the Mac app has said whether it plays pages", async () => {
    const { waitsForMac } = await import("./new-test-types");
    expect(waitsForMac("page", undefined)).toBe(true);
    for (const known of [null, {}, { version: "1.7.1" }, { pages: true }]) expect(waitsForMac("page", known)).toBe(false);
    expect(waitsForMac("website", undefined)).toBe(false);
  });
});

describe("the retest sheet", () => {
  test("tells the server whether this Mac app plays pages and emails", async () => {
    const { retestArgs } = await import("./problems");
    const base = { team: "t1" as never, uuid: "r1", finding: "F1" };
    expect(retestArgs({ ...base, chat: "Claude Desktop", info: { version: "1.7.1", pages: true } })).toEqual({ ...base, chat: "Claude Desktop", credit: false, macPages: true, macEmails: false, macAds: false, macSocial: false, macDocs: false, macScreenReader: false });
    expect(retestArgs({ ...base, chat: null, info: null })).toEqual({ ...base, chat: null, credit: true, macPages: false, macEmails: false, macAds: false, macSocial: false, macDocs: false, macScreenReader: false });
    expect(retestArgs({ ...base, chat: null, info: { version: "1.7.4", screenReader: true } })).toMatchObject({ macScreenReader: true });
    expect(retestArgs({ ...base, chat: "Claude Desktop", info: { pages: true, emails: true } })).toMatchObject({ macPages: true, macEmails: true });
    expect(retestArgs({ ...base, chat: "Claude Desktop", info: undefined }).macPages).toBe(false);
  });
});
