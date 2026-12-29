// The New test forms for social ads and posts: the feeds, the counters, a video's captions, the versions, why Start waits and what is sent. Nothing here reaches the cloud.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Setup } from "@climbos/engine";
import { TYPE_GROUPS, TYPES, TYPE_TABS } from "@/lib/test-types";
import { playsOn, versionsOf } from "@/lib/social-draft";
import { blank, draft, type Draft, type DraftFile, type DraftSubject } from "./app";
import { afterStart, againOf, fromLink, macPlays, offersMac, pickType, subjectStart, opened, TypeChooser, waitsForMac } from "./new-test-types";
import { subjectWhy } from "./new-test-email";
import { FEEDS, SocialForm, socialWhy } from "./new-test-social";
import { retestArgs } from "./problems";

vi.mock("server-only", () => ({}));
const { startInput } = await import("@/server/tests");

type Full = Draft & { subject: DraftSubject };
const html = (node: React.ReactElement) => renderToStaticMarkup(node);
const pic = (over: Partial<DraftFile> = {}): DraftFile => ({ key: "p1", name: "boots.jpg", mime: "image/jpeg", size: 2048, progress: 1, id: "pic1", pixels: [1080, 1080], ...over });
const clip = (over: Partial<DraftFile> = {}): DraftFile => ({ key: "v1", name: "clip.mp4", mime: "video/mp4", size: 2048, progress: 1, id: "vid1", ...over });
const make = (type: "socialAd" | "socialPost", part: Partial<DraftSubject> = {}, more: Partial<Draft> = {}): Full =>
  ({ ...pickType(blank(), type), address: "larkfield.example", subject: { type, title: "", text: "Dry feet all winter", files: [pic()], ...part, fields: { feed: "photo", ...(type === "socialAd" ? { finalUrl: "larkfield.example/boots" } : {}), ...part.fields } }, ...more }) as Full;
const form = (d: Draft) => html(<SocialForm d={d} set={() => {}} add={() => {}} remove={() => {}} />);
const version = (part: Partial<DraftSubject> = {}): DraftSubject => ({ type: "socialAd", title: "", text: "Boots for wet days", files: [pic({ key: "p2", id: "pic2" })], fields: {}, ...part });
beforeEach(() => { draft.now = blank(); });

/** Every tab of the list, one after another. */
const everyTab = (value: Parameters<typeof TypeChooser>[0]["value"]) => { const out = TYPE_TABS.map((g) => { opened.tab = g.title; return html(<TypeChooser value={value} onChange={() => {}} />); }).join(""); opened.tab = null; return out; };
describe("the type picker", () => {
  test("forty types in ten groups, and the common ones first, each once, with a note that fits one line and one of them checked", () => {
    expect(TYPE_GROUPS.map((g) => [g.title, g.types.map((t) => t.title)])).toEqual([
      ["Websites", ["Website", "Page", "Prototype", "App listing"]], ["Email", ["Newsletter", "Cold email", "Email sequence", "Product email"]], ["Ads and social", ["Search ad", "Social ad", "Banners", "Social post", "Profile", "Video title and thumbnail"]], ["Documents", ["Deck", "Proposal", "One-pager", "Press release", "Job post"]], ["Jobs and career", ["Job application", "CV", "Portfolio"]], ["Everyday", ["Important message", "Speech", "Fundraiser", "Invitation"]], ["Writing", ["Story", "Script", "Video script", "Article"]], ["Video and audio", ["Video", "Song", "Podcast or audiobook", "Audio ad"]], ["Ideas and names", ["Quick look", "Idea or pricing", "Shelf"]],
      ["Brand and support", ["Brand voice", "Support replies", "AI answer"]],
    ]);
    expect(TYPE_GROUPS.flatMap((g) => g.types)).toHaveLength(TYPES.length);
    // Two columns on a phone leave a note about 125 px. scripts/web-check.mjs measures them drawn.
    for (const t of TYPES) expect(t.short!.length, t.id).toBeLessThanOrEqual(20);
    const out = everyTab("banner");
    // The common ones stand in a tab of their own as well.
    expect(out.match(/role="radio"/g)).toHaveLength(40 + TYPE_TABS[0]!.types.length);
    expect(out.match(/aria-checked="true"/g)).toHaveLength(1);
    // In each tab the keyboard gets into the types once, and into the tabs once.
    expect(out.match(/tabindex="0"/gi)).toHaveLength(TYPE_TABS.length * 2);
    for (const g of TYPE_TABS) expect(out).toMatch(new RegExp(`role="tab"[^>]*aria-selected="true"[^>]*>${g.title}<`));
  });
});

describe("the social ad and post forms", () => {
  test("an ad asks for a headline, a button and its address; a post doesn't", () => {
    const ad = form(make("socialAd")), post = form(make("socialPost"));
    for (const label of ["Where people see it", "Text", "Pictures or video", "Name shown", "Handle"]) for (const out of [ad, post]) expect(out).toContain(`aria-label="${label}"`);
    for (const label of ["Headline", "Button", "Address the ad opens"]) { expect(ad).toContain(`aria-label="${label}"`); expect(post).not.toContain(`aria-label="${label}"`); }
    for (const f of FEEDS) { expect(ad).toContain(f.title); expect(ad).toContain(f.note); }
    expect(ad).toContain("Save HEIC photos as JPEG first.");
    expect(ad).toContain("export it again as an MP4");
    expect(ad).not.toMatch(/<select|title="/);
  });
  test("text past what a feed shows is counted, with the part people see", () => {
    const out = form(make("socialPost", { text: "x".repeat(130) }));
    expect(out).toContain("130/125");
    expect(out).toContain("People see this much before “more”.");
    expect(out).toContain(`${"x".repeat(125)}…`);
    const short = form(make("socialPost", { text: "x".repeat(94) }));
    expect(short).toContain("94/125");
    expect(short).not.toContain("People see this much");
    expect(form(make("socialPost", { text: "👩‍💻".repeat(3) }))).toContain("3/125");
  });
  test("captions and what is said are asked for only with a video, and it says people first see it without sound", () => {
    const without = form(make("socialAd"));
    for (const label of ["Captions", "What is said"]) expect(without).not.toContain(`aria-label="${label}"`);
    const out = form(make("socialAd", { files: [clip()] }));
    for (const label of ["Captions", "What is said"]) expect(out).toContain(`aria-label="${label}"`);
    expect(out).toContain("People first see the video without sound");
    expect(out).not.toContain("climbOS writes out the speech");
  });
  test("typed HTML is only ever text", () => { expect(form(make("socialPost", { text: "<script>alert(1)</script>" }))).not.toContain("<script>"); });
  test("networks are named only in the feeds' notes and the Figma note", () => {
    for (const name of ["new-test-social.tsx", "new-test-more.tsx"]) {
      const code = readFileSync(new URL(name, import.meta.url), "utf8").split("\n").filter((l) => !/note: "Like |public Figma prototype link/.test(l)).join("\n");
      expect(code, name).not.toMatch(/instagram|facebook|tiktok|linkedin|threads|twitter|youtube|figma/i);
    }
  });
});

describe("why a social test can't start yet", () => {
  test("names one thing at a time, in the server's order, and uploads last", () => {
    const cases: [string | null, Full][] = [
      ["Choose where people see it.", make("socialAd", { fields: { feed: "" }, files: [] })],
      ["An ad needs a picture or a video.", make("socialAd", { files: [] })],
      ["Add a picture, a video or some text.", make("socialPost", { files: [], text: " " })],
      ["Remove the files that can’t be used.", make("socialAd", { files: [pic(), pic({ key: "x", id: undefined, error: "No", refused: true })] })],
      ["Try the failed uploads again, or remove them.", make("socialAd", { files: [pic({ id: undefined, error: "The upload didn’t finish. Try again." })] })],
      ["A post can show one video, or up to 10 pictures.", make("socialAd", { files: [pic(), clip()] })],
      ["The text is over 5,000 characters.", make("socialPost", { text: "x".repeat(5001) })],
      ["The captions are over 20,000 characters.", make("socialPost", { files: [clip()], fields: { captions: "x".repeat(20_001) } })],
      ["The words said are over 20,000 characters.", make("socialPost", { files: [clip()], fields: { speech: "x".repeat(20_001) } })],
      ["Type the address the ad opens.", make("socialAd", { fields: { finalUrl: "" } })],
      [null, make("socialAd", {}, { address: "" })], [null, make("socialPost", {}, { address: "" })],
      ["Type the website this is for.", make("socialAd", {}, { address: "", campaign: { ad: "socialAd", limit: "" } })],
      ["The ad’s address must be on larkfield.example or one of its subdomains.", make("socialAd", { fields: { finalUrl: "other.example" } })],
      ["Wait for the files to finish uploading.", make("socialAd", { files: [pic({ id: undefined, progress: 0.4 })] })],
      [null, make("socialAd")], [null, make("socialPost", { files: [] })], [null, make("socialPost", { files: [clip()], fields: { captions: "x".repeat(20_000) } })],
    ];
    for (const [why, d] of cases) { expect(socialWhy(d)).toBe(why); expect(subjectWhy(d)).toBe(why); }
    expect(socialWhy(blank())).toBeNull();
  });
});

describe("versions", () => {
  test("one can be added twice: three sets of fields and then no button", () => {
    let d = make("socialAd", { fields: { headline: "Stay dry", button: "Shop now" } });
    const press = () => {
      let next: Partial<Draft> = {};
      // The button's own handler, found in the drawn tree.
      const find = (node: unknown): (() => void) | undefined => {
        if (Array.isArray(node)) { for (const n of node) { const f = find(n); if (f) return f; } return; }
        const el = node as { type?: unknown; props?: Record<string, unknown> } | null;
        if (!el?.props) return;
        if (el.props.children === "Add a version") return el.props.onClick as () => void;
        if (typeof el.type === "function" && (el.type as { name: string }).name === "Versions") return find((el.type as (p: unknown) => unknown)(el.props));
        return find(el.props.children) ?? find(el.props.action);
      };
      find(SocialForm({ d, set: (part) => { next = part; }, add: () => {}, remove: () => {} }))!();
      d = { ...d, ...next } as Full;
    };
    press();
    expect(d.place).toBe("cloud");
    expect(versionsOf(d)[0]).toMatchObject({ type: "socialAd", text: "Dry feet all winter", files: [{ id: "pic1" }], fields: { headline: "Stay dry", button: "Shop now" } });
    expect(versionsOf(d)[0]!.files[0]!.key).not.toBe("p1");
    expect(socialWhy(d)).toBe("Versions A and B are the same. Change one of them.");
    expect(form(d)).toContain("Add a version");
    press();
    const out = form(d);
    expect(out.match(/aria-label="Text"/g)).toHaveLength(3);
    expect(out.match(/aria-label="Headline"/g)).toHaveLength(3);
    expect(out.match(/<input[^>]*type="file"/g)).toHaveLength(3);
    expect(out.match(/aria-label="Address the ad opens"/g)).toHaveLength(1);
    expect(out).not.toContain("Add a version");
    expect(out).toContain('aria-label="Remove version C"');
  });
  test("a version's trouble names it", () => {
    expect(socialWhy(make("socialAd", {}, { versions: [version({ files: [] })] }))).toBe("Version B: An ad needs a picture or a video.");
    expect(socialWhy(make("socialAd", { files: [] }, { versions: [version()] }))).toBe("Version A: An ad needs a picture or a video.");
    expect(socialWhy(make("socialAd", {}, { versions: [version(), version({ text: "Third" })] }))).toBeNull();
    expect(socialWhy(make("socialAd", {}, { versions: [version(), version()] }))).toBe("Versions B and C are the same. Change one of them.");
  });
  test("are sent with the first one's feed, name and address, in a form the server takes", () => {
    const d = make("socialAd", { fields: { name: "Larkfield", handle: "@lark", headline: "Stay dry", captions: "left over" } }, { kind: "quick", versions: [version({ fields: { headline: "New boots", button: "Shop now" } })] });
    const sent = subjectStart(d);
    expect(sent).toEqual({
      url: "larkfield.example", quick: true, devices: "mixed",
      subject: { type: "socialAd", title: "Stay dry", text: "Dry feet all winter", files: ["pic1"], fields: { feed: "photo", name: "Larkfield", handle: "@lark", finalUrl: "larkfield.example/boots", headline: "Stay dry" } },
      versions: [{ type: "socialAd", title: "New boots", text: "Boots for wet days", files: ["pic2"], fields: { feed: "photo", name: "Larkfield", handle: "@lark", finalUrl: "larkfield.example/boots", headline: "New boots", button: "Shop now" } }],
    });
    expect(startInput.safeParse(sent).error).toBeUndefined();
  });
  test("stay with their type: another type never sends them, and starting it leaves them", () => {
    const d = make("socialAd", {}, { versions: [version()] }), post = { ...pickType(d, "socialPost") };
    expect(versionsOf(post)).toEqual([]);
    expect(versionsOf(pickType(post, "socialAd"))).toHaveLength(1);
    expect(afterStart(post).versions).toHaveLength(1);
    expect(afterStart(d).versions).toEqual([]);
    expect(fromLink(d, "https://a.example", "https://b.example").versions).toBeUndefined();
  });
});

describe("a start that takes a while", () => {
  const shown = (d: Draft, started: Parameters<typeof afterStart>[1]) => afterStart(d, started);
  test("clears the test that was started, and leaves the one now shown as it is", () => {
    const ad = make("socialAd", {}, { versions: [version()] }), page = pickType(ad, "page");
    const typing: Draft = { ...page, subject: { ...page.subject!, text: "Soup" }, repeat: "week" as never };
    const after = shown(typing, "socialAd");
    expect(after).toMatchObject({ type: "page", subject: { type: "page", text: "Soup" }, address: "larkfield.example", versions: [], repeat: "week" });
    expect(pickType(after, "socialAd").subject).toMatchObject({ text: "", files: [] });
  });
  test("also a search ad with its landing page, and one whose form gave way to Website", () => {
    const ad: Draft = { ...pickType(blank(), "searchAd"), landing: true, address: "larkfield.example" }, typed = { ...ad, subject: { ...ad.subject!, title: "boots" } };
    const post = shown(pickType(typed, "socialPost"), "searchAd");
    expect(post).toMatchObject({ type: "socialPost", subject: { type: "socialPost" } });
    expect(post.landing).toBeUndefined();
    expect(pickType(post, "searchAd").subject!.title).toBe("");
    const site = shown(pickType(typed, "website"), "searchAd");
    expect(site).toMatchObject({ type: "website", address: "larkfield.example" });
    expect(site.subject).toBeUndefined();
    // The landing choice waits when another type was started.
    expect(shown(pickType(pickType(typed, "page"), "searchAd"), "page")).toMatchObject({ landing: true, subject: { title: "boots" } });
  });
  test("a website test clears its own boxes, and keeps the address another form is using", () => {
    const d = { ...pickType({ ...blank(), address: "a.example", other: "b.example", task: "Buy" }, "page") };
    expect(shown(d, "website")).toMatchObject({ type: "page", address: "a.example", other: "", task: "" });
  });
});

describe("what is sent", () => {
  test("a test is named by its headline, its first 80 characters or its file", () => {
    const named = (d: Full) => subjectStart(d).subject.title;
    expect(named(make("socialAd", { fields: { headline: " Stay dry " } }))).toBe("Stay dry");
    expect(named(make("socialPost", { text: `${"word ".repeat(40)}` }))).toHaveLength(79);
    expect(named(make("socialPost", { text: "" }))).toBe("boots.jpg");
  });
  test("a name is never cut inside an emoji, and still fits what the server takes", () => {
    const FAMILY = "👩‍👩‍👧", named = (d: Full) => subjectStart(d).subject.title;
    for (const x of ["🥾", FAMILY]) {
      expect(named(make("socialPost", { text: `${"a".repeat(79)}${x} more` }))).toBe(`${"a".repeat(79)}${x}`);
      expect(named(make("socialAd", { fields: { headline: "a".repeat(199) + x } }))).toBe("a".repeat(199));
      expect(subjectStart({ ...pickType(blank(), "page"), subject: { type: "page", title: "", text: "a".repeat(199) + x, files: [] } } as Full).subject.title).toBe("a".repeat(199));
      for (const type of ["newsletter", "searchAd"] as const) expect(subjectStart({ ...pickType(blank(), type), subject: { type, title: "a".repeat(199) + x, text: "", files: [] } } as Full).subject.title).toBe("a".repeat(199));
    }
    // 80 joined emoji are far over 200 units.
    const many = subjectStart(make("socialPost", { text: FAMILY.repeat(80) }));
    expect(many.subject.title).toBe(FAMILY.repeat(25));
    expect(startInput.safeParse(many).error).toBeUndefined();
  });
  test("a vertical video is played on phones, and captions go only with a video", () => {
    const d = make("socialPost", { files: [clip()], fields: { feed: "video", captions: "Hello", speech: "Hi" } });
    expect(playsOn(d)).toMatchObject({ devices: "phone" });
    expect(subjectStart(d)).toMatchObject({ devices: "phone", subject: { files: ["vid1"], fields: { captions: "Hello", speech: "Hi" } } });
  });
  test("testing again keeps what was typed and the files, and drops what climbOS added", () => {
    const setup = { url: "https://scene.climbos.invalid/", mode: "motivation", task: "", subject: { type: "socialAd", title: "Stay dry", text: "Dry feet", files: [{ name: "clip.mp4", mime: "video/mp4", size: 9, asset: "vid1" }],
      fields: { feed: "video", headline: "Stay dry", finalUrl: "https://larkfield.example/", captions: "Hi", seed: "0a1b2c3d", sizes: "-", seconds: "12", videoSize: "1080x1920", brand: "larkfield.example", landing: "ok", landingTitle: "T", landingText: "X" } } } as unknown as Setup;
    expect(againOf(setup, "larkfield.example", "run-1")).toEqual({ address: "https://larkfield.example", project: "larkfield.example", type: "socialAd", subject: { type: "socialAd", title: "Stay dry", text: "Dry feet", files: [{ key: "vid1", id: "vid1", name: "clip.mp4", mime: "video/mp4", size: 9, progress: 1 }],
      fields: { feed: "video", headline: "Stay dry", finalUrl: "https://larkfield.example/", captions: "Hi", seed: "0a1b2c3d" } } });
  });
});

describe("where the five types may run", () => {
  test("this Mac and a chat app only when the Mac app says it plays them", () => {
    for (const type of ["socialAd", "socialPost", "banner", "profile", "prototype"] as const) {
      expect(macPlays(type, { pages: true, emails: true, ads: true })).toBe(false);
      expect(offersMac(type, { social: true })).toBe(true);
      expect(waitsForMac(type, undefined)).toBe(true);
    }
    expect(macPlays("searchAd", { social: true })).toBe(false);
    expect(retestArgs({ team: "t1" as never, uuid: "r1", finding: "F1", chat: null, info: { social: true } })).toMatchObject({ macSocial: true, macAds: false });
  });
});
