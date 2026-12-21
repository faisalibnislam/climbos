import { describe, expect, it } from "vitest";
import type { Subject } from "@climbos/engine";
import { cueAt, cuesOf, framesOf, frameTimes, scene, shown, speechOf, videoInfo, videoRefusal, videoSize, VIDEO_MIMES, type Cue, type SceneFile } from "./index.ts";
import { jpeg, png } from "./pictures.fixture.ts";

// An MP4 built box by box: a size, a type, then what is inside.
type Bytes = number[];
const be16 = (n: number): Bytes => [(n >>> 8) & 255, n & 255];
const be32 = (n: number): Bytes => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const be64 = (n: number): Bytes => [...be32(Math.floor(n / 2 ** 32)), ...be32(n % 2 ** 32)];
const word = (s: string): Bytes => [...s].map((c) => c.charCodeAt(0));
const zeros = (n: number): Bytes => new Array<number>(n).fill(0);
const box = (type: string, ...inside: Bytes[]): Bytes => { const body = inside.flat(); return [...be32(body.length + 8), ...word(type), ...body]; };
const ftyp = (brand = "isom") => box("ftyp", word(brand), be32(512), word("isom"));
const mvhd = (scale = 1000, length = 14600) => box("mvhd", be32(0), zeros(8), be32(scale), be32(length), zeros(80));
const mvhd1 = (scale: number, length: Bytes) => box("mvhd", be32(1 << 24), zeros(16), be32(scale), length, zeros(80));
const tkhd = (w: number, h: number) => box("tkhd", be32(7), zeros(72), be16(w), be16(0), be16(h), be16(0));
const tkhd1 = (w: number, h: number) => box("tkhd", be32((1 << 24) | 7), zeros(84), be16(w), be16(0), be16(h), be16(0));
const hdlr = (kind: string) => box("hdlr", zeros(8), word(kind), zeros(13));
const trak = (kind: string, w = 0, h = 0) => box("trak", tkhd(w, h), box("mdia", box("mdhd", zeros(24)), hdlr(kind)));
const film = trak("vide", 1080, 1920), sound = trak("soun");
const moov = (...inside: Bytes[]) => box("moov", ...inside);
const raw = (...boxes: Bytes[]) => new Uint8Array(boxes.flat());
// With something to play, as a real file has.
const mdat = box("mdat", zeros(4)), mp4 = (...boxes: Bytes[]) => raw(...boxes, mdat);
const good = { seconds: 14.6, width: 1080, height: 1920, audio: false };
const text = (s: string) => new TextEncoder().encode(s);

describe("a video's upright size", () => {
  const ONE = be32(0x10000), NONE = zeros(4), MINUS = be32(0xffff0000), END = be32(0x40000000);
  const turned = (a: Bytes, b: Bytes, c: Bytes, d: Bytes, w = 1920, h = 1080, long = false) =>
    mp4(ftyp(), moov(mvhd(), box("trak", box("tkhd", be32(long ? (1 << 24) | 7 : 7), zeros(long ? 48 : 36), a, b, NONE, c, d, NONE, zeros(8), END, be16(w), be16(0), be16(h), be16(0)), box("mdia", hdlr("vide")))));
  it("turns a phone's clip the way it is shown", () => {
    expect(videoSize(turned(ONE, NONE, NONE, ONE))).toEqual({ width: 1920, height: 1080 });
    expect(videoSize(turned(MINUS, NONE, NONE, MINUS))).toEqual({ width: 1920, height: 1080 });
    expect(videoSize(turned(NONE, ONE, MINUS, NONE))).toEqual({ width: 1080, height: 1920 });
    expect(videoSize(turned(NONE, MINUS, ONE, NONE, 1920, 1080, true))).toEqual({ width: 1080, height: 1920 });
    // What videoInfo says stays as stored.
    expect(videoInfo(turned(NONE, ONE, MINUS, NONE))).toMatchObject({ width: 1920, height: 1080 });
  });
  it("says nothing when the turn can't be read, or it is no video", () => {
    expect(videoSize(turned(NONE, NONE, NONE, NONE))).toBeNull();
    expect(videoSize(turned(ONE, ONE, MINUS, ONE))).toBeNull();
    expect(videoSize(png(640, 480))).toBeNull();
  });
});

describe("a video's own header", () => {
  it("gives the length and size, wherever the header sits", () => {
    expect(videoInfo(mp4(ftyp(), moov(mvhd(), film)))).toEqual(good);
    expect(videoInfo(mp4(ftyp(), box("mdat", zeros(50_000)), moov(mvhd(), film)))).toEqual(good);
    expect(videoInfo(mp4(ftyp("mp42"), box("free"), moov(mvhd(), sound, film)))).toEqual({ ...good, audio: true });
    expect(VIDEO_MIMES).toEqual(["video/mp4", "video/quicktime"]);
  });
  it("knows every brand it takes, and no other", () => {
    for (const b of ["isom", "iso2", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "M4V ", "qt  ", "MSNV"]) expect(videoInfo(mp4(ftyp(b), moov(mvhd(), film))), b).toEqual(good);
    for (const b of ["heic", "avif", "M4A ", "crx ", "ISOM", "\0\0\0\0"]) expect(videoInfo(mp4(ftyp(b), moov(mvhd(), film))), b).toBeNull();
  });
  it("reads the long form of the headers, a 64-bit box and a last box with no size", () => {
    expect(videoInfo(mp4(ftyp(), moov(mvhd1(600, be64(8760)), box("trak", tkhd1(1080, 1920), box("mdia", hdlr("vide"))))))).toEqual(good);
    const wide = [...be32(1), ...word("mdat"), ...be64(116), ...zeros(100)];
    expect(videoInfo(mp4(ftyp(), wide, moov(mvhd(), film)))).toEqual(good);
    expect(videoInfo(raw(ftyp(), moov(mvhd(), film), [...be32(0), ...word("mdat"), ...zeros(40)]))).toEqual(good);
    expect(videoInfo(raw(ftyp(), mdat, [...be32(0), ...moov(mvhd(), film).slice(4)]))).toEqual(good);
  });
  it("reads a file that sits inside a larger buffer", () => {
    const file = mp4(ftyp(), moov(mvhd(), film)), room = new Uint8Array(file.length + 200).fill(255);
    room.set(file, 100);
    expect(videoInfo(room.subarray(100, 100 + file.length))).toEqual(good);
  });
  it("refuses what isn't a video at all", () => {
    for (const b of [text("<!doctype html><html><script>alert(1)</script></html>"), text(`<svg xmlns="http://www.w3.org/2000/svg"></svg>`), png(640, 480), jpeg(300, 200), new Uint8Array(0), new Uint8Array(7), new Uint8Array(4096)]) expect(videoInfo(b)).toBeNull();
    // The header has to come first.
    expect(videoInfo(mp4(moov(mvhd(), film), ftyp()))).toBeNull();
    expect(videoInfo(mp4(box("ftyp", word("iso")), moov(mvhd(), film)))).toBeNull();
    expect(videoInfo(mp4(ftyp()))).toBeNull();
  });
  it("refuses a file with nothing in it to play", () => {
    expect(videoInfo(raw(ftyp(), moov(mvhd(), film)))).toBeNull();
    expect(videoInfo(raw(ftyp(), moov(mvhd(), film), box("mdat")))).toBeNull();
    expect(videoInfo(raw(ftyp(), box("mdat"), moov(mvhd(), film), mdat))).toEqual(good);
  });
  it("refuses a file cut off anywhere, and never throws", () => {
    const whole = raw(ftyp(), moov(mvhd(), film, sound), box("mdat", zeros(64)));
    expect(videoInfo(whole)).toEqual({ ...good, audio: true });
    for (let n = 0; n < whole.length; n++) expect(videoInfo(whole.subarray(0, n)), `${n} bytes`).toBeNull();
    // A few stray bytes after the last whole box are too short to be a box, so they are passed over.
    expect(videoInfo(raw([...whole], zeros(7)))).toEqual({ ...good, audio: true });
  });
  it("refuses boxes that lie about their size", () => {
    const after = moov(mvhd(), film);
    expect(videoInfo(mp4(ftyp(), [...be32(4), ...word("free")], after))).toBeNull();
    expect(videoInfo(mp4(ftyp(), [...be32(0xffffffff), ...word("free")], after))).toBeNull();
    expect(videoInfo(mp4(ftyp(), [...be32(1), ...word("free"), ...be64(8)], after))).toBeNull();
    expect(videoInfo(mp4(ftyp(), [...be32(1), ...word("free"), ...be32(0xffffffff), ...be32(0xffffffff)], after))).toBeNull();
    expect(videoInfo(mp4(ftyp(), [...be32(1), ...word("free")]))).toBeNull();
    // A box inside may not reach past the one that holds it, nor say it has no size.
    const past = [...film]; past.splice(0, 4, ...be32(film.length + 40));
    expect(videoInfo(mp4(ftyp(), moov(mvhd(), past), box("free", zeros(100))))).toBeNull();
    const none = [...film]; none.splice(0, 4, ...be32(0));
    expect(videoInfo(mp4(ftyp(), moov(mvhd(), none)))).toBeNull();
    // Headers too short for what they should hold.
    expect(videoInfo(mp4(ftyp(), moov(box("mvhd", be32(0), zeros(8)), film), box("free", zeros(100))))).toBeNull();
    expect(videoInfo(mp4(ftyp(), moov(mvhd(), box("trak", box("tkhd", be32(7)), box("mdia", hdlr("vide")))), box("free", zeros(100))))).toBeNull();
    expect(videoInfo(mp4(ftyp(), moov(mvhd(), box("trak", tkhd(1080, 1920), box("mdia", box("hdlr", zeros(4))))), box("free", zeros(100))))).toBeNull();
    // A version nobody has defined.
    expect(videoInfo(mp4(ftyp(), moov(box("mvhd", be32(9 << 24), zeros(8), be32(1000), be32(14600), zeros(80)), film)))).toBeNull();
  });
  it("refuses two headers that could tell two stories", () => {
    expect(videoInfo(mp4(ftyp(), moov(mvhd(), film), moov(mvhd(1000, 9_000_000), film)))).toBeNull();
    expect(videoInfo(mp4(ftyp(), moov(mvhd(), mvhd(1000, 9_000_000), film)))).toBeNull();
    expect(videoInfo(mp4(ftyp(), moov(mvhd(), film, trak("vide", 5000, 1000))))).toBeNull();
    expect(videoInfo(mp4(ftyp(), moov(mvhd(), box("trak", tkhd(100, 100), tkhd(9000, 100), box("mdia", hdlr("vide"))))))).toBeNull();
  });
  it("refuses sound alone, a size or a length it can't show", () => {
    expect(videoInfo(mp4(ftyp(), moov(mvhd(), sound)))).toBeNull();
    expect(videoInfo(mp4(ftyp(), moov(mvhd())))).toBeNull();
    expect(videoInfo(mp4(ftyp(), moov(film)))).toBeNull();
    for (const [w, h] of [[5000, 1000], [1000, 4097], [15, 100], [100, 0]] as const) expect(videoInfo(mp4(ftyp(), moov(mvhd(), trak("vide", w, h)))), `${w}x${h}`).toBeNull();
    for (const [w, h] of [[16, 4096], [4096, 16]] as const) expect(videoInfo(mp4(ftyp(), moov(mvhd(), trak("vide", w, h))))).toMatchObject({ width: w, height: h });
    expect(videoInfo(mp4(ftyp(), moov(mvhd(0, 100), film)))).toBeNull();
    expect(videoInfo(mp4(ftyp(), moov(mvhd(1000, 0), film)))).toBeNull();
    // All ones means the length isn't known.
    expect(videoInfo(mp4(ftyp(), moov(mvhd(1000, 0xffffffff), film)))).toBeNull();
    expect(videoInfo(mp4(ftyp(), moov(mvhd1(1000, [...be32(0xffffffff), ...be32(0xffffffff)]), film)))).toBeNull();
  });
  it("gives up on a file of endless small boxes, at the top or inside, and is quick about it", () => {
    const many = (n: number) => { const b = new Uint8Array(n * 8); for (let i = 0; i < n; i++) b.set([0, 0, 0, 8, 102, 114, 101, 101], i * 8); return b; };
    const join = (...p: (Uint8Array | Bytes)[]) => { const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let at = 0; for (const x of p) { out.set(x, at); at += x.length; } return out; };
    const head = moov(mvhd(), film), few = many(9000), lots = many(3_000_000), began = performance.now();
    expect(videoInfo(join(ftyp(), few, head, mdat))).toEqual(good);
    expect(videoInfo(join(ftyp(), lots, head, mdat))).toBeNull();
    expect(videoInfo(join(ftyp(), be32(lots.length + 8), word("moov"), lots, mdat))).toBeNull();
    // Boxes nested far deeper than any video needs are never entered.
    let deep: Bytes = []; for (let i = 0; i < 2000; i++) deep = [...be32(deep.length + 8), ...word("moov"), ...deep];
    expect(videoInfo(mp4(ftyp(), deep))).toBeNull();
    expect(performance.now() - began).toBeLessThan(2000);
  });
  it("says when a video is too long", () => {
    expect(videoRefusal({ seconds: 1200 })).toBe("The video is 20:00 long. A video can be 60 seconds at most.");
    expect(videoRefusal({ seconds: 60.6 })).toBe("The video is 1:01 long. A video can be 60 seconds at most.");
    expect(videoRefusal({ seconds: 60.4 })).toBeNull();
    expect(videoRefusal({ seconds: 60.5 })).toBeNull();
  });
});

describe("the frames of a video", () => {
  it("come each second at first, then every three", () => {
    expect(frameTimes(14.6)).toEqual([0, 1, 2, 3, 6, 9, 12]);
    expect(frameTimes(2.5)).toEqual([0, 1, 2]);
    expect(frameTimes(6)).toEqual([0, 1, 2, 3]);
    expect(frameTimes(0.4)).toEqual([0]);
    expect(frameTimes(60)).toHaveLength(22);
    expect(frameTimes(600)).toHaveLength(24);
    for (const odd of [0, -5, NaN]) expect(frameTimes(odd)).toEqual([0]);
    expect(frameTimes(Infinity)).toHaveLength(24);
  });
  const frame = (at: number, over: Partial<SceneFile> = {}): SceneFile => ({ name: `frame-${at}.jpg`, mime: "image/jpeg", from: "clip.mp4", at, bytes: jpeg(300, 200), ...over });
  it("are given in order, only this video's and only those that can be shown", () => {
    const files = [frame(9), frame(0), frame(2, { bytes: text("<svg/>") }), frame(4, { bytes: png(300, 200) }), frame(1, { from: "other.mp4" }), frame(3, { bytes: new Uint8Array(0), late: true }), frame(10),
      { name: "clip.mp4", mime: "video/mp4", bytes: new Uint8Array(4) }, { name: "a.jpg", mime: "image/jpeg", from: "clip.mp4", bytes: jpeg(9, 9) }];
    expect(framesOf(files, "clip.mp4").map((f) => f.at)).toEqual([0, 4, 9, 10]);
    expect(files[0]!.at).toBe(9);
    expect(framesOf([], "clip.mp4")).toEqual([]);
  });
  it("a picture is shown only when it is one, of a sane size", () => {
    expect(shown({ bytes: jpeg(300, 200), mime: "image/jpeg" })).toBe(true);
    expect(shown({ bytes: text("<svg xmlns='http://www.w3.org/2000/svg'/>"), mime: "image/png" })).toBe(false);
    expect(shown({ bytes: png(30_000, 30_000), mime: "image/png" })).toBe(false);
  });
});

const SRT = "1\r\n00:00:00,500 --> 00:00:02,000\r\nHello there\r\n\r\n2\r\n00:00:02,000 --> 00:00:04,250\r\nTwo lines\r\nof words\r\n\r\n3\r\n00:01:05,000 --> 00:01:06,000\r\n2026\r\n";
const VTT = "\uFEFFWEBVTT Kind: captions\n\nNOTE made by hand\nnot said\n\nSTYLE\n::cue { color: red }\n\nintro\n00:00.500 --> 00:02.000 align:start position:0% line:90%\n<b>Hello</b> there\n\n00:00:02.000 --> 00:00:04.250\n<v Ann>Two lines</v>\n<00:00:03.000><c.loud>of words</c>\n\n01:05.000 --> 01:06.000\n2026\n";
const three: Cue[] = [{ from: 0.5, to: 2, text: "Hello there" }, { from: 2, to: 4.25, text: "Two lines of words" }, { from: 65, to: 66, text: "2026" }];
const one = (words: string) => cuesOf(`00:00:00,000 --> 00:00:01,000\n${words}`, 10)[0]?.text;

describe("captions", () => {
  it("reads SRT and WebVTT alike", () => {
    expect(cuesOf(SRT, 90)).toEqual(three);
    expect(cuesOf(VTT, 90)).toEqual(three);
    expect(cuesOf(SRT, 10)).toEqual(three.slice(0, 2));
  });
  it("reads cues with no empty line between them, out of order or ending before they start", () => {
    expect(cuesOf("1\n00:00:03,000 --> 00:00:04,000\nlater\n2\n00:00:01,000 --> 00:00:02,000\nsooner\n3\n00:00:09,000 --> 00:00:05,000\nnever", 10)).toEqual([{ from: 1, to: 2, text: "sooner" }, { from: 3, to: 4, text: "later" }]);
  });
  it("takes text with no readable time as plain lines", () => {
    expect(cuesOf("First line\n\nSecond line", 10)).toEqual([{ from: 0, to: 5, text: "First line" }, { from: 5, to: 10, text: "Second line" }]);
    expect(cuesOf("1\n00:0x:99 --> banana\nHello\n\n2\n99:99:99 --> 1\nBye", 10).map((c) => c.text)).toEqual(["Hello", "Bye"]);
    expect(cuesOf("NOTE this down", 10).map((c) => c.text)).toEqual(["NOTE this down"]);
    for (const s of ["", " \n\n ", "WEBVTT", "-->", "\u200b"]) expect(cuesOf(s, 10)).toEqual([]);
    for (const n of [0, -1, NaN]) expect(cuesOf("Hello", n)).toEqual([]);
  });
  it("leaves no markup, however it is hidden, and keeps the words", () => {
    expect(one("<script>alert(1)</script>")).toBe("alert(1)");
    expect(one("<scr<b>ipt>alert(1)</scr</b>ipt>")).toBe("alert(1)");
    expect(one("<<b>script>alert(1)")).toBe("alert(1)");
    expect(one("<\u200bscript>alert(1)")).toBe("alert(1)");
    expect(one("&lt;script&gt;alert(1)")).toBe("alert(1)");
    expect(one("<{\\an8}script>alert(1)")).toBe("alert(1)");
    expect(one("{\\an8}{\\pos(10,20)}Up here")).toBe("Up here");
    expect(one(`Shop <a href="https://bad.example/?x=1">now</a>`)).toBe("Shop now");
    expect(one("Look <img src=x onerror=alert(1)")).toBe("Look img src=x onerror=alert(1)");
    expect(one("<b\nclass=x>Hi")).toBe("Hi");
    expect(cuesOf("<script>alert(1)</script>", 10)[0]!.text).toBe("alert(1)");
    // Signs that open no tag are words.
    expect(one("I <3 you, 2 < 5 > 1 &amp; {really}")).toBe("I <3 you, 2 < 5 > 1 & {really}");
    // Read once, not twice.
    expect(one("&amp;lt;b&amp;gt;")).toBe("&lt;b&gt;");
  });
  it("leaves no hidden characters, and no harm to emoji or other scripts", () => {
    expect(one("a\u0000b\u0007c\u202Ed\u2066e\u200Bf\u00ADg\uFEFFh\u{E0041}\u{E0101}\u3164\uD800i")).toBe("abcdefghi");
    expect(one("a\u200Db\u200Cc")).toBe("abc");
    expect(one("👩\u200D🚀 ❤\uFE0F")).toBe("👩\u200D🚀 ❤\uFE0F");
    expect(one("می\u200Cخواهم שלום")).toBe("می\u200Cخواهم שלום");
  });
  it("stops at 200 cues of 200 characters", () => {
    expect(cuesOf(Array.from({ length: 500 }, (_, i) => `Line ${i}`).join("\n"), 60)).toHaveLength(200);
    const timed = Array.from({ length: 500 }, (_, i) => `00:00:0${i % 10},000 --> 00:00:10,000\nLine ${i}`).join("\n\n");
    expect(cuesOf(timed, 60)).toHaveLength(200);
    expect(one("x".repeat(900))).toHaveLength(200);
    const cut = one("👩\u200D🚀".repeat(100))!;
    expect(cut.length).toBeLessThanOrEqual(200);
    expect(cut.endsWith("👩\u200D🚀")).toBe(true);
    expect((one("e" + "\u0301".repeat(5000)) ?? "").length).toBeLessThanOrEqual(200);
  });
  it("stays quick with a file made to be slow", () => {
    const began = performance.now(), n = 900_000;
    for (const s of ["<".repeat(n), "<a".repeat(n / 2), "<".repeat(n / 2) + ">".repeat(n / 2), "{\\".repeat(n / 2), "&".repeat(n), " ".repeat(n) + "x", "\n".repeat(n), "0:".repeat(n / 2), "00:00:00,000 --> 00:00:01,000\n".repeat(n / 30), "\u200D".repeat(n), "x".repeat(20_000_000)]) {
      cuesOf(s, 60);
      cuesOf(`00:00:00,000 --> 00:00:01,000\n${s}`, 60);
    }
    expect(performance.now() - began).toBeLessThan(8000);
  });
  it("gives the words of a stretch", () => {
    const cues: Cue[] = [{ from: 0, to: 2, text: "One" }, { from: 1, to: 4, text: "two" }, { from: 5, to: 6, text: "three" }];
    expect(cueAt(cues, 1, 2)).toBe("One two");
    expect(cueAt(cues, 2, 3)).toBe("two");
    expect(cueAt(cues, 4, 5)).toBe("");
  });
});

describe("what is said", () => {
  const said = (json: string, over: Partial<SceneFile> = {}): SceneFile[] => [{ name: "speech.json", mime: "application/json", from: "clip.mp4", bytes: text(json), ...over }];
  it("is read back as cues, with the same cuts", () => {
    expect(speechOf(said(JSON.stringify(three)), "clip.mp4")).toEqual(three);
    expect(speechOf(said(JSON.stringify(three)), "other.mp4")).toEqual([]);
    expect(speechOf(said(JSON.stringify(three), { from: undefined }), "clip.mp4")).toEqual([]);
    expect(speechOf(said(`[{"from":0,"to":1,"text":"<b>Hi</b>\\u202e","more":1}]`), "clip.mp4")).toEqual([{ from: 0, to: 1, text: "Hi" }]);
    expect(speechOf(said(JSON.stringify(Array.from({ length: 300 }, (_, i) => ({ from: i, to: i + 1, text: "x".repeat(300) })))), "clip.mp4").map((c) => c.text.length)).toEqual(new Array(200).fill(200));
  });
  it("is nothing when it isn't a list of cues", () => {
    for (const json of ["not json", "", "null", "{}", "[null]", `[{"from":"a"}]`, `[{"from":0,"to":1}]`, `[{"from":0,"to":1,"text":2}]`, `[{"from":0,"to":1e999,"text":"x"}]`, `[{"from":0,"to":1,"text":"ok"},3]`, "[".repeat(200_000)]) expect(speechOf(said(json), "clip.mp4"), json.slice(0, 40)).toEqual([]);
    expect(speechOf(said("", { bytes: new Uint8Array([255, 254, 0]) }), "clip.mp4")).toEqual([]);
  });
});

describe("which scene draws a subject", () => {
  const subject = (type: Subject["type"], over: Partial<Subject> = {}): Subject => ({ type, title: "Spring <sale>", files: [], fields: {}, ...over });
  it("a feed, an article, a profile and screens each have their own", () => {
    for (const type of ["socialAd", "socialPost", "banner", "profile", "prototype"] as const) {
      const s = scene(subject(type), [], "phone");
      // The feed's tab says "Feed": the test's own title would tell a viewer which post is under test.
      if (type.startsWith("social")) expect(s.html, type).toContain("<title>Feed</title>");
      // Not the page scene, which writes the title as a heading.
      expect(s.html, type).not.toContain("<h1>Spring");
      expect(s.html, type).not.toContain("<script");
    }
  });
  it("an email and a search ad keep theirs", () => {
    expect(scene(subject("newsletter", { text: "Hello" }), [], "desktop").read).toBe("/email");
    expect(scene(subject("searchAd", { title: "plumber", fields: { headlines: "One\nTwo\nThree", descriptions: "A\nB", finalUrl: "https://larkfield.example/", seed: "one" } }), [], "desktop").files.has("/ad/own")).toBe(true);
    expect(scene(subject("page"), [], "desktop").html).toContain("<h1>Spring");
  });
});
