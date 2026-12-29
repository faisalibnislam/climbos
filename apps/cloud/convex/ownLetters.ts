// The four emails that people outside climbOS get in a team's own name: a client's new report, the yes to an audit someone asked for, the audit when it is ready, and the yes to hearing about requests.
// One place for the emails that are sent, the preview in Settings and "Send me a test". Without a look and words of its own a team's emails are those of letters.ts.
// Tables, `bgcolor` and widths on pictures, since Outlook on Windows knows no max-width, round corners or background pictures, and a named font behind each one that is loaded, since Gmail and Outlook load none.
import { type BLANKS, contrast, type EmailKind, fill, fontName, FONTS, type Look, mix, type Picture, readable, SOCIAL, stack, tidy, type Wording } from "@climbos/engine/brand";
import { cut } from "./cut";
import { clientLetter, esc, ownButton, p, page, paragraphs, peekOf, SANS, SERIF, visitorLetter } from "./letters";
import type { Dress } from "./looks";

export type MailBrand = Dress & { company: string; color: string; footer: string; /** The team's own address, once it works. */ host: string | null; /** Its own words for this email. An empty field means the usual ones. */ wording: Wording | null };
/** What the blanks stand for. The company comes from the brand. */
export type Values = Partial<Record<Exclude<(typeof BLANKS)[number], "company">, string>>;
export type Detail = {
  /** The usual heading and subject of a report that isn't about a website. */ title?: string; /** The usual button, when the report is in another language. */ button?: string;
  /** Its grade as a letter and as a number. */ grade?: [string, string] | null; /** The website was tested on a saved copy. */ copy?: boolean;
  /** What to look at first, each with what to do. */ points?: readonly (readonly [string, string])[]; more?: string; /** An audit without visitors. */ checksOnly?: boolean;
};
export type OwnLetter = { brand: MailBrand; values: Values; /** Null when there is nothing to open. */ link: string | null; /** Where a client stops these emails. */ stop?: string; /** Why this person got it. */ why: string; detail?: Detail };

const COPY = "Tested on a saved copy of the website.";
/** Said whatever a team sets. */
const SIMULATED: Partial<Record<EmailKind, string>> = { report: "The visitors in this report are simulated.", ready: "The visitors in this audit are simulated. They are good at finding problems and don’t predict sales." };

/** What an email says where a team has no words of its own. */
export function usualWords(kind: EmailKind, v: Values & { company: string }, d: Detail = {}): Wording {
  const { company, site = "", summary = "" } = v;
  switch (kind) {
    case "report": { const title = d.title ?? `Website report for ${site}`; return { subject: title, heading: title, message: summary, button: "Read the report" }; }
    case "start": return { subject: `Start your audit of ${cut(site, 80)}`, heading: "Start your audit", message: `You asked ${company} for an audit of ${site}. Press the button and it starts.`, button: "Start my audit" };
    case "ready": return { subject: `Your audit of ${cut(site, 80)} is ready`, heading: "Your audit is ready", message: summary, button: d.button ?? "Read the report" };
    case "hear": return { subject: `Get audit requests from ${company}?`, heading: "Get audit requests by email?", message: `${company} wants to send you a message when someone asks for an audit on ${site}.`, button: "Yes, send them" };
  }
}

/** One of the four, as it is sent. */
export function ownLetter(kind: EmailKind, m: OwnLetter): { subject: string; html: string; text: string } {
  const { brand } = m, values = { ...m.values, company: brand.company }, usual = usualWords(kind, values, m.detail);
  // Each blank is filled in once, here. From now on it is plain text, and every place that puts it in HTML escapes it.
  const typed = (key: keyof Wording) => { const w = brand.wording?.[key]; return w ? fill(w, values) : ""; }, line = (key: keyof Wording) => tidy(typed(key), 300), own: Wording = { subject: line("subject"), heading: line("heading"), message: tidy(typed("message"), 4000, true), button: line("button") };
  const say = { kind, m, own, words: { subject: own.subject || usual.subject, heading: own.heading || usual.heading, message: own.message || usual.message, button: own.button || usual.button }, simulated: m.detail?.checksOnly ? "" : (SIMULATED[kind] ?? "") };
  return { subject: say.words.subject, html: brand.look ? dressed(say, brand.look) : plain(say), text: textOf(say) };
}
type Say = { kind: EmailKind; m: OwnLetter; /** The team's own words, filled in. */ own: Wording; words: Wording; simulated: string };

/** The email of a team without a look. */
function plain({ kind, m, own, words, simulated }: Say): string {
  const { brand, link, why, detail: d = {} } = m, { company: from, color } = brand, logo = brand.pictures.wide ?? null, button = link ? ownButton(words.button, link, color) : "";
  if (kind === "report") {
    const changed = Object.values(own).some(Boolean);
    return clientLetter({ from, host: m.values.site ?? "", title: words.heading, color, logo, grade: d.grade ?? null, headline: own.message ? "" : [words.message, d.copy ? COPY : ""].filter(Boolean).join(" "), link: link ?? "", stop: m.stop ?? "",
      ...(changed ? { own: { message: [own.message, own.message && d.copy ? COPY : ""].filter(Boolean).join("\n\n"), button: own.button, why } } : {}) });
  }
  const points = (d.points ?? []).map(([t, x], n) => p(`${n + 1}. ${t}`, "font-weight:600;margin-bottom:4px;") + p(x)).join("");
  return visitorLetter({ from, color, logo, title: words.heading, peek: kind === "ready" || own.message ? peekOf(words.message) : words.message, body: (own.message ? paragraphs(own.message) : p(words.message)) + points + button + (d.more ? p(d.more) : ""), why: [why, simulated].filter(Boolean).join(" ") });
}

/** The same in plain words, for mail apps and people that want no HTML. */
function textOf({ kind, m, own, words, simulated }: Say): string {
  const { brand, link, why, stop, detail: d = {} } = m, { look } = brand, grade = d.grade ? `Grade ${d.grade[0]}, ${d.grade[1]} of 100` : "", news = `${brand.company} has a new report on ${m.values.site ?? ""}.`;
  if (kind === "report" && !look && !Object.values(own).some(Boolean)) return [news, "", ...(grade ? [`${grade}${d.copy ? ", on a saved copy" : ""}`] : []), ...(words.message ? [words.message] : []), "", `Read it: ${link}`, "", simulated, "", `Stop these emails: ${stop}`].join("\n");
  return [
    ...(kind === "report" ? [own.message || news, [grade, own.message ? "" : words.message].filter(Boolean).join("\n"), d.copy ? COPY : ""] : [words.message]),
    ...(d.points ?? []).map(([t, x], n) => `${n + 1}. ${t}\n${x}`), link ? `${words.button}: ${link}` : "", d.more,
    ...(look ? [[look.email.signName, look.email.signRole].filter(Boolean).join("\n"), brand.footer, look.email.address, look.email.social.map((s) => `${NAMES[s.kind]}: ${s.url}`).join("\n")] : []),
    simulated, why, stop ? `Stop these emails: ${stop}` : "",
  ].filter(Boolean).join("\n\n");
}
const NAMES: Record<(typeof SOCIAL)[number], string> = { linkedin: "LinkedIn", instagram: "Instagram", facebook: "Facebook", x: "X", youtube: "YouTube", tiktok: "TikTok", website: "Website" };

// An email in a team's own look

type Part = "heading" | "text";
const OUTLOOK = { serif: "Georgia,serif", sans: "Arial,sans-serif", mono: "'Courier New',monospace" } as const;
/** The families of headings and text, how heavy a heading is, and what loads the fonts. */
function fontsOf(b: MailBrand, look: Look) {
  const own = { heading: fontName(b.fonts.heading?.name ?? ""), text: fontName(b.fonts.text?.name ?? "") };
  // Two files that go by one name would be one font.
  if (look.heading === "own" && look.text === "own" && own.heading === own.text) own.text += " 2";
  const face = (part: Part) => (Object.hasOwn(FONTS, look[part]) ? FONTS[look[part]]! : null), rules = new Set<string>();
  for (const part of ["heading", "text"] as const) {
    // A file that isn't there does no harm: the next name in the family is used.
    const f = face(part), url = look[part] === "own" ? b.fonts[part]?.url : f?.file ? `${b.host ? `https://${b.host}` : (process.env.SITE_URL ?? "https://climbos.app")}/fonts/${f.file}` : undefined;
    if (url && /^https?:\/\/[^\s"'()<>\\]+$/.test(url)) rules.add(`@font-face{font-family:'${f?.name ?? own[part]}';font-style:normal;${f ? "font-weight:400 700;" : ""}font-display:swap;src:url('${url}')${f ? " format('woff2')" : ""}}`);
  }
  const kind = (part: Part) => face(part)?.fallback ?? (look[part] === "usual" && part === "heading" ? "serif" : "sans");
  const mono = kind("heading") === "mono";
  return {
    heading: stack(look.heading, SERIF, own.heading), text: stack(look.text, SANS, own.text), weight: face("heading") && kind("heading") !== "serif" ? 700 : 400, size: mono ? "34px/42px" : "40px/46px",
    // In a style of its own, since Gmail drops a whole one for a rule it doesn't know. Outlook on Windows shows Times for a font it is told to load, so it isn't told and gets one it has.
    head: `${mono ? "<style>@media (max-width:480px){.big{font-size:26px!important;line-height:32px!important}}</style>" : ""}${rules.size ? `<!--[if !mso]><!--><style>${[...rules].join("")}</style><!--<![endif]-->` : ""}<!--[if mso]><style>td,p,a{font-family:${OUTLOOK[kind("text")]}!important}h1,.h{font-family:${OUTLOOK[kind("heading")]}!important}</style><![endif]-->`,
  };
}

/** Under this a logo can't be told from what it stands on. */
const SHOWS = 2, WIDEST = 420;
/** The logo for this ground, where it shows: as the team chose, else with or without the white plate. Null for the name instead. */
function logoOn(b: MailBrand, { logo }: Look, ground: string, colored: boolean) {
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
const quietOn = (paper: string, ink: string) => [mix(ink, paper, 0.3), ink].find((c) => contrast(c, paper) >= 4.5) ?? readable(paper);
const lines = (s: string) => esc(s).replace(/\n/g, "<br>");

function dressed({ kind, m, own, words, simulated }: Say, look: Look): string {
  const { brand, link, why, stop, detail: d = {} } = m, { ink, paper } = look.color, font = fontsOf(brand, look), soft = quietOn(paper, ink), thin = mix(ink, paper, 0.86), small = Math.min(8, look.corners);
  const banner = look.header === "banner" && brand.pictures.banner, ground = banner ? paper : look.header === "white" ? "#ffffff" : look.color.header;
  // Words on the header's color are black or white. On white or on the paper they are the team's, when those can be read there.
  const top = (banner || look.header === "white") && contrast(ink, ground) >= 4.5 ? ink : readable(ground), middle = look.logo.align === "center";
  // Breaks a word that is longer than a phone is wide.
  const row = (color: string, padding: string, inside: string, more = "") => `<tr><td class="pad" bgcolor="${color}" style="background:${color};padding:${padding};word-break:break-word;overflow-wrap:anywhere;${more}">${inside}</td></tr>`;
  const para = (s: string, more = "") => `<p style="margin:0 0 18px;font:17px/27px ${font.text};color:${ink};${more}">${lines(s)}</p>`;

  const logo = logoOn(brand, look, ground, !banner && look.header !== "white"), name = `<p style="margin:0 0 28px;font:600 17px/24px ${font.text};color:${top}">${esc(brand.company)}</p>`;
  const image = () => {
    if (!logo) return "";
    const { known } = logo, H = look.logo.height, alt = `alt="${esc(brand.company)}" border="0"`, says = `font:600 17px/24px ${font.text};color:${logo.plate ? "#161815" : top}`;
    // One that was stored before its size was kept has only a height for Outlook, and keeps its shape everywhere else.
    if (!known) return `<img src="${esc(logo.src)}" height="${H}" ${alt} style="display:block;width:auto;height:auto;max-height:${H}px;max-width:220px;${says}">`;
    const width = Math.max(1, Math.min(WIDEST, Math.round((H * known.width) / known.height))), height = Math.max(1, Math.round((width * known.height) / known.width));
    return `<img src="${esc(logo.src)}" width="${width}" height="${height}" ${alt} style="display:block;width:100%;max-width:${width}px;height:auto;${says}">`;
  };
  const mark = logo ? `<table role="presentation"${middle ? ' align="center"' : ""} class="mark" cellpadding="0" cellspacing="0" border="0" style="margin:0 ${middle ? "auto" : "0"} 28px"><tr><td${logo.plate ? ` class="plate" bgcolor="#ffffff" style="background:#ffffff;border-radius:${small}px;padding:10px 14px"` : ""}>${image()}</td></tr></table>` : name;
  const head = (banner ? `<tr><td bgcolor="${paper}" style="background:${paper};font-size:0;line-height:0"><img src="${esc(banner)}" width="600" alt="" border="0" style="display:block;width:100%;height:auto"></td></tr>` : "")
    + row(ground, ground === paper ? "32px 40px 0" : "28px 40px 34px", `${mark}<h1 class="big" style="margin:0;font:${font.weight} ${font.size} ${font.heading};letter-spacing:-0.8px;color:${top}">${esc(words.heading)}</h1>`, middle ? "text-align:center" : "");

  const cell = (label: string, value: string, color: string, sides: string) => `<td width="50%" bgcolor="${color}" style="background:${color};padding:18px 22px 20px;border:1px solid ${thin};${sides}"><p style="margin:0;font:14px/20px ${font.text};color:${quietOn(color, ink)}">${label}</p><p class="h" style="margin:4px 0 0;font:${font.weight} 40px/46px ${font.heading};color:${ink}">${esc(value)}</p></td>`;
  const grade = d.grade ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 26px;border-collapse:separate"><tr>${cell("Grade", d.grade[0], paper, `border-radius:${small}px 0 0 ${small}px`)}${cell("Out of 100", d.grade[1], mix(ink, paper, 0.95), `border-left:0;border-radius:0px ${small}px ${small}px 0`)}</tr></table>` : "";
  const message = own.message ? own.message.split(/\n{2,}/).map((x) => para(x)).join("") : kind === "report" ? `<p class="h" style="margin:0 0 18px;font:${font.weight} 24px/32px ${font.heading};color:${ink}">${lines(words.message || `${brand.company} has a new report on ${m.values.site ?? ""}.`)}</p>` : words.message ? para(words.message) : "";
  const points = (d.points ?? []).map(([t, x], n) => para(`${n + 1}. ${t}`, "font-weight:600;margin-bottom:4px;") + para(x)).join("");
  const { button: color } = look.color, button = link ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 26px"><tr><td bgcolor="${color}" style="background:${color};border-radius:${small}px"><a href="${esc(link)}" style="display:inline-block;padding:15px 26px;font:600 16px/20px ${font.text};color:${readable(color)};text-decoration:none">${esc(words.button)}</a></td></tr></table>` : "";
  const { signName, signRole, address, social } = look.email, sign = signName || signRole ? `<p style="margin:0 0 26px;font:17px/25px ${font.text};color:${ink}">${signName ? `<strong style="font-weight:600">${esc(signName)}</strong>` : ""}${signName && signRole ? "<br>" : ""}${signRole ? `<span style="font-size:15px;color:${soft}">${esc(signRole)}</span>` : ""}</p>` : "";
  const body = row(paper, ground === paper ? "24px 40px 14px" : "36px 40px 14px", grade + message + (d.copy ? para(COPY) : "") + points + button + (d.more ? para(d.more) : "") + sign);

  const link2 = (label: string, href: string) => `<a href="${esc(href)}" style="color:${soft}">${esc(label)}</a>`, end = [social.map((s) => link2(NAMES[s.kind], s.url)).join("&nbsp;&nbsp;&nbsp; "), lines(brand.footer), lines(address)].filter(Boolean).map((x) => `<p style="margin:0 0 12px">${x}</p>`).join("");
  const last = `<p style="margin:0">Sent by ${esc(brand.company.replace(/\.$/, ""))}. ${esc([why, simulated].filter(Boolean).join(" "))}${stop ? ` ${link2("Stop these emails", stop)}` : ""}</p>`;
  return page(words.heading, peekOf(words.message || words.heading), head + body + row(paper, "20px 40px 26px", end + last, `border-top:1px solid ${thin};font:13px/20px ${font.text};color:${soft}`), { ground: look.color.page, corners: look.corners, head: font.head, table: ";table-layout:fixed" });
}
