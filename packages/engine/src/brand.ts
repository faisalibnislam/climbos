// A team's own look, on its emails to people outside climbOS and on everything it shares: what can be set, the limits, the fonts, and the helpers that emails and pages share.
// Without anything else of the engine, since the backend keeps the look and builds emails from it.

/** A key of FONTS, "own" for a file of the team's, or "usual" for what the medium uses by itself, such as Georgia for headings in emails and Inter in reports. */
export type FontId = string;
export type Face = { name: string; fallback: "serif" | "sans" | "mono"; weights: readonly number[]; /** What climbOS serves. Null for one that every computer has. */ file: string | null; /** Its bold, when one file doesn't hold every weight. */ bold?: string };
const WEIGHTS = [400, 500, 600, 700] as const, PLAIN = [400, 700] as const;
const served = (fallback: Face["fallback"], names: string[]) => names.map((name): [string, Face] => { const id = name.toLowerCase().replaceAll(" ", "-"); return [id, { name, fallback, weights: WEIGHTS, file: `${id}.woff2` }]; });
const everywhere = (fallback: Face["fallback"], names: string[]) => names.map((name): [string, Face] => [name.toLowerCase().replaceAll(" ", "-"), { name, fallback, weights: PLAIN, file: null }]);
/** Free ones (Google Fonts), which each come as one file with every weight in it (Poppins as two), then the ones every computer has. */
export const FONTS: Record<string, Face> = Object.fromEntries([
  ...served("serif", ["Playfair Display", "Lora", "Merriweather", "Source Serif 4", "EB Garamond", "Crimson Pro", "Newsreader", "Fraunces", "Bitter", "Roboto Slab", "Noto Serif", "Literata"]),
  ...served("sans", ["Inter", "Roboto", "Open Sans", "Montserrat", "Raleway", "Nunito Sans", "Work Sans", "Source Sans 3", "DM Sans", "Manrope", "Plus Jakarta Sans", "Outfit", "Figtree", "Rubik", "Public Sans", "Libre Franklin", "Space Grotesk"]),
  ["poppins", { name: "Poppins", fallback: "sans", weights: PLAIN, file: "poppins.woff2", bold: "poppins-bold.woff2" }],
  ...served("mono", ["JetBrains Mono", "Roboto Mono"]),
  ...everywhere("serif", ["Georgia", "Times New Roman"]), ...everywhere("sans", ["Arial", "Verdana", "Tahoma", "Trebuchet MS"]), ...everywhere("mono", ["Courier New"]),
]);
const isFont = (id: unknown): id is FontId => typeof id === "string" && Object.hasOwn(FONTS, id);

/** The emails to people outside climbOS: a client's new report, confirm an audit, the audit is ready, confirm an address for audit requests. */
export const EMAILS = ["report", "start", "ready", "hear"] as const;
export type EmailKind = (typeof EMAILS)[number];
export type Wording = { subject: string; heading: string; message: string; button: string };
export const SOCIAL = ["linkedin", "instagram", "facebook", "x", "youtube", "tiktok", "website"] as const;
export type Look = {
  logo: { show: "wide" | "square" | "name"; /** Pixels, 18 to 60. */ height: number; align: "left" | "center"; /** On a white plate. */ plate: boolean };
  heading: FontId; text: FontId;
  color: { header: string; button: string; ink: string; paper: string; page: string };
  /** Of the paper. Smaller things on it, such as a button, are at most 8. */
  corners: 0 | 4 | 8 | 12; header: "color" | "white" | "banner";
  email: { signName: string; signRole: string; address: string; social: { kind: (typeof SOCIAL)[number]; url: string }[] };
  report: { intro: string; /** The parts that were moved. Any other stands at its usual place. */ order: string[]; button: { label: string; url: string } | null };
};
export const LIMITS = { subject: 120, heading: 90, message: 1200, button: 30, intro: 600, label: 30, sign: 80, address: 200, social: 6 } as const;
/** The pictures of a look. `wide` is the horizontal logo; the dark ones are for dark backgrounds. */
export const PICTURES = ["wide", "wideDark", "square", "squareDark", "banner", "icon", "preview"] as const;
export type Picture = (typeof PICTURES)[number];
/** What is known of a kept picture without looking at it: its size, and its color on average. No color for one with a background of its own. */
export type Drawn = { width: number; height: number; shade?: string };

const HEX = /^#[0-9a-f]{6}(?!\n)$/i;
/** What emails and pages look like today, in the team's color. */
export const usualLook = (color: string): Look => {
  const own = HEX.test(color) ? color.toLowerCase() : "#4d6043";
  return {
    logo: { show: "wide", height: 30, align: "left", plate: true }, heading: "usual", text: "usual",
    color: { header: own, button: own, ink: "#2b2f28", paper: "#ffffff", page: "#f2f2f0" }, corners: 12, header: "color",
    email: { signName: "", signRole: "", address: "", social: [] }, report: { intro: "", order: [], button: null },
  };
};

/** Something that was typed and can't be used. The message is for the person who typed it. */
export class LookError extends Error {}
/** Typed words, without what can't be seen, on one line unless `lines`, and never cut through a character. */
export const tidy = (typed: string, most: number, lines = false) => {
  const flat = typed.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " "), t = (lines ? flat.replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n") : flat.replace(/\s+/g, " ")).trim();
  return t.length <= most ? t : t.slice(0, most).replace(/[\ud800-\udbff]$/, "").replace(/\u200d$/, "").trim();
};
const isAddress = (url: string) => { if (url.length > 300 || !/^https:\/\/[^\s"'<>\\]+$/.test(url)) return false; try { const u = new URL(url); return u.hostname.includes(".") && !u.username && !u.password; } catch { return false; } };

type Bag = Record<string, unknown>;
const bag = (v: unknown): Bag => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Bag) : {});
/** What was typed under this name, or undefined. Never something every object has. */
const at = (b: Bag, key: string) => (Object.hasOwn(b, key) ? b[key] : undefined);
const oneOf = <T>(all: readonly T[], typed: unknown, before: T): T => (all.includes(typed as T) ? (typed as T) : before);

/** One part of a look, or all of it, over the look before. What isn't known is dropped, a number or text too long is cut to size, and a bad color or address is a LookError. */
export function cleanLook(typed: unknown, before: Look): Look {
  const t = bag(typed), logo = bag(at(t, "logo")), color = bag(at(t, "color")), email = bag(at(t, "email")), report = bag(at(t, "report"));
  const font = (id: unknown, was: FontId) => (id === "own" || id === "usual" || isFont(id) ? (id as FontId) : was);
  const words = (b: Bag, key: string, most: number, was: string, lines = false) => { const v = at(b, key); return typeof v === "string" ? tidy(v, most, lines) : was; };
  const shade = (key: keyof Look["color"]) => { const v = at(color, key); if (v === undefined) return before.color[key]; if (typeof v !== "string" || !HEX.test(v)) throw new LookError("Use # and six digits or letters for a color, such as #1f6feb."); return v.toLowerCase(); };
  const height = at(logo, "height"), plate = at(logo, "plate"), social = at(email, "social"), order = at(report, "order");
  return {
    logo: {
      show: oneOf(["wide", "square", "name"] as const, at(logo, "show"), before.logo.show), align: oneOf(["left", "center"] as const, at(logo, "align"), before.logo.align),
      height: typeof height === "number" && Number.isFinite(height) ? Math.min(60, Math.max(18, Math.round(height))) : before.logo.height, plate: typeof plate === "boolean" ? plate : before.logo.plate,
    },
    heading: font(at(t, "heading"), before.heading), text: font(at(t, "text"), before.text),
    color: { header: shade("header"), button: shade("button"), ink: shade("ink"), paper: shade("paper"), page: shade("page") },
    corners: oneOf([0, 4, 8, 12] as const, at(t, "corners"), before.corners), header: oneOf(["color", "white", "banner"] as const, at(t, "header"), before.header),
    email: {
      signName: words(email, "signName", LIMITS.sign, before.email.signName), signRole: words(email, "signRole", LIMITS.sign, before.email.signRole), address: words(email, "address", LIMITS.address, before.email.address, true),
      social: Array.isArray(social) ? social.flatMap(link).slice(0, LIMITS.social) : before.email.social,
    },
    report: {
      intro: words(report, "intro", LIMITS.intro, before.report.intro, true), button: button(at(report, "button"), before.report.button),
      // Each kind of page has parts of its own, so a page looks for the names it knows.
      order: Array.isArray(order) ? [...new Set(order.filter((p): p is string => typeof p === "string" && /^[a-z]{1,30}$/i.test(p)))].slice(0, 30) : before.report.order,
    },
  };
}
/** A social link. A row nobody filled in yet is left out. */
function link(typed: unknown): Look["email"]["social"] {
  const b = bag(typed), kind = SOCIAL.find((k) => k === at(b, "kind")), url = at(b, "url");
  if (!kind || typeof url !== "string" || !url.trim()) return [];
  if (!isAddress(url.trim())) throw new LookError("Each social link needs a full address that starts with https://.");
  return [{ kind, url: url.trim() }];
}
function button(typed: unknown, before: Look["report"]["button"]): Look["report"]["button"] {
  if (typed === null) return null;
  const b = bag(typed), label = at(b, "label"), url = at(b, "url");
  if (typeof label !== "string" || typeof url !== "string") return before;
  const says = tidy(label, LIMITS.label), to = url.trim();
  if (!says && !to) return null;
  if (!isAddress(to)) throw new LookError("The button in a report needs a full address that starts with https://.");
  if (!says) throw new LookError("Type what the button in a report says.");
  return { label: says, url: to };
}

const light = (hex: string) => { const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }) as [number, number, number]; return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
/** How well one color reads on another, from 1 to 21 (WCAG). Text needs 4.5. */
export const contrast = (a: string, b: string) => { const [x, y] = [light(a), light(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
/** Black or white words, whichever read better on this color. */
export const readable = (ground: string): "#161815" | "#ffffff" => (contrast("#161815", ground) > contrast("#ffffff", ground) ? "#161815" : "#ffffff");

/** The first color with this share of the second in it, for quiet words and thin lines that fit both. */
export const mix = (a: string, b: string, share: number) => `#${[1, 3, 5].map((i) => { const [x, y] = [a, b].map((c) => parseInt(c.slice(i, i + 2), 16)) as [number, number]; return Math.round(x + (y - x) * share).toString(16).padStart(2, "0"); }).join("")}`;

/** Under this a logo can't be told from what it stands on. */
const SHOWS = 2;
/** The logo for this ground, where it shows: as the team chose, else with or without the white plate. Null for the name instead. `colored` is a header in the team's color. */
export function logoOn(b: { pictures: Partial<Record<Picture, string>>; drawn: Partial<Record<Picture, Drawn>> }, { logo }: Look, ground: string, colored: boolean): { src: string; plate: boolean; known?: Drawn } | null {
  if (logo.show === "name") return null;
  const light: Picture = logo.show, dark: Picture = logo.show === "wide" ? "wideDark" : "squareDark";
  const on = (surface: string, plate: boolean) => {
    for (const picture of readable(surface) === "#ffffff" ? [dark, light] : [light, dark]) {
      const src = b.pictures[picture], known = b.drawn[picture], shade = known ? known.shade : picture === dark ? "#ffffff" : "#161815";
      if (src && (!shade || contrast(shade, surface) >= SHOWS)) return { src, plate, known };
    }
    return null;
  };
  // The plate is there for a header in a color. On white or on the paper it would only be a box, unless nothing else shows the logo.
  const bare = () => on(ground, false), plated = () => (ground === "#ffffff" ? null : on("#ffffff", true));
  return logo.plate && colored ? (plated() ?? bare()) : (bare() ?? plated());
}
/** A color for words that everyone must be able to read, as quiet as it can be. */
export const quietOn = (paper: string, ink: string) => [mix(ink, paper, 0.3), ink].find((c) => contrast(c, paper) >= 4.5) ?? readable(paper);

const AFTER = { serif: ["Georgia", "Times New Roman", "serif"], sans: ["Arial", "Helvetica", "sans-serif"], mono: ["Courier New", "Courier", "monospace"] } as const;
/** A CSS font-family with what to use where the font doesn't load, as in Gmail and Outlook. `usual` is the family the medium uses by itself, and `own` the name of the team's file. In single quotes, so it fits a style attribute. */
export const stack = (font: FontId, usual: string, own?: string): string => {
  const face = isFont(font) ? FONTS[font]! : null, theirs = font === "own" ? fontName(own ?? "") : "";
  if (!face && !theirs) return usual;
  // An own name is always quoted, since it may be a word that means something in CSS.
  return [...(theirs ? [`'${theirs}'`] : []), ...[...new Set([...(face ? [face.name] : []), ...AFTER[face?.fallback ?? "sans"]])].map((n) => (/^[a-z-]+$/i.test(n) ? n : `'${n}'`))].join(",");
};
/** A font's name with nothing in it that could end a style. */
export const fontName = (typed: string) => tidy(typed.replace(/[^\p{L}\p{N} _-]/gu, ""), 60);

/** What a team's own wording may leave open. */
export const BLANKS = ["name", "site", "grade", "score", "summary", "company"] as const;
export type Blank = (typeof BLANKS)[number];
/** The blanks each email has something for. Any other stays empty in it. */
export const BLANKS_OF: Record<EmailKind, readonly Blank[]> = { report: ["site", "grade", "score", "summary", "company"], start: ["name", "site", "company"], ready: BLANKS, hear: ["site", "company"] };
/** Fills in the blanks once, so a value that looks like a blank stays a value. An unknown blank stays as typed, and one without a value takes the space before it with it. It gives plain text: whoever puts it in HTML escapes it. */
export const fill = (text: string, values: Partial<Record<(typeof BLANKS)[number], string>>): string => text.replace(/( ?)\{([a-z]+)\}/g, (all, space: string, blank: string) => {
  const known = BLANKS.find((b) => b === blank);
  if (!known) return all;
  return values[known]?.trim() ? space + values[known] : "";
});
