// The look at a file before it uploads, and what the lists of the five types refuse. The browser's video is a stand-in.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PAGE_PICTURE } from "@climbos/scenes";
import { jpeg, png } from "../../../../packages/scenes/src/pictures.fixture";
import { refuseFile } from "./test-types";

const length = vi.hoisted(() => vi.fn<(file: File) => Promise<number | null>>());
const call = vi.hoisted(() => vi.fn());
vi.mock("./video-length", () => ({ videoLength: length }));
vi.mock("@/lib/call", () => ({ call, Problem: class Problem extends Error {} }));
const { look } = await import("./look"), { blank, draft } = await import("@/screens/app"), { pickType } = await import("@/screens/new-test-types");
const { addFiles, dropVersion, removeFile } = await import("./uploads");

const picture = (bytes: Uint8Array, name = "a.png", type = "image/png") => new File([bytes as BlobPart], name, { type });
const clip = (name = "clip.mp4") => new File([new Uint8Array(100)], name, { type: "video/mp4" });
const heic = () => new Uint8Array([0, 0, 0, 24, ...[..."ftypheic"].map((c) => c.charCodeAt(0)), ...new Array<number>(40).fill(0)]);
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
/** Requests that never answer, and note that they were stopped. */
class Hanging { static all: Hanging[] = []; upload = { onprogress: null as ((e: object) => void) | null }; onabort: (() => void) | null = null; aborted = false; open() {} setRequestHeader() {} send() { Hanging.all.push(this); } abort() { this.aborted = true; this.onabort?.(); } }
beforeEach(() => { Hanging.all = []; vi.stubGlobal("XMLHttpRequest", Hanging); length.mockReset().mockResolvedValue(10); call.mockReset().mockResolvedValue("https://files.test/upload"); draft.now = pickType(blank(), "socialAd"); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("looking at a file", () => {
  test("a picture gives its size, also when its header comes late", async () => {
    expect(await look(picture(png(728, 90)), "banner")).toEqual({ pixels: [728, 90] });
    const late = new Uint8Array(300 * 1024 + 2), end = jpeg(300, 250).slice(2);
    late.set([0xff, 0xd8]);
    let at = 2;
    while (at + 60_000 < 300 * 1024) { late.set([0xff, 0xe1, 0xea, 0x5e], at); at += 2 + 0xea5e; }
    const whole = new Uint8Array([...late.slice(0, at), ...end]);
    expect(whole.length).toBeGreaterThan(256 * 1024 - 60_000);
    expect(await look(picture(whole, "a.jpg", "image/jpeg"), "banner")).toEqual({ pixels: [300, 250] });
  });
  test("HEIC is told to be saved as JPEG, by its type, its name or its bytes", async () => {
    const said = "IMG_1.HEIC is a HEIC photo, which can’t be shown. Save it as a JPEG and add that.";
    for (const type of ["page", "socialAd", "banner", "profile", "prototype"] as const) for (const mime of ["", "image/heic"]) expect(refuseFile({ name: "IMG_1.HEIC", size: 9, type: mime }, 0, type), type).toBe(said);
    expect((await look(picture(heic(), "photo.jpg", "image/jpeg"), "socialAd")).refused).toBe(said.replace("IMG_1.HEIC", "photo.jpg"));
  });
  test("anything that is no picture, or too large, is refused with the limit it is over", async () => {
    expect((await look(picture(new TextEncoder().encode("<svg/>")), "banner")).refused).toBe("a.png isn’t a picture climbOS can show. Use a PNG, JPEG, WebP or GIF of up to 8,000 pixels a side.");
    expect((await look(picture(png(9000, 10)), "socialAd")).refused).toContain("8,000 pixels a side at most");
    expect((await look(picture(png(7000, 7000)), "socialAd")).refused).toBe("a.png is 49 million pixels. A picture can be 40 million at most.");
    // A page takes long screenshots and large photos, and how large its pictures are together is never a problem.
    expect(PAGE_PICTURE).toEqual({ side: 30_000, pixels: 64_000_000 });
    expect(await look(picture(png(1280, 30_000)), "page")).toEqual({ pixels: [1280, 30_000] });
    expect((await look(picture(png(400, 30_001)), "page")).refused).toContain("30,000 pixels a side at most");
    expect((await look(picture(png(8001, 8000)), "page")).refused).toContain("64 million pixels at most");
  });
});

describe("adding files", () => {
  const files = () => draft.now.subject!.files;
  test("a video beside a picture, a second video and an eleventh picture are refused in the list", async () => {
    addFiles("t" as never, [picture(png(10, 10)), clip()]);
    await settle();
    expect(files()[1]).toMatchObject({ refused: true, error: "A post can show one video, or up to 10 pictures." });
    draft.now = pickType(blank(), "socialPost");
    addFiles("t" as never, [clip(), clip("two.mp4"), picture(png(10, 10))]);
    await settle();
    expect(files().map((f) => Boolean(f.refused))).toEqual([false, true, true]);
    expect(refuseFile({ name: "x.png", size: 1, type: "image/png" }, 10, "socialAd")).toBe("A post can show one video, or up to 10 pictures.");
  });
  test("a video over 60 seconds is refused with its length and never uploads", async () => {
    length.mockResolvedValue(130);
    addFiles("t" as never, [clip()]);
    expect(files()[0]).toMatchObject({ looking: true });
    await settle();
    expect(files()[0]).toMatchObject({ refused: true, error: "clip.mp4 is 2:10 long. A video can be 60 seconds at most." });
    expect(files()[0]!.looking).toBeUndefined();
    expect(call).not.toHaveBeenCalled();
  });
  test("a video this browser can't read still uploads, and says how to fix it", async () => {
    length.mockResolvedValue(null);
    addFiles("t" as never, [clip()]);
    await settle();
    expect(files()[0]!.note).toContain("export it again as an MP4");
    expect(Hanging.all).toHaveLength(1);
  });
  test("one taken away while it is read never uploads", async () => {
    addFiles("t" as never, [clip()]);
    removeFile(files()[0]!.key);
    await settle();
    expect(files()).toEqual([]);
    expect(call).not.toHaveBeenCalled();
  });
  test("a version's upload goes on while another type is shown, and stops when the version is removed", async () => {
    draft.now = { ...draft.now, versions: [{ type: "socialAd", title: "", text: "", files: [] }] };
    addFiles("t" as never, [clip()], { version: 0 });
    draft.now = pickType(draft.now, "page");
    await settle();
    Hanging.all[0]!.upload.onprogress!({ lengthComputable: true, loaded: 40, total: 100 });
    expect(draft.now.versions![0]!.files[0]).toMatchObject({ progress: 0.4 });
    draft.now = pickType(draft.now, "socialAd");
    expect(files()).toEqual([]);
    dropVersion(0);
    expect(draft.now.versions).toEqual([]);
    expect(Hanging.all[0]!.aborted).toBe(true);
  });
  test("a large upload redraws the form a hundred times at most", async () => {
    addFiles("t" as never, [clip()]);
    await settle();
    const seen = new Set<unknown>();
    for (let n = 1; n <= 5000; n++) { Hanging.all[0]!.upload.onprogress!({ lengthComputable: true, loaded: n, total: 5000 }); seen.add(draft.now); }
    expect(seen.size).toBeLessThanOrEqual(101);
    expect(files()[0]!.progress).toBe(1);
  });
  test("a profile takes one picture of its own, which another replaces, beside nine posts", async () => {
    draft.now = pickType(blank(), "profile");
    addFiles("t" as never, Array.from({ length: 10 }, (_, n) => picture(png(10, 10), `${n}.png`)));
    addFiles("t" as never, [picture(png(10, 10), "me.png")], { avatar: true });
    addFiles("t" as never, [picture(png(10, 10), "me2.png")], { avatar: true });
    await settle();
    const own = files().find((f) => f.key === draft.now.subject!.fields!.avatar)!;
    expect(own).toMatchObject({ name: "me2.png" });
    expect(own.refused).toBeUndefined();
    expect(files().map((f) => f.name)).not.toContain("me.png");
    expect(files().filter((f) => f.refused)).toMatchObject([{ name: "9.png", error: "A profile can show its 9 latest pictures." }]);
  });
  test("a picture that can't be used leaves the profile's good one in place, and a good one replaces it", async () => {
    draft.now = pickType(blank(), "profile");
    const own = () => files().find((f) => f.key === draft.now.subject!.fields!.avatar)!;
    addFiles("t" as never, [picture(png(10, 10), "me.png")], { avatar: true });
    await settle();
    // Refused by its name at once, and by its bytes a moment later.
    addFiles("t" as never, [picture(heic(), "a.HEIC", "image/heic")], { avatar: true });
    addFiles("t" as never, [picture(png(9000, 10), "wide.png")], { avatar: true });
    await settle();
    expect(own().name).toBe("me.png");
    expect(Hanging.all[0]!.aborted).toBe(false);
    // Only the last one tried is listed.
    expect(files().filter((f) => f.refused).map((f) => f.name)).toEqual(["wide.png"]);
    addFiles("t" as never, [picture(png(20, 20), "new.png")], { avatar: true });
    await settle();
    expect(files().map((f) => f.name)).toEqual(["new.png"]);
    expect(own().name).toBe("new.png");
    expect(Hanging.all[0]!.aborted).toBe(true);
  });
  test("a seventh banner and a second PDF of screens are refused", () => {
    expect(refuseFile({ name: "x.png", size: 1, type: "image/png" }, 6, "banner")).toBe("Add 1 to 6 banners.");
    expect(refuseFile({ name: "x.pdf", size: 1, type: "application/pdf" }, 1, "prototype", ["application/pdf"])).toBe("A prototype can have one PDF at most.");
  });
});

describe("the files of a sequence, a listing and a video", () => {
  const at = (type: "sequence" | "appListing" | "youtube") => { draft.now = pickType(blank(), type); }, files = () => draft.now.subject!.files;
  const mail = (text: string, name = "a.eml") => new File([text], name, { type: name.endsWith("html") ? "text/html" : "message/rfc822" });
  test("an email says its subject line and sender, and a page of HTML only its title", async () => {
    expect(await look(mail("From: Mia <mia@larkfield.example>\r\nSubject: Day one\r\nContent-Type: text/plain\r\n\r\nHello"), "sequence")).toEqual({ subject: "Day one", from: "mia@larkfield.example" });
    expect(await look(mail("<title>Day  two</title><p>Hello</p>", "b.html"), "sequence")).toEqual({ subject: "Day two", from: "" });
    expect(await look(mail("<p>Hello</p>", "b.html"), "sequence")).toEqual({ subject: "", from: "" });
    expect((await look(mail("From: mia@larkfield.example\r\n\r\nHello"), "sequence")).refused).toBe("“a.eml” has no subject line. Add one, save the email again and upload it.");
  });
  test("a sequence takes seven emails and nothing else", () => {
    expect(refuseFile({ name: "a.eml", size: 9, type: "message/rfc822" }, 6, "sequence")).toBeNull();
    expect(refuseFile({ name: "a.eml", size: 9, type: "message/rfc822" }, 7, "sequence")).toBe("A sequence takes up to 7 emails.");
    expect(refuseFile({ name: "a.png", size: 9, type: "image/png" }, 0, "sequence")).not.toBeNull();
  });
  test("a listing takes pictures only: one icon, and eight screenshots with or without it", async () => {
    expect(refuseFile({ name: "a.mp4", size: 9, type: "video/mp4" }, 0, "appListing")).toMatch(/PNG, JPEG, WebP or GIF/);
    at("appListing");
    addFiles("t" as never, Array.from({ length: 9 }, (_, i) => picture(png(100, 200), `s${i}.png`)));
    expect(files().map((f) => f.refused === true)).toEqual([false, false, false, false, false, false, false, false, true]);
    expect(files()[8]!.error).toBe("A listing takes one icon and up to 8 screenshots.");
    addFiles("t" as never, [picture(png(90, 90), "icon.png"), picture(png(90, 90), "other.png")], { icon: true });
    expect(files().filter((f) => f.icon).map((f) => [f.name, f.error])).toEqual([["icon.png", undefined]]);
    addFiles("t" as never, [picture(png(90, 90), "other.png")], { icon: true });
    expect(files().at(-1)).toMatchObject({ name: "other.png", refused: true, error: "A listing has one icon. Remove the other one first." });
  });
  test("a video takes one picture and one video", () => {
    at("youtube");
    addFiles("t" as never, [picture(png(100, 60), "one.png"), clip(), picture(png(100, 60), "two.png"), clip("b.mp4")]);
    expect(files().map((f) => f.error)).toEqual([undefined, undefined, "A video test takes one thumbnail and one video. Remove the other one first.", "A video test takes one thumbnail and one video. Remove the other one first."]);
  });
});
