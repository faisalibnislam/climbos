// Reads a .eml file into the fields the inbox and the checks need.
import PostalMime from "postal-mime";
import { previewFrom } from "./html.ts";

export type Email = {
  subject: string; preview: string; fromName: string; fromAddress: string; replyTo: string | null;
  html: string | null; text: string | null; source: "eml" | "html" | "text";
  parts: { html: boolean; text: boolean };
  dkim: { domain: string; selector: string }[];
  listUnsubscribe: string | null; listUnsubscribePost: string | null; authResults: string[];
  inline: { cid: string; mime: string; bytes: Uint8Array }[];
  size: number;
  // Inline pictures left out (more than 20, or over 2 MB each), and whether the HTML was cut at 2 MB.
  droppedInline: number; htmlCut: boolean;
  /** An .eml that answers another email: it has In-Reply-To or References. Pasted and .html emails have none. */
  isReply?: boolean;
};

export const MAX_EMAIL = 10 * 1024 * 1024;
export const MAX_HTML = 2 * 1024 * 1024;
export const MAX_INLINE = 20;
export const MAX_INLINE_BYTES = 2 * 1024 * 1024;
export const TOO_BIG = "This email is too big to read (over 10 MB).";

// Cuts HTML at 2 MB; says whether it did.
export const capHtml = (html: string | null): { html: string | null; cut: boolean } =>
  html !== null && html.length > MAX_HTML ? { html: html.slice(0, MAX_HTML), cut: true } : { html, cut: false };

const tag = (sig: string, k: string) => new RegExp(`(?:^|;)\\s*${k}\\s*=\\s*([^;\\s]+)`, "i").exec(sig)?.[1] ?? "";

export async function parseEml(bytes: Uint8Array): Promise<Email> {
  if (bytes.length > MAX_EMAIL) throw new Error(TOO_BIG);
  const m = await PostalMime.parse(bytes, { maxNestingDepth: 20, maxHeadersSize: 256 * 1024 });
  const header = (k: string) => m.headers.filter((h) => h.key === k).map((h) => h.value);
  const capped = capHtml(m.html ? m.html : null);
  const html = capped.html;
  const text = m.text ? m.text : null;
  const dkim = header("dkim-signature").flatMap((s) => {
    const domain = tag(s, "d").toLowerCase();
    return domain ? [{ domain, selector: tag(s, "s") }] : [];
  });
  const wanted = m.attachments.filter((a) => a.contentId).map((a) => ({
    cid: a.contentId!.replace(/^<|>$/g, ""),
    mime: a.mimeType,
    bytes: typeof a.content === "string" ? new TextEncoder().encode(a.content) : new Uint8Array(a.content),
  }));
  const kept = wanted.filter((i) => i.bytes.length <= MAX_INLINE_BYTES).slice(0, MAX_INLINE);
  return {
    subject: m.subject ?? "",
    preview: previewFrom(html, text),
    fromName: m.from?.name ?? "",
    fromAddress: m.from?.address ?? "",
    replyTo: m.replyTo?.[0]?.address ?? null,
    html, text, source: "eml",
    parts: { html: html !== null, text: text !== null },
    dkim,
    listUnsubscribe: header("list-unsubscribe")[0] ?? null,
    listUnsubscribePost: header("list-unsubscribe-post")[0] ?? null,
    authResults: header("authentication-results"),
    inline: kept,
    droppedInline: wanted.length - kept.length,
    htmlCut: capped.cut,
    size: bytes.length,
    isReply: header("in-reply-to").length > 0 || header("references").length > 0,
  };
}
