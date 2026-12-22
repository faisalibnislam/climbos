// How climbOS's emails look. Every email also goes out as plain text, which is written where it is sent.
// Tables and inline styles, because mail apps ignore most of what a website can do. The pictures are made by apps/runner/sample/mail-art.ts,
// they carry no words, and the email reads the same without them.
export const esc = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const INK = "#171f13", LIME = "#c3ef88", SOFT = "#5c6058", SANS = "Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif", SERIF = "'Reckless Neue',Georgia,'Times New Roman',serif";
const base = () => process.env.SITE_URL ?? "https://climbos.app";
export type Art = "key" | "people" | "words" | "drop" | "week" | "search" | "credit" | "watch";

/** Text from people or from a report: escaped, with its line breaks kept. */
export const p = (s: string, look = "") => `<p style="margin:0 0 18px;font:17px/27px ${SANS};color:#2b2f28;${look}">${esc(s).replace(/\n/g, "<br>")}</p>`;
export const small = (s: string) => p(s, `font-size:14px;line-height:21px;color:${SOFT};`);
export const button = (label: string, href: string, color = INK, words = "#ffffff") => `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 26px"><tr><td bgcolor="${color}" style="background:${color}"><a href="${esc(href)}" style="display:inline-block;padding:15px 26px;font:600 16px/20px ${SANS};color:${words};text-decoration:none">${esc(label)}</a></td></tr></table>`;
/** A code to type, large enough to read across a desk. */
export const code = (c: string) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 24px"><tr><td align="center" bgcolor="#eef9dd" style="background:#eef9dd;border:1px solid ${INK};padding:22px 10px;font:600 40px/46px 'SF Mono',Menlo,Consolas,monospace;letter-spacing:10px;color:${INK}">${esc(c)}</td></tr></table>`;
export const quote = (who: string, words: string) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 26px"><tr><td style="border:1px solid ${INK};padding:24px 26px"><p style="margin:0;font:22px/30px ${SERIF};letter-spacing:-0.3px;color:${INK}">${esc(words).replace(/\n/g, "<br>")}</p><p style="margin:14px 0 0;font:14px/20px ${SANS};color:${SOFT}">${esc(who)}</p></td></tr></table>`;
/** Two figures side by side: before and after, or a letter and its number. */
export const pair = (a: [string, string], b: [string, string], tone = "#fde6d3") => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 26px;border:1px solid ${INK}"><tr>${([[a, "#ffffff"], [b, tone]] as const).map(([[label, value], bg], n) => `<td width="50%" bgcolor="${bg}" style="background:${bg};padding:18px 22px 20px;${n ? `border-left:1px solid ${INK};` : ""}"><p style="margin:0;font:14px/20px ${SANS};color:${SOFT}">${esc(label)}</p><p style="margin:4px 0 0;font:40px/46px ${SERIF};letter-spacing:-1.5px;color:${INK}">${esc(value)}</p></td>`).join("")}</tr></table>`;
export type Line = { text: string; href?: string; side?: string; tone?: "bad" | "good" };
export const list = (title: string, items: Line[]) => (items.length ? `${title ? `<h2 style="margin:10px 0 10px;font:400 24px/30px ${SERIF};letter-spacing:-0.5px;color:${INK}">${esc(title)}</h2>` : ""}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 28px;border-top:1px solid ${INK}">${items.map((i) => `<tr><td style="padding:12px 12px 12px 0;border-bottom:1px solid #d9dcd3;font:16px/23px ${SANS};color:${INK}">${i.href ? `<a href="${esc(i.href)}" style="color:${INK}">${esc(i.text)}</a>` : esc(i.text)}</td>${i.side ? `<td align="right" style="padding:12px 0;border-bottom:1px solid #d9dcd3;font:15px/23px ${SANS};white-space:nowrap;color:${i.tone === "bad" ? "#a12f4b" : i.tone === "good" ? "#4d6043" : SOFT}">${esc(i.side)}</td>` : ""}</tr>`).join("")}</table>` : "");

const page = (title: string, peek: string, inside: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${esc(title)}</title><style>@media (max-width:480px){.pad{padding-left:24px!important;padding-right:24px!important}.big{font-size:34px!important;line-height:37px!important}}</style></head><body style="margin:0;padding:0;background:#f2f2f0;-webkit-text-size-adjust:100%"><div style="display:none;max-height:0;overflow:hidden">${esc(peek)}${"&#847;&zwnj;&nbsp;".repeat(40)}</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f2f2f0"><tr><td align="center" style="padding:28px 12px 40px"><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px">${inside}</table></td></tr></table></body></html>`;

/** An email from climbOS. `peek` is what an inbox shows after the subject, `why` is why this person got it. */
export function letter(m: { title: string; art: Art; peek: string; body: string; why?: string }): string {
  const site = base(), at = `${site}/email`;
  return page(m.title, m.peek, `<tr><td class="pad" bgcolor="${LIME}" style="background:${LIME};padding:26px 40px 0"><a href="${esc(site)}" style="text-decoration:none;color:${INK};font:600 18px/26px ${SANS}"><img src="${esc(at)}/logo.png" width="149" height="26" alt="climbOS" border="0" style="display:block;height:26px;width:149px"></a></td></tr>`
    + `<tr><td class="pad" bgcolor="${LIME}" style="background:${LIME};padding:34px 40px 30px"><h1 class="big" style="margin:0;font:400 44px/46px ${SERIF};letter-spacing:-1.6px;color:${INK}">${esc(m.title)}</h1></td></tr>`
    + `<tr><td bgcolor="${LIME}" style="background:${LIME};font-size:0;line-height:0"><img src="${esc(at)}/${m.art}.png" width="600" alt="" border="0" style="display:block;width:100%;height:auto"></td></tr>`
    + `<tr><td class="pad" bgcolor="#ffffff" style="background:#ffffff;padding:38px 40px 16px">${m.body}</td></tr>`
    + `<tr><td class="pad" bgcolor="${INK}" style="background:${INK};padding:26px 40px 30px;font:13px/20px ${SANS};color:#aeb5a8">${m.why ? `${m.why}<br>` : ""}climbOS is made by Space Cherries LLC, 5242 Elbetee Lane, Alexandria, VA 22312, United States</td></tr>`);
}
/** A link for the dark strip at the bottom. */
export const quiet = (label: string, href: string) => `<a href="${esc(href)}" style="color:${LIME}">${esc(label)}</a>`;

/** Black or white words, whichever can be read on this colour. */
const on = (hex: string) => { const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }) as [number, number, number]; return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.32 ? "#161815" : "#ffffff"; };
/** A report for an agency's client. It carries the agency's name and colour, and never ours. */
export function clientLetter(m: { from: string; host: string; color: string; grade: [string, string] | null; headline: string; link: string; stop: string }): string {
  const words = on(m.color), title = `Website report for ${m.host}`;
  return page(title, m.headline || `${m.from} has a new report on ${m.host}.`, `<tr><td class="pad" bgcolor="${m.color}" style="background:${m.color};padding:28px 40px 34px"><p style="margin:0 0 30px;font:600 17px/24px ${SANS};color:${words}">${esc(m.from)}</p><h1 class="big" style="margin:0;font:400 42px/46px ${SERIF};letter-spacing:-1.4px;color:${words}">${esc(title)}</h1></td></tr>`
    + `<tr><td class="pad" bgcolor="#ffffff" style="background:#ffffff;padding:36px 40px 14px">${m.grade ? pair(["Grade", m.grade[0]], ["Out of 100", m.grade[1]], "#f4f5f1") : ""}${m.headline ? p(m.headline, `font:24px/32px ${SERIF};letter-spacing:-0.4px;color:#161815;`) : ""}${button("Read the report", m.link, m.color, words)}</td></tr>`
    + `<tr><td class="pad" bgcolor="#ffffff" style="background:#ffffff;border-top:1px solid #d9dcd3;padding:20px 40px 26px;font:13px/20px ${SANS};color:${SOFT}">The visitors in this report are simulated. <a href="${esc(m.stop)}" style="color:${SOFT}">Stop these emails</a></td></tr>`);
}
