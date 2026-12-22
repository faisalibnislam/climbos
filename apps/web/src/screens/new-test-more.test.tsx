// The New test forms for banners, a profile and a prototype: what each asks for, why Start waits and what is sent. Nothing here reaches the cloud.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Setup } from "@climbos/engine";
import { playsOn, socialWhy } from "@/lib/social-draft";
import { blank, draft, type Draft, type DraftFile, type DraftSubject } from "./app";
import { BannerForm, followers, ProfileForm, PrototypeForm } from "./new-test-more";
import { againOf, pickType, subjectStart } from "./new-test-types";

vi.mock("server-only", () => ({}));
const { startInput } = await import("@/server/tests");

type Full = Draft & { subject: DraftSubject };
type Three = "banner" | "profile" | "prototype";
const pic = (pixels: [number, number] | undefined, n = 1, over: Partial<DraftFile> = {}): DraftFile => ({ key: `p${n}`, name: `b${n}.png`, mime: "image/png", size: 2048, progress: 1, id: `pic${n}`, pixels, ...over });
const make = (type: Three, part: Partial<DraftSubject> = {}, more: Partial<Draft> = {}): Full => ({ ...pickType(blank(), type), address: "larkfield.example", subject: { type, title: "", text: "", files: [], fields: {}, ...part }, ...more }) as Full;
const FORMS = { banner: BannerForm, profile: ProfileForm, prototype: PrototypeForm };
const form = (d: Full) => { const Form = FORMS[d.type as Three]; return renderToStaticMarkup(<Form d={d} set={() => {}} add={() => {}} remove={() => {}} />); };
const labels = (out: string, ...all: string[]) => { for (const l of all) expect(out, l).toContain(`aria-label="${l}"`); };
const NO_SIZE = "These versions have no size for the same device. Give each one a size for phones, or each one a size for computers.";
beforeEach(() => { draft.now = blank(); });

describe("banners", () => {
  const banners = (sizes: ([number, number] | undefined)[], more: Partial<Draft> = {}) => make("banner", { files: sizes.map((s, n) => pic(s, n + 1)), fields: { finalUrl: "larkfield.example/boots" } }, more);
  test("each size is named, and an odd one says so", () => {
    const out = form(banners([[728, 90], [1456, 180], [700, 90]]));
    labels(out, "Banners", "Name of this set", "Address the banners open", "Which website is this for?", "Quick check", "Start from a template");
    expect(out.match(/Leaderboard, 728 × 90/g)).toHaveLength(2);
    expect(out).toContain("Not a standard size, 700 × 90");
    expect(out).toContain("Compare versions");
  });
  test("why Start waits", () => {
    expect(socialWhy(make("banner"))).toBe("Add 1 to 6 banners.");
    expect(socialWhy(banners([[700, 90]]))).toMatch(/^None of these is a standard banner size\./);
    expect(socialWhy(make("banner", { files: [pic([300, 250])] }))).toBe("Type the address the banners open.");
    expect(socialWhy(make("banner", { files: [pic([300, 250])], fields: { finalUrl: "other.example" } }))).toBe("The banner’s address must be on larkfield.example or one of its subdomains.");
    expect(socialWhy(banners([[728, 90], [700, 90]]))).toBeNull();
    // A size nobody has read yet is left to the server.
    expect(socialWhy(banners([undefined]))).toBeNull();
    const phones: DraftSubject = { type: "banner", title: "", text: "", files: [pic([320, 50], 9)] };
    expect(socialWhy(banners([[728, 90]], { versions: [phones] }))).toBe(NO_SIZE);
  });
  test("they play where one of them fits", () => {
    expect(playsOn(banners([[728, 90]], { devices: "phone" }))).toMatchObject({ devices: "desktop", why: "These sizes are only shown on computers." });
    expect(playsOn(banners([[320, 50]]))).toMatchObject({ devices: "phone" });
    expect(playsOn(banners([[300, 250]], { devices: "phone" }))).toEqual({ devices: "phone" });
  });
  test("are sent as pictures and an address, and the server takes it", () => {
    const sent = subjectStart(banners([[300, 250]]));
    expect(sent).toMatchObject({ devices: "mixed", subject: { type: "banner", title: "b1.png", files: ["pic1"], fields: { finalUrl: "larkfield.example/boots" } } });
    expect(startInput.safeParse(sent).error).toBeUndefined();
  });
  test("again keeps each size", () => {
    const setup = { mode: "motivation", task: "", subject: { type: "banner", title: "Set", files: [{ name: "a.png", mime: "image/png", size: 1, asset: "a" }], fields: { finalUrl: "https://larkfield.example/", sizes: "728x90", seed: "0a1b2c3d", brand: "larkfield.example", landing: "failed" } } } as unknown as Setup;
    expect(againOf(setup, "larkfield.example").subject).toMatchObject({ files: [{ id: "a", pixels: [728, 90] }], fields: { finalUrl: "https://larkfield.example/", seed: "0a1b2c3d" } });
    expect(Object.keys(againOf(setup, "larkfield.example").subject!.fields!)).toEqual(["finalUrl", "seed"]);
  });
});

describe("a profile", () => {
  test("a photo profile takes pictures, the others take posts as text", () => {
    const photo = form(make("profile")), work = form(make("profile", { text: "x".repeat(20), fields: { style: "work" } }));
    labels(photo, "Where the profile is", "Name", "Handle", "Category", "Followers", "Description", "Link", "Profile picture", "Latest posts", "Quick check");
    expect(photo).not.toContain("Vertical video");
    expect(photo.match(/type="file"/g)).toHaveLength(2);
    expect(work.match(/type="file"/g)).toHaveLength(1);
    expect(work).toMatch(/<textarea[^>]*aria-label="Latest posts"/);
    expect(work).toContain("20/2,000");
    expect(photo).not.toContain("Compare versions");
  });
  test("followers are typed the way profiles show them", () => {
    for (const [typed, kept] of [["12.4K", "12.4K"], ["1.2M", "1.2M"], ["1,240", "1,240"], ["1240 people", "1240"], ["12.4k followers", "12.4k"], ["about 900", "900"], ["abc", ""], ["12.", "12."]]) expect(followers(typed!), typed).toBe(kept);
    expect(form(make("profile", { fields: { followers: "12.4K" } }))).toContain('value="12.4K"');
  });
  test("a picture that can't be used is listed with the profile picture, beside the good one", () => {
    const out = form(make("profile", { files: [pic([100, 100], 1), pic(undefined, 2, { own: true, id: undefined, refused: true, error: "No" })], fields: { avatar: "p1", style: "work" } }));
    expect(out).toContain("b1.png"); expect(out).toContain("b2.png");
  });
  test("sends its picture by id, and only what its feed shows", () => {
    const files = [pic([100, 100], 1), pic([100, 100], 2)], fields = { avatar: "p2", posts: "One\n\nTwo", followers: "1240" };
    const photo = subjectStart(make("profile", { title: "Larkfield", text: "Boots", files, fields })), work = subjectStart(make("profile", { title: "Larkfield", text: "Boots", files, fields: { ...fields, style: "work" } }));
    expect(photo.subject).toEqual({ type: "profile", title: "Larkfield", text: "Boots", files: ["pic1", "pic2"], fields: { style: "photo", followers: "1240", avatar: "pic2" } });
    expect(work.subject).toMatchObject({ files: ["pic2"], fields: { style: "work", avatar: "pic2", posts: "One\n\nTwo" } });
    expect(startInput.safeParse(work).error).toBeUndefined();
  });
  test("why Start waits", () => {
    expect(socialWhy(make("profile", { text: "Boots" }))).toBe("Type the name on the profile.");
    expect(socialWhy(make("profile", { title: "Larkfield" }))).toBe("Add a description or some pictures.");
    expect(socialWhy(make("profile", { title: "Larkfield", text: "Boots", fields: { style: "work", posts: "x".repeat(20_001) } }))).toBe("The posts are over 20,000 characters.");
    expect(socialWhy(make("profile", { title: "Larkfield", text: "Boots" }))).toBeNull();
    for (const style of ["work", "short"]) {
      expect(socialWhy(make("profile", { title: "Larkfield", fields: { style } }))).toBe("Add a description or some posts.");
      expect(socialWhy(make("profile", { title: "Larkfield", fields: { style, posts: "We’re open" } }))).toBeNull();
    }
    // Posts typed for another feed aren't shown in a photo profile.
    expect(socialWhy(make("profile", { title: "Larkfield", fields: { posts: "We’re open" } }))).toBe("Add a description or some pictures.");
  });
  test("again finds its picture by name", () => {
    const setup = { mode: "motivation", task: "", subject: { type: "profile", title: "L", files: [{ name: "a.png", mime: "image/png", size: 1, asset: "a" }], fields: { style: "photo", avatar: "a.png", sizes: "9x9" } } } as unknown as Setup;
    expect(againOf(setup, "larkfield.example").subject!.fields).toEqual({ style: "photo", avatar: "a" });
  });
});

describe("a prototype", () => {
  const files = [pic([400, 800], 1)];
  test("asks for screens or a link, what they are for and a task", () => {
    const out = form(make("prototype")), link = form(make("prototype", { fields: { from: "link" } }));
    labels(out, "Name", "How you add it", "Screens", "These screens are for", "What should people try to do?", "Quick check");
    expect(out).toContain("People see them in this order.");
    labels(link, "Share link");
    expect(link).not.toContain('type="file"');
    expect(link).toContain("climbOS never signs in.");
  });
  test("a link is sent without files, and screens without the link", () => {
    const link = subjectStart(make("prototype", { files, link: "proto.example/x", fields: { from: "link", device: "phone", task: "Book a table" } }));
    expect(link).toEqual({ url: "larkfield.example", quick: undefined, devices: "phone", mode: "task", task: "Book a table", subject: { type: "prototype", title: "proto.example", link: "https://proto.example/x", files: [], fields: { device: "phone" } } });
    const screens = subjectStart(make("prototype", { files, link: "proto.example/x" }));
    expect(screens.subject).toEqual({ type: "prototype", title: "b1.png", files: ["pic1"], fields: { device: "desktop" } });
    expect(screens).not.toHaveProperty("mode");
    for (const s of [link, screens]) expect(startInput.safeParse(s).error).toBeUndefined();
  });
  test("why Start waits", () => {
    expect(socialWhy(make("prototype"))).toBe("Upload the screens or give a share link.");
    expect(socialWhy(make("prototype", { files, fields: { from: "link" } }))).toBe("Paste the share link.");
    expect(socialWhy(make("prototype", { link: "not a link", fields: { from: "link" } }))).toBe("Check the share link.");
    expect(socialWhy(make("prototype", { files }))).toBeNull();
  });
  test("again keeps the link and the task", () => {
    const setup = { mode: "task", task: "Book", subject: { type: "prototype", title: "P", files: [], link: "https://proto.example/x", fields: { device: "phone", seed: "0a1b2c3d", brand: "b" } } } as unknown as Setup;
    expect(againOf(setup, "larkfield.example").subject).toMatchObject({ link: "https://proto.example/x", fields: { from: "link", device: "phone", task: "Book" } });
  });
});
