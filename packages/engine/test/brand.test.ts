// A team's own look: what may be set, what is dropped, cut or refused, and the helpers every email and page shares.
import { describe, expect, test } from "vitest";
import { BLANKS, cleanLook, contrast, fill, FONTS, LIMITS, LookError, mix, PICTURES, readable, stack, usualLook, type Look } from "../src/brand.ts";

const usual = usualLook("#1F6FEB");
const refused = (part: unknown) => { try { cleanLook(part, usual); return "ok"; } catch (e) { expect(e).toBeInstanceOf(LookError); return (e as Error).message; } };
const COLOR = "Use # and six digits or letters for a color, such as #1f6feb.";

describe("the usual look", () => {
  test("is what an email looks like today, in the team's color", () => {
    expect(usual).toMatchObject({
      logo: { show: "wide", height: 30, align: "left", plate: true }, heading: "usual", text: "usual", corners: 12, header: "color",
      color: { header: "#1f6feb", button: "#1f6feb", ink: "#2b2f28", paper: "#ffffff", page: "#f2f2f0" },
      email: { signName: "", signRole: "", address: "", social: [] }, report: { intro: "", order: [], button: null },
    });
    // An old row may hold something that isn't a color. The emails fall back to this green too.
    expect(usualLook("green").color.header).toBe("#4d6043");
  });
  test("names no font, so one that was chosen is told apart from what each medium uses by itself", () => {
    for (const part of ["heading", "text"] as const) {
      expect(cleanLook({ [part]: "georgia" }, usual)[part]).toBe("georgia"); expect(cleanLook({ [part]: "inter" }, usual)[part]).toBe("inter");
      expect(cleanLook({ [part]: "usual" }, { ...usual, [part]: "lora" })).toEqual(usual); expect(cleanLook({ corners: 0 }, usual)[part]).toBe("usual");
    }
    expect(Object.hasOwn(FONTS, "usual")).toBe(false);
  });
  test("comes through unchanged, over itself and over another", () => {
    expect(cleanLook(usual, usual)).toEqual(usual); expect(cleanLook(usual, usualLook("#aa0000"))).toEqual(usual);
    expect(cleanLook(JSON.parse(JSON.stringify(usual)), usualLook("#aa0000"))).toEqual(usual);
  });
});

describe("a part", () => {
  test("changes that part and leaves the rest, and what was there before isn't touched", () => {
    const was = structuredClone(usual), one = cleanLook({ heading: "playfair-display" }, usual), two = cleanLook({ color: { button: "#AA0000" } }, one), three = cleanLook({ logo: { height: 44 }, email: { signName: "Ann" } }, two);
    expect(three).toEqual({ ...usual, heading: "playfair-display", color: { ...usual.color, button: "#aa0000" }, logo: { ...usual.logo, height: 44 }, email: { ...usual.email, signName: "Ann" } });
    expect(usual).toEqual(was);
  });
  test("every setting can be set", () => {
    const all: Look = {
      logo: { show: "square", height: 60, align: "center", plate: false }, heading: "own", text: "lora",
      color: { header: "#111111", button: "#222222", ink: "#333333", paper: "#fefefe", page: "#eeeeee" }, corners: 0, header: "banner",
      email: { signName: "Ann Lee", signRole: "Founder", address: "1 High Street\nLeeds", social: [{ kind: "linkedin", url: "https://linkedin.com/in/ann" }] },
      report: { intro: "Hello.\n\nRead on.", order: ["findings", "overview"], button: { label: "Book a call", url: "https://airly.example/call?x=1" } },
    };
    expect(cleanLook(all, usual)).toEqual(all);
    // A list is set as a whole, and a button can be taken away.
    expect(cleanLook({ email: { social: [] }, report: { order: [], button: null } }, all)).toEqual({ ...all, email: { ...all.email, social: [] }, report: { ...all.report, order: [], button: null } });
  });
  test("what isn't known is dropped, whatever it is", () => {
    for (const odd of [undefined, null, 7, "x", [], [usual], () => 1]) expect(cleanLook(odd, usual)).toEqual(usual);
    expect(cleanLook({ x: 1, heading: "comic-sans", text: "constructor", corners: 5, header: "gradient", logo: { show: "tall", align: "right", plate: "yes", height: "big", x: 1 }, color: "red", email: 4, report: { intro: 5, order: "findings", x: 1 } }, usual)).toEqual(usual);
    expect(cleanLook(JSON.parse('{"__proto__":{"corners":0},"color":{"__proto__":{"ink":"#000000"}}}'), usual)).toEqual(usual);
    expect(cleanLook({ email: { social: [{ kind: "myspace", url: "https://x.example" }, "x", null, { kind: "x", url: " " }] } }, usual)).toEqual(usual);
  });
  test("a height stays between 18 and 60", () => {
    expect([1, 18, 31.4, 60, 900, NaN, Infinity].map((height) => cleanLook({ logo: { height } }, usual).logo.height)).toEqual([18, 18, 31, 60, 60, 30, 30]);
  });
  test("words are cut at their limits, never through a character, and stay on one line where they stand on one", () => {
    const long = "x".repeat(2000), look = cleanLook({ email: { signName: long, signRole: long, address: long }, report: { intro: long, button: { label: long, url: "https://a.example" } } }, usual);
    expect([look.email.signName, look.email.signRole, look.email.address, look.report.intro, look.report.button!.label].map((t) => t.length)).toEqual([LIMITS.sign, LIMITS.sign, LIMITS.address, LIMITS.intro, LIMITS.label]);
    expect(cleanLook({ email: { signName: `${"x".repeat(LIMITS.sign - 1)}😀` } }, usual).email.signName).toBe("x".repeat(LIMITS.sign - 1));
    expect(cleanLook({ email: { signName: "  Ann\r\n Lee\u0000 ", address: " 1 High Street \r\n Leeds " } }, usual).email).toMatchObject({ signName: "Ann Lee", address: "1 High Street\nLeeds" });
  });
  test("at most six social links, and a part of a report stands once in the order", () => {
    const social = Array.from({ length: 9 }, (_, n) => ({ kind: "website", url: `https://a.example/${n}` }));
    expect(cleanLook({ email: { social } }, usual).email.social).toEqual(social.slice(0, LIMITS.social));
    expect(cleanLook({ report: { order: ["findings", "findings", 4, "<b>", "groups"] } }, usual).report.order).toEqual(["findings", "groups"]);
  });
  test("a bad color or address is refused in a sentence", () => {
    for (const bad of ["red", "#12345", "#1234567", "#12345g", "", 5, null, "#123456;x", "#123456\n"]) expect(refused({ color: { ink: bad } })).toBe(COLOR);
    for (const bad of ["linkedin.com/in/ann", "http://a.example", "javascript:alert(1)", "https://", "https://a b.example", "https://a.example/\"x", "https://a.example/<b>", "https://ann:pw@a.example", `https://a.example/${"x".repeat(300)}`]) {
      expect(refused({ email: { social: [{ kind: "x", url: bad }] } }), bad).toBe("Each social link needs a full address that starts with https://.");
      expect(refused({ report: { button: { label: "Go", url: bad } } }), bad).toBe("The button in a report needs a full address that starts with https://.");
    }
    expect(refused({ report: { button: { label: " ", url: "https://a.example" } } })).toBe("Type what the button in a report says.");
    expect(refused({ report: { button: { label: "", url: "" } } })).toBe("ok");
  });
});

describe("fonts", () => {
  test("about thirty that climbOS serves, each a file of its own, and the ones every computer has", () => {
    const all = Object.entries(FONTS), served = all.filter(([, f]) => f.file);
    expect(served.length).toBeGreaterThanOrEqual(28); expect(served.length).toBeLessThanOrEqual(34);
    for (const [id, f] of served) expect(f.file).toBe(`${id}.woff2`);
    for (const [id, f] of all) { expect(id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/); expect(f.weights).toContain(400); expect(f.weights).toContain(700); }
    expect(new Set(all.map(([, f]) => f.name)).size).toBe(all.length); expect(Object.hasOwn(FONTS, "own")).toBe(false);
    for (const kind of ["serif", "sans", "mono"]) expect(served.some(([, f]) => f.fallback === kind)).toBe(true);
    expect([FONTS.georgia, FONTS.arial].map((f) => f!.file)).toEqual([null, null]);
  });
  const EMAIL = "'Reckless Neue',Georgia,serif", PAGE = "Inter,system-ui,sans-serif";
  test("each names what a mail app shows instead, whatever the medium uses by itself", () => {
    for (const medium of [EMAIL, PAGE]) {
      expect(stack("playfair-display", medium)).toBe("'Playfair Display',Georgia,'Times New Roman',serif"); expect(stack("inter", medium)).toBe("Inter,Arial,Helvetica,sans-serif"); expect(stack("jetbrains-mono", medium)).toBe("'JetBrains Mono','Courier New',Courier,monospace");
      expect(stack("georgia", medium)).toBe("Georgia,'Times New Roman',serif"); expect(stack("arial", medium)).toBe("Arial,Helvetica,sans-serif"); expect(stack("courier-new", medium)).toBe("'Courier New',Courier,monospace");
    }
  });
  test("the usual one is the medium's own family, as it is", () => { expect(stack("usual", EMAIL)).toBe(EMAIL); expect(stack("usual", PAGE, "Acme")).toBe(PAGE); });
  test("an own one goes by its name, which can't end the style it stands in", () => {
    expect(stack("own", EMAIL, "Acme Sans 3")).toBe("'Acme Sans 3',Arial,Helvetica,sans-serif"); expect(stack("own", EMAIL, `x';color:red}</style>"`)).toBe("'xcolorredstyle',Arial,Helvetica,sans-serif");
    for (const none of [stack("own", EMAIL), stack("own", EMAIL, "';\""), stack("gone", EMAIL), stack("toString", EMAIL)]) expect(none).toBe(EMAIL);
  });
});

describe("words on a color", () => {
  test("contrast against known pairs", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5); expect(contrast("#ffffff", "#ffffff")).toBe(1); expect(contrast("#777777", "#FFFFFF")).toBeCloseTo(4.48, 2); expect(contrast("#ffffff", "#767676")).toBeCloseTo(4.54, 2);
  });
  test("black or white, whichever reads better", () => {
    expect(["#ffffff", "#ffff00", "#c3ef88", "#ff8800"].map(readable)).toEqual(Array(4).fill("#161815")); expect(["#000000", "#112233", "#4d6043", "#1f3fae"].map(readable)).toEqual(Array(4).fill("#ffffff"));
    for (let n = 0; n < 256; n++) { const g = `#${n.toString(16).padStart(2, "0").repeat(3)}`; expect(contrast(readable(g), g)).toBe(Math.max(contrast("#161815", g), contrast("#ffffff", g))); }
  });
});

test("two colors mixed, for the quiet words and lines between them", () => {
  expect([0, 1, 0.5, 0.25].map((share) => mix("#000000", "#ffffff", share))).toEqual(["#000000", "#ffffff", "#808080", "#404040"]); expect(mix("#FF0000", "#0000ff", 0.5)).toBe("#800080");
});

describe("blanks", () => {
  test("each is filled in, as often as it stands there", () => {
    const values = Object.fromEntries(BLANKS.map((b) => [b, b.toUpperCase()]));
    expect(fill(`${BLANKS.map((b) => `{${b}}`).join("|")} {name}`, values)).toBe("NAME|SITE|GRADE|SCORE|SUMMARY|COMPANY NAME");
  });
  test("a value is never filled in itself, and nothing in it is special", () => {
    expect(fill("Hi {name}, {grade}", { name: "{grade}", grade: "{name}" })).toBe("Hi {grade}, {name}"); expect(fill("{na{site}me}", { site: "", name: "x" })).toBe("{name}");
    expect(fill("Hi {name}", { name: "$& $1 <b>\"Ann\"</b>" })).toBe("Hi $& $1 <b>\"Ann\"</b>");
  });
  test("an unknown one stays as typed, and an empty one takes the space before it", () => {
    expect(fill("Hi {name}, {nmae} { name } {Name} {toString}", {})).toBe("Hi, {nmae} { name } {Name} {toString}");
    expect(fill("Hi {name}!\n{summary}\nBye", { name: "  ", summary: "" })).toBe("Hi!\n\nBye"); expect(fill("{grade} {score} of {site}", { site: "a.example" })).toBe(" of a.example");
  });
});

test("the limits and the pictures are the agreed ones", () => {
  expect(LIMITS).toEqual({ subject: 120, heading: 90, message: 1200, button: 30, intro: 600, label: 30, sign: 80, address: 200, social: 6 });
  expect(PICTURES).toEqual(["wide", "wideDark", "square", "squareDark", "banner", "icon", "preview"]);
});
