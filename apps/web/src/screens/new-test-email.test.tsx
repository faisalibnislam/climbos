// The New test page for newsletters and cold emails: the form, why Start waits, what an .eml fills in, and where such a test may run. Nothing here reaches the cloud.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Setup } from "@climbos/engine";
import { refuseFile, typeLook, TYPE_TABS } from "@/lib/test-types";
import { mimeOf } from "@/lib/uploads";
import { blank, type Draft, type DraftSubject } from "./app";
import { againOf, macPlays, offersMac, pickType, subjectStart, opened, TypeChooser, waitsForMac } from "./new-test-types";
import { emailWhy, filled, filledLate, prefill, senderSite, SubjectForm, subjectWhy } from "./new-test-email";
import { draft } from "./app";
import { forTest } from "./visitors";
import { segmentTo } from "@/ui/kit";

const html = (node: React.ReactElement) => renderToStaticMarkup(node);
const email = (part: Partial<DraftSubject> = {}, type: "newsletter" | "coldEmail" = "newsletter"): Draft & { subject: DraftSubject } =>
  ({ ...pickType(blank(), type), address: "https://shop.com", subject: { type, title: "", text: "", files: [], fields: {}, ...part } }) as Draft & { subject: DraftSubject };
const file = (over: Partial<DraftSubject["files"][number]> = {}) => ({ key: "k1", name: "offer.eml", mime: "message/rfc822", size: 2048, progress: 1, id: "asset1", ...over });
const form = (d: Draft) => html(<SubjectForm d={d} set={() => {}} add={() => {}} remove={() => {}} />);
const signed = readFileSync(fileURLToPath(new URL("../../../../packages/email/test/fixtures/signed.eml", import.meta.url)));

/** Every tab of the list, one after another. */
const everyTab = (value: Parameters<typeof TypeChooser>[0]["value"]) => { const out = TYPE_TABS.map((g) => { opened.tab = g.title; return html(<TypeChooser value={value} onChange={() => {}} />); }).join(""); opened.tab = null; return out; };
describe("the type picker", () => {
  test("lists Website, Page, Newsletter and Cold email, each with its own icon", () => {
    const out = everyTab("website");
    for (const name of ["Website", "Page", "Newsletter", "Cold email"]) expect(out).toContain(`>${name}<`);
    expect(typeLook("newsletter")).toMatchObject({ title: "Newsletter", note: "Readers find it in their inbox", icon: "newspaper", shows: ".eml or .html files, or pasted text" });
    expect(typeLook("coldEmail")).toMatchObject({ title: "Cold email", note: "The people you target find it in a busy work inbox", icon: "paper-plane", shows: ".eml or .html files, or pasted text" });
  });

  test("choosing Newsletter shows the email form, not the page form", () => {
    const out = form(pickType({ ...blank(), address: "https://shop.com" }, "newsletter"));
    expect(out).toContain("The email");
    for (const label of ["Subject line", "Preview text", "From name", "From address", "Paste the email", "Link to the web version"]) expect(out).toContain(`aria-label="${label}"`);
    expect(out).toContain("Leave empty to use the email’s first words.");
    expect(out).toContain("An .eml file gives the most checks: its headers show DKIM and List-Unsubscribe.");
    // Text or HTML is picked on climbOS's own control; text comes first.
    expect(out).toMatch(/role="radiogroup" aria-label="What you paste"/);
    expect(out).toMatch(/aria-checked="true"[^>]*>Paste text</);
    expect(out).not.toContain('aria-label="Quick check"');
    expect(out).not.toContain('aria-label="Paste the text"');
    // Each field is named once: the visible name is for the eye, the field's own label for screen readers.
    expect(out).toContain('<span aria-hidden="true" class="text-ui font-medium">Subject line</span>');
    expect(out).not.toMatch(/<label[^>]*>(?:(?!<\/label>).)*<span(?![^>]*aria-hidden)[^>]*>Subject line</);
    // The Page form still shows for a page.
    expect(form(pickType({ ...blank(), address: "https://shop.com" }, "page"))).toContain('aria-label="Paste the text"');
  });
});

describe("why an email test can't start yet", () => {
  test("names the press release's address field as its form does", () => {
    const d = { ...pickType(blank(), "pressRelease"), subject: { type: "pressRelease" as const, title: "Larkfield opens", text: "", files: [], fields: { fromAddress: "news@shop" } } };
    expect(emailWhy(d)).toBe("Type the Sent from address as name@example.com.");
    expect(form(d)).toContain('aria-label="Sent from"');
  });
  test("names one missing thing at a time", () => {
    let d = email();
    expect(emailWhy(d)).toBe("Add the subject line.");
    d = email({ title: "Spring sale" });
    expect(emailWhy(d)).toBe("Type the address this email is sent from.");
    d = email({ title: "Spring sale", fields: { fromAddress: "news@shop" } });
    expect(emailWhy(d)).toBe("Type the From address as name@example.com.");
    d = email({ title: "Spring sale", fields: { fromAddress: "news@shop.com" } });
    expect(emailWhy(d)).toBe("Paste the email or add an .eml or .html file.");
    expect(emailWhy(email({ title: "Spring sale", fields: { fromAddress: "news@shop.com" }, text: "Hello" }))).toBeNull();
    expect(emailWhy(email({ title: "Spring sale", fields: { fromAddress: "news@shop.com" }, link: "shop.com/news/spring" }))).toBeNull();
    expect(emailWhy(email({ title: "Spring sale", fields: { fromAddress: "news@shop.com" }, files: [file()] }))).toBeNull();
    expect(emailWhy({ ...email({ title: "Spring sale", fields: { fromAddress: "news@shop.com" }, text: "Hello" }), address: "" })).toBeNull();
    // The same upload states as a page.
    const ready = { title: "Spring sale", fields: { fromAddress: "news@shop.com" } };
    expect(emailWhy(email({ ...ready, files: [file({ id: undefined, progress: 0.5 })] }))).toBe("Wait for the files to finish uploading.");
    expect(emailWhy(email({ ...ready, files: [file({ id: undefined, error: "x", refused: true })] }))).toBe("Remove the files that can’t be used.");
    expect(emailWhy(email({ ...ready, files: [file({ id: undefined, error: "The upload didn’t finish. Try again." })] }))).toBe("Try the failed uploads again, or remove them.");
    // One email: a file, a link and pasted text are each one, and any two are too many.
    const two = "Add one email: an .eml or .html file, pasted text or a link.";
    expect(emailWhy(email({ ...ready, files: [file()], link: "https://shop.com/news" }))).toBe(two);
    expect(emailWhy(email({ ...ready, text: "Hello", files: [file()] }))).toBe(two);
    expect(emailWhy(email({ ...ready, text: "Hello", link: "https://shop.com/news" }))).toBe(two);
    expect(emailWhy(email({ ...ready, link: "not a link" }))).toBe("Check the link to the web version.");
  });

  test("the New test page asks the email's question for an email and the page's for a page", () => {
    expect(subjectWhy(email())).toBe("Add the subject line.");
    expect(subjectWhy({ ...pickType(blank(), "page"), address: "https://shop.com" })).toBe("Paste some text or add a file.");
    expect(subjectWhy({ ...blank(), address: "https://shop.com" })).toBeNull();
  });
});

describe("an added .eml", () => {
  test("gives its subject line, sender and first words", async () => {
    expect(await prefill(new Uint8Array(signed))).toEqual({ title: "Signed offer", preview: "Signed offer html", fromName: "Shop", fromAddress: "shop@mail.example.com" });
    // Something that isn't an email gives nothing, and never throws.
    expect(await prefill(new Uint8Array(5 * 1024 * 1024 * 3))).toEqual({});
  });

  test("fills only what is still empty, and the website from the sender when that is empty too", async () => {
    const found = await prefill(new Uint8Array(signed));
    expect(filled(email({ fields: {} }).subject, found, "")).toEqual({
      subject: { type: "newsletter", title: "Signed offer", text: "", files: [], fields: { preview: "Signed offer html", fromName: "Shop", fromAddress: "shop@mail.example.com" } },
      address: "https://example.com",
    });
    const typed = email({ title: "My own subject", fields: { fromName: "Ann at Shop", preview: "" } }).subject;
    expect(filled(typed, found, "https://shop.com")).toEqual({
      subject: { ...typed, fields: { fromName: "Ann at Shop", preview: "Signed offer html", fromAddress: "shop@mail.example.com" } },
    });
  });

  test("read after the person switched types, it fills the email it belongs to and nothing on the form shown", () => {
    const eml = { name: "offer.eml", size: 2048 }, found = { title: "Signed offer", fromAddress: "shop@mail.example.com" }, d = { ...email({ files: [file({ id: undefined, progress: 0.2 })] }), address: "" };
    const here = filledLate(d, "newsletter", eml, found);
    // Who sends an email doesn't say which project the test belongs to. Only a whole campaign has one website, the sender's.
    expect(here).toMatchObject({ subject: { title: "Signed offer" } });
    expect(here).not.toHaveProperty("address");
    expect(filledLate({ ...d, campaign: { ad: "searchAd", limit: "" } }, "newsletter", eml, found)).toMatchObject({ address: "https://example.com" });
    // Website is shown: the email waits behind it, and the website's own address box stays as it is.
    const site = filledLate(pickType(d, "website"), "newsletter", eml, found)!;
    expect(site).toMatchObject({ subject: { type: "newsletter", title: "Signed offer" } });
    expect(site).not.toHaveProperty("address");
    // Another type is shown: its own subject isn't touched.
    const cold = pickType(d, "coldEmail"), aside = filledLate(cold, "newsletter", eml, found)!;
    expect(aside).toEqual({ others: { newsletter: { ...d.subject, title: "Signed offer", fields: { fromAddress: "shop@mail.example.com" } } } });
    expect(pickType({ ...cold, ...aside }, "newsletter").subject!.title).toBe("Signed offer");
    // Its file was taken away, or its test started: nothing is filled in.
    expect(filledLate({ ...d, subject: { ...d.subject, files: [] } }, "newsletter", eml, found)).toBeNull();
    expect(filledLate(blank(), "newsletter", eml, found)).toBeNull();
    expect(filledLate(d, "newsletter", eml, {})).toBeNull();
  });

  test("the website comes from the sender's own domain, without a mail subdomain", () => {
    expect(senderSite("shop@mail.example.com")).toBe("https://example.com");
    expect(senderSite("Ann@News.Shop.co.uk")).toBe("https://shop.co.uk");
    expect(senderSite("ann@shop.com")).toBe("https://shop.com");
    expect(senderSite("ann@")).toBe("");
  });
});

describe("email files", () => {
  test("an .eml without a type is still an email", () => {
    expect(mimeOf(new File(["x"], "a.eml", { type: "" }))).toBe("message/rfc822");
    expect(mimeOf(new File(["x"], "a.HTM", { type: "application/octet-stream" }))).toBe("text/html");
    expect(mimeOf(new File(["x"], "a.png", { type: "image/png" }))).toBe("image/png");
  });

  test("an email test takes one .eml or .html file, up to 10 MB", () => {
    expect(refuseFile({ name: "a.eml", size: 10, type: "" }, 0, "newsletter")).toBeNull();
    expect(refuseFile({ name: "a.html", size: 10, type: "text/html" }, 0, "coldEmail")).toBeNull();
    expect(refuseFile({ name: "a.pdf", size: 10, type: "application/pdf" }, 0, "newsletter")).toBe("A Newsletter test can show .eml or .html files, or pasted text. Upload one of those instead.");
    expect(refuseFile({ name: "a.png", size: 10, type: "image/png" }, 0, "coldEmail")).toBe("A Cold email test can show .eml or .html files, or pasted text. Upload one of those instead.");
    expect(refuseFile({ name: "b.eml", size: 10, type: "" }, 1, "newsletter")).toBe("An email test takes one file. Remove the other one first.");
    expect(refuseFile({ name: "big.eml", size: 11 * 1024 * 1024, type: "message/rfc822" }, 0, "newsletter")).toBe("big.eml is over 10 MB. An email can be 10 MB at most.");
  });
});

describe("starting an email test", () => {
  test("sends the subject line, the fields, the pasted text and the link", () => {
    const d = { ...email({ title: " Spring sale ", text: " <p>Hi</p> ", link: " https://shop.com/news ", fields: { fromName: " Shop ", fromAddress: " news@shop.com ", preview: "  ", format: "html" } }), kind: "quick" as const };
    expect(subjectStart(d)).toEqual({ url: "https://shop.com", quick: true, subject: { type: "newsletter", title: "Spring sale", text: "<p>Hi</p>", link: "https://shop.com/news", files: [], fields: { fromName: "Shop", fromAddress: "news@shop.com", format: "html" } } });
    // Text without a choice is text; nothing pasted sends no format.
    expect(subjectStart(email({ title: "A", text: "Hi" })).subject).toEqual({ type: "newsletter", title: "A", text: "Hi", files: [], fields: { format: "text" } });
    expect(subjectStart(email({ title: "A", files: [file()] })).subject).toEqual({ type: "newsletter", title: "A", files: ["asset1"], fields: {} });
  });

  test("testing again keeps the fields and the link, and leaves out pictures fetched from it", () => {
    const fields = { fromName: "Shop", fromAddress: "news@shop.com", preview: "Spring", format: "text", seed: "0a1b2c3d", brand: "shop.com" };
    const s = { url: "https://scene.climbos.invalid/", subject: { type: "newsletter", title: "Spring sale", files: [
      { name: "offer.eml", mime: "message/rfc822", size: 9, asset: "as1" },
      { name: "remote-1.png", mime: "image/png", size: 9, asset: "as2", source: "https://cdn.shop.com/a.png" },
    ], fields } } as unknown as Setup;
    expect(againOf(s, "shop.com")).toEqual({ address: "https://shop.com", project: "shop.com", type: "newsletter", subject: { type: "newsletter", title: "Spring sale", text: "", files: [{ key: "as1", id: "as1", name: "offer.eml", mime: "message/rfc822", size: 9, progress: 1 }], fields } });
    // A link's page was kept as a file when it started: testing again fetches the link anew instead.
    const linked = { ...s, subject: { ...s.subject!, link: "https://shop.com/news", files: [{ name: "news.html", mime: "text/html", size: 9, asset: "as3" }] } } as Setup;
    expect(againOf(linked, "shop.com").subject).toMatchObject({ link: "https://shop.com/news", files: [] });
  });
});

describe("where an email test may run", () => {
  test("this Mac and a chat app only when the Mac app says it plays emails", () => {
    expect(macPlays("coldEmail", { pages: true })).toBe(false);
    expect(macPlays("coldEmail", { emails: true })).toBe(true);
    expect(macPlays("newsletter", { version: "9.0.0" })).toBe(false);
    expect(macPlays("page", { emails: true })).toBe(false);
    expect(macPlays("page", { pages: true })).toBe(true);
    expect(macPlays("website", null)).toBe(true);
    expect(offersMac("newsletter", { emails: true })).toBe(true);
    expect(offersMac("newsletter", { pages: true })).toBe(false);
    expect(waitsForMac("coldEmail", undefined)).toBe(true);
    expect(waitsForMac("coldEmail", null)).toBe(false);
  });
});

describe("people written on the People page", () => {
  test("are a website's people even while an email test is being prepared; only a flow that names the type, for a new group, passes it", () => {
    const before = draft.now;
    try {
      draft.now = email({ title: "Spring sale" });
      expect(forTest(undefined, "new")).toEqual({});
      expect(forTest(undefined, "here")).toEqual({});
      // Adding people to a group that exists keeps that group's words.
      expect(forTest("newsletter", "here")).toEqual({});
      expect(forTest("website", "new")).toEqual({});
      expect(forTest("coldEmail", "new")).toEqual({ type: "coldEmail" });
    } finally { draft.now = before; }
  });
});

describe("the paste choice", () => {
  test("arrow keys wrap around, Home and End jump to the ends, other keys do nothing", () => {
    expect(segmentTo("ArrowRight", 1, 2)).toBe(0);
    expect(segmentTo("ArrowLeft", 0, 2)).toBe(1);
    expect(segmentTo("End", 0, 3)).toBe(2);
    expect(segmentTo("Home", 2, 3)).toBe(0);
    expect(segmentTo("Enter", 1, 3)).toBeNull();
  });
});

describe("templates on the email form", () => {
  test("a newsletter shows its four templates and a cold email four others", () => {
    const news = form(email());
    for (const t of ["Monthly newsletter", "Sale or promotion", "Product update", "Quick subject check"]) expect(news).toContain(`>${t}<`);
    expect(news).not.toContain(">First cold email<");
    const cold = form(email({}, "coldEmail"));
    for (const t of ["First cold email", "Follow-up email", "To small-business owners", "Quick check"]) expect(cold).toContain(`>${t}<`);
    expect(cold).not.toContain(">Monthly newsletter<");
    expect(news).toContain("Start from a template");
    expect(news.indexOf("Start from a template")).toBeLessThan(news.indexOf("The email<"));
  });

  test("the picked template is marked, and with none picked the first tile can still be reached by keyboard", () => {
    expect(form({ ...email(), template: "sale-newsletter" })).toMatch(/aria-checked="true"[^>]*>(?:(?!<button).)*Sale or promotion/s);
    expect(form(email())).toMatch(/role="radio" aria-checked="false" tabindex="0"/);
  });
});
