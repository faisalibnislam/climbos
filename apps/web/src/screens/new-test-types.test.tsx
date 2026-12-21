// The type of test on the New test page, the Page form, and the words a report uses for each type. Nothing here reaches the cloud.
import { describe, expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Setup } from "@climbos/engine";
import { reportTabs, rowLook, RunHost, useRunHost } from "@/lib/test-types";
import type { Run } from "@climbos/engine";
import { blank, type Draft, type DraftSubject } from "./app";
import { againOf, PageForm, pageWhy, pickType, refuseFile, subjectStart, TypePicker } from "./new-test-types";

const html = (node: React.ReactElement) => renderToStaticMarkup(node);
const page = (part: Partial<DraftSubject> = {}): Draft & { subject: DraftSubject } => ({ ...pickType(blank(), "page"), address: "https://shop.com", subject: { type: "page", title: "", text: "", files: [], ...part } });
const file = (over: Partial<DraftSubject["files"][number]> = {}) => ({ key: "k1", name: "brief.pdf", mime: "application/pdf", size: 2048, progress: 1, id: "asset1", ...over });
const setup = (over: Partial<Setup> = {}) => ({ url: "https://shop.com/", mode: "motivation", task: "", devices: "mixed", personas: [], signedIn: false, spendLimit: 5, ...over }) as unknown as Setup;

describe("the type picker", () => {
  test("lists Website and Page, with the one in use checked", () => {
    const out = html(<TypePicker value="page" onChange={() => {}} />);
    expect(out).toContain(">Website<");
    expect(out).toContain(">Page<");
    expect(out).toMatch(/aria-checked="true"[^>]*>(?:(?!<button).)*>Page</);
  });

  test("choosing Page starts an empty page, and Website takes it away", () => {
    const d = pickType(blank(), "page");
    expect(d.subject).toEqual({ type: "page", title: "", text: "", files: [] });
    expect(pickType(d, "website").subject).toBeUndefined();
  });
});

describe("the Page form", () => {
  test("shows a paste box, a file drop with its limits, the brand's website and the quick check switch", () => {
    const out = html(<PageForm d={page()} set={() => {}} add={() => {}} remove={() => {}} />);
    expect(out).toContain('aria-label="Paste the text"');
    expect(out).toContain("Choose files");
    expect(out).toContain("25 MB");
    expect(out).toContain("Which website is this for?");
    expect(out).toContain('aria-label="Quick check"');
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
    expect(pageWhy(page({ text: "Hi", files: [file({ id: undefined, error: "Files can be 25 MB at most." })] }))).toBe("Remove the files that didn’t upload.");
    expect(pageWhy({ ...page({ text: "Hi" }), address: "" })).toBe("Type the website this is for.");
  });

  test("refuses a file before it uploads, in plain words", () => {
    expect(refuseFile({ name: "big.pdf", size: 26 * 1024 * 1024, type: "application/pdf" }, 0, "page")).toBe("big.pdf is over 25 MB. Files can be 25 MB at most.");
    expect(refuseFile({ name: "notes.docx", size: 10, type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }, 0, "page")).toBe("A Page test can show PDFs, pictures and pasted text. Upload one of those instead.");
    expect(refuseFile({ name: "eleventh.png", size: 10, type: "image/png" }, 10, "page")).toBe("A test can have at most 10 files.");
    expect(refuseFile({ name: "ok.png", size: 10, type: "image/png" }, 9, "page")).toBeNull();
  });

  test("starts with the brand's website, the subject and the quick check", () => {
    const d = { ...page({ text: "  Spring menu  ", files: [file()] }), kind: "quick" as const };
    expect(subjectStart(d)).toEqual({ url: "https://shop.com", quick: true, subject: { type: "page", title: "brief.pdf", text: "Spring menu", files: ["asset1"] } });
    // A title typed by the person wins; pasted text alone is named by its first line.
    expect(subjectStart({ ...page({ title: " Menu ", text: "x" }) }).subject.title).toBe("Menu");
    expect(subjectStart(page({ text: "Spring menu\nSoups" })).subject.title).toBe("Spring menu");
  });

  test("testing again keeps the subject and the brand's website", () => {
    const s = setup({ url: "https://scene.climbos.invalid/", subject: { type: "page", title: "Menu", text: "Soups", files: [{ name: "a.pdf", mime: "application/pdf", size: 9, asset: "as1" }], fields: {} } });
    expect(againOf(s, "shop.com")).toEqual({ address: "https://shop.com", subject: { type: "page", title: "Menu", text: "Soups", files: [{ key: "as1", id: "as1", name: "a.pdf", mime: "application/pdf", size: 9, progress: 1 }] } });
    // An old test without a subject is a website test, as before.
    expect(againOf(setup(), "shop.com")).toEqual({ address: "https://shop.com/", subject: undefined });
  });
});

describe("report words", () => {
  test("a Page report has Readers and Checks; an old report keeps Visitors and Technical", () => {
    const pageRun = setup({ subject: { type: "page", title: "Menu", text: "Soups", files: [], fields: {} } });
    expect(reportTabs(pageRun).map((t) => t.title)).toEqual(["Overview", "Findings", "Readers", "Groups", "Checks", "Compare"]);
    expect(reportTabs(setup()).map((t) => t.title)).toEqual(["Overview", "Findings", "Visitors", "Groups", "Technical", "Compare"]);
    expect(reportTabs({ ...pageRun, quick: true }).map((t) => t.title)).toEqual(["Overview", "Readers"]);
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
});
