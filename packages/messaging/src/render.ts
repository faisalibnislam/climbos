import type { Step } from "./types";

const PLACEHOLDER = /\{\{\s*([a-zA-Z][a-zA-Z0-9_]*)\s*\}\}/g;
const URL_IN_TEXT = /https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g;

export const SMS_OPT_OUT = "Reply STOP to opt out";

/**
 * Fills a step's placeholders and adds the footer the law and the mailbox
 * providers need. Throws when a placeholder has no value, so nothing goes out
 * with "{{link}}" in it.
 *
 * Email needs `business`, `address` and `unsubscribeUrl`; SMS and WhatsApp need `business`.
 * `firstName` falls back to "there".
 */
export function render(
  step: Step,
  vars: Record<string, string>,
): { subject?: string; text: string; html?: string } {
  const values: Record<string, string> = { ...vars };
  if (!values.firstName?.trim()) values.firstName = "there";
  const business = required(values, "business");

  const body = fill(step.body, values).trim();

  if (step.channel === "email") {
    const address = required(values, "address");
    const unsubscribeUrl = required(values, "unsubscribeUrl");
    if (!/^https?:\/\//i.test(unsubscribeUrl)) throw new Error("unsubscribeUrl must be an http(s) URL.");
    if (!step.subject?.trim()) throw new Error(`Email step "${step.id}" has no subject.`);
    const subject = fill(step.subject, values).replace(/[\r\n]+/g, " ").trim();

    const footerLines = [business, address, `Unsubscribe: ${unsubscribeUrl}`];
    const text = `${body}\n\n--\n${footerLines.join("\n")}\n`;
    const html = htmlEmail(subject, body, business, address, unsubscribeUrl);
    return { subject, text, html };
  }

  if (step.channel === "sms") {
    return { text: `${business}: ${body}\n${SMS_OPT_OUT}` };
  }

  return { text: body };
}

function required(values: Record<string, string>, name: string): string {
  const v = values[name]?.trim();
  if (!v) throw new Error(`Missing value for {{${name}}}.`);
  return v;
}

function fill(template: string, values: Record<string, string>): string {
  return template.replace(PLACEHOLDER, (_, name: string) => {
    const v = values[name];
    if (v === undefined || v.trim() === "") throw new Error(`Missing value for {{${name}}}.`);
    return v;
  });
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Escapes text, then turns http(s) URLs into links. Never trusts markup in the input. */
function textToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((para) => {
      const parts: string[] = [];
      let last = 0;
      for (const m of para.matchAll(URL_IN_TEXT)) {
        const i = m.index ?? 0;
        parts.push(escapeHtml(para.slice(last, i)));
        const url = escapeHtml(m[0]);
        parts.push(`<a href="${url}">${url}</a>`);
        last = i + m[0].length;
      }
      parts.push(escapeHtml(para.slice(last)));
      return `<p>${parts.join("").replace(/\n/g, "<br>")}</p>`;
    })
    .join("\n");
}

function htmlEmail(subject: string, body: string, business: string, address: string, unsubscribeUrl: string): string {
  return [
    "<!doctype html>",
    '<html><head><meta charset="utf-8">',
    `<title>${escapeHtml(subject)}</title></head>`,
    '<body style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5;color:#1a1a1a;max-width:560px;margin:0 auto;padding:24px">',
    textToHtml(body),
    '<hr style="border:none;border-top:1px solid #ddd;margin:32px 0 16px">',
    `<p style="font-size:13px;color:#666">${escapeHtml(business)}<br>${escapeHtml(address).replace(/\n/g, "<br>")}<br>`,
    `<a href="${escapeHtml(unsubscribeUrl)}" style="color:#666">Unsubscribe</a></p>`,
    "</body></html>",
  ].join("\n");
}
